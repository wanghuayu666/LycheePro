/**
 * HermesExecutor：Hermes Agent API Server。
 * POST /api/sessions 建会话 → POST /api/sessions/{id}/chat/stream 流式执行（SSE）
 * → /v1/runs/{run}/approval 审批、/v1/runs/{run}/stop 停止。
 * 老版本服务端不支持会话接口时回退到 /v1/chat/completions（stream）。
 */
import type { AgentConfig, AgentStatus, LzTask } from '@shared/types'
import type { ExecutorRun, IExecutor } from '../contracts'
import { HermesHttpError, authHeaders, hermesJson, isLoopback, normalizeBase, readErrorMessage, readLocalHermes, readSse, type HermesConn } from './hermes/api'
import { isWriteCommand } from '../../shared/multi'
import { currentDangerPolicy, decidePermission } from './policy'
import { composeSummary } from './prompt'
import { RunHandle, Semaphore } from './runHandle'
import { classifyModelError, hasPassphrase, mismatchError, newPassphrase, pingPrompt, withDetail, type ModelOutcome, type PingResult } from './health'

/** 连通检测：会话键、超时 */
const PING_SESSION_KEY = 'lizhi-healthcheck'
const PING_TIMEOUT_MS = 30_000

const DEFAULT_TIMEOUT_SEC = 3600

interface RunState {
  runId?: string
  sessionId?: string
  abort: AbortController
  stopped: boolean
  /** 已处理过的审批 request_id */
  approvals: Set<string>
  /** 只读任务：会写入的命令一律拒绝 */
  readOnly?: boolean
}

export interface HermesExecutorOptions {
  /** 读取 API Key（safeStorage 解密），不提供则仅用本机 .env 的 key（回环地址） */
  getApiKey?: () => string | undefined
  /** 真实任务结束时报告模型结果（被动刷新连通状态，不额外调用） */
  onModelOutcome?: (o: ModelOutcome) => void
}

/** Hermes 会话标题必须唯一（重复会报 Title is already in use）：附时间 + 随机后缀 */
function uniqueSuffix(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`
}

export class HermesExecutor implements IExecutor {
  private readonly sem: Semaphore
  private readonly runs = new Set<RunHandle>()
  private cached: AgentStatus
  private lastError = ''

  constructor(
    readonly config: AgentConfig,
    private readonly opts: HermesExecutorOptions = {}
  ) {
    this.sem = new Semaphore(Math.max(1, config.concurrency ?? 1))
    const base = normalizeBase(config.baseUrl)
    this.cached = { id: config.id, online: false, text: base ? `${base}（未检测）` : '未配置地址' }
  }

  conn(): HermesConn {
    const baseUrl = normalizeBase(this.config.baseUrl)
    let apiKey = this.opts.getApiKey?.() ?? ''
    if (!apiKey && baseUrl && isLoopback(baseUrl)) apiKey = readLocalHermes()?.apiKey ?? ''
    return { baseUrl, apiKey }
  }

  /** 是否已配置（有地址） */
  configured(): boolean {
    return !!this.conn().baseUrl
  }

  status(): AgentStatus {
    if (!this.config.enabled) return { id: this.config.id, online: false, text: '已停用' }
    const { baseUrl } = this.conn()
    if (!baseUrl) return { id: this.config.id, online: false, text: '未配置地址' }
    if (this.sem.running) {
      return { id: this.config.id, online: true, text: `执行中 ${this.sem.running} 项` + (this.sem.waiting ? `，排队 ${this.sem.waiting} 项` : '') + ` · ${baseUrl}` }
    }
    if (this.lastError && this.cached.online) return { ...this.cached, text: `${this.cached.text}（上次错误：${this.lastError.slice(0, 60)}）` }
    return this.cached
  }

  /** 轻量探活（/health，5 秒超时），更新缓存状态 */
  async probe(): Promise<AgentStatus> {
    const c = this.conn()
    if (!this.config.enabled) return (this.cached = { id: this.config.id, online: false, text: '已停用' })
    if (!c.baseUrl) return (this.cached = { id: this.config.id, online: false, text: '未配置地址' })
    try {
      await hermesJson(c, 'GET', '/health', undefined, 5000)
      if (!this.sem.running) this.lastError = ''
      this.cached = { id: this.config.id, online: true, text: `在线 · ${c.baseUrl}` + (c.apiKey ? '' : '（未填 API Key）') }
    } catch (e) {
      this.cached = { id: this.config.id, online: false, text: `离线：${(e as Error).message}` }
    }
    return this.status()
  }

  async test(): Promise<AgentStatus> {
    const c = this.conn()
    if (!c.baseUrl) return (this.cached = { id: this.config.id, online: false, text: '未配置地址' })
    try {
      const health = await hermesJson<any>(c, 'GET', '/health', undefined, 8000)
      let models: string[] = []
      try {
        const m = await hermesJson<any>(c, 'GET', '/v1/models', undefined, 8000)
        models = (Array.isArray(m?.data) ? m.data : []).map((x: any) => String(x?.id ?? '')).filter(Boolean)
      } catch (e) {
        if (e instanceof HermesHttpError && (e.status === 401 || e.status === 403)) {
          return (this.cached = { id: this.config.id, online: false, text: 'API Key 无效或未填写（401）' })
        }
      }
      const ver = health?.version ? ` v${health.version}` : ''
      this.cached = {
        id: this.config.id,
        online: true,
        text: `连接正常${ver} · ${c.baseUrl}` + (models.length ? ` · 模型 ${models.slice(0, 3).join('、')}` : '') + (c.apiKey ? '' : '（未填 API Key）')
      }
    } catch (e) {
      this.cached = { id: this.config.id, online: false, text: `连接失败：${(e as Error).message}` }
    }
    return this.cached
  }

  private reportOutcome(o: ModelOutcome): void {
    try {
      this.opts.onModelOutcome?.(o)
    } catch {
      /* 回调出错不影响任务 */
    }
  }

  /**
   * 真连通测试：/health（线路）→ /v1/models（鉴权）→ 用会话接口问一句带随机口令的话（模型），回答里有口令才算通过。
   * 会话键 lizhi-healthcheck，30 秒超时；工具调用 / 审批请求一律拒绝；不支持会话接口时回退 /v1/chat/completions。
   */
  async ping(): Promise<PingResult> {
    const t0 = Date.now()
    const done = (r: Omit<PingResult, 'latencyMs'>): PingResult => ({ ...r, latencyMs: Date.now() - t0 })
    const c = this.conn()
    if (!c.baseUrl) return done({ ok: false, error: '未配置地址' })
    // L1 线路
    try {
      await hermesJson(c, 'GET', '/health', undefined, 8000)
    } catch (e) {
      return done({ ok: false, error: `线路不通：${(e as Error).message}` })
    }
    // L2 鉴权
    let listed = ''
    try {
      const m = await hermesJson<any>(c, 'GET', '/v1/models', undefined, 8000)
      listed = String((Array.isArray(m?.data) ? m.data : [])[0]?.id ?? '')
    } catch (e) {
      if (e instanceof HermesHttpError && (e.status === 401 || e.status === 403)) return done({ ok: false, error: 'API Key 无效' })
    }
    // L3 模型
    const configured = (this.config.model ?? '').trim()
    const useModel = configured && configured !== 'hermes-agent' ? configured : ''
    const pass = newPassphrase()
    const prompt = pingPrompt(pass)
    const st: RunState = { abort: new AbortController(), stopped: false, approvals: new Set(), readOnly: true }
    let timedOut = false
    const remaining = Math.max(1000, PING_TIMEOUT_MS - (Date.now() - t0))
    const timer = setTimeout(() => {
      timedOut = true
      this.stop(c, st)
      // 停止请求可能卡住：直接断开
      setTimeout(() => st.abort.abort(), 200).unref?.()
    }, remaining)
    timer.unref?.()
    const seen = { model: '' }
    try {
      let sid = ''
      try {
        const body: Record<string, unknown> = { source: 'api_server', title: `荔枝 · 连通检测 · ${uniqueSuffix()}` }
        if (useModel) body.model = useModel
        const sess = await hermesJson<any>(c, 'POST', '/api/sessions', body, remaining, st.abort.signal)
        const s = sess?.session ?? sess
        sid = String(s?.id ?? s?.session_id ?? '')
        if (typeof s?.model === 'string') seen.model = s.model
      } catch (e) {
        if (!(e instanceof HermesHttpError && [404, 405, 501].includes(e.status))) throw e
      }
      const text = sid ? await this.pingSession(c, st, sid, prompt, useModel, seen) : await this.pingCompat(c, st, prompt, useModel, seen)
      const model = useModel || seen.model || listed || undefined
      if (!hasPassphrase(text, pass)) return done({ ok: false, error: mismatchError(text), ...(model ? { model } : {}) })
      return done({ ok: true, ...(model ? { model } : {}) })
    } catch (e) {
      if (timedOut) return done({ ok: false, error: '模型超时' })
      const msg = (e as Error).message
      const status = e instanceof HermesHttpError ? e.status : undefined
      if ((status === 0 && (e as HermesHttpError).code === 'network') || msg.startsWith('无法连接 Hermes')) return done({ ok: false, error: `线路不通：${msg}` })
      const reason = classifyModelError(msg, status || undefined) ?? `模型报错：${msg.slice(0, 160)}`
      return done({ ok: false, error: reason === 'API Key 无效' || reason === '模型额度不足' ? withDetail(reason, msg) : reason })
    } finally {
      clearTimeout(timer)
    }
  }

  /** 检测用：拒绝 Hermes 的审批请求 */
  private denyApproval(c: HermesConn, st: RunState, p: Record<string, any>): void {
    const runId = String(p.run_id ?? st.runId ?? '')
    const requestId = typeof p.request_id === 'string' ? p.request_id : typeof p.id === 'string' ? p.id : ''
    if (!runId) return
    const body: Record<string, string> = { choice: 'deny' }
    if (requestId) body.request_id = requestId
    hermesJson(c, 'POST', `/v1/runs/${encodeURIComponent(runId)}/approval`, body, 8000).catch(() => undefined)
  }

  private async pingSession(c: HermesConn, st: RunState, sid: string, prompt: string, model: string, seen: { model: string }): Promise<string> {
    const body: Record<string, unknown> = { message: prompt }
    if (model) body.model = model
    const res = await this.openStream(c, st, `/api/sessions/${encodeURIComponent(sid)}/chat/stream`, body, { 'X-Hermes-Session-Key': PING_SESSION_KEY })
    let text = ''
    let completed: string | undefined
    let failure: Error | null = null
    await readSse(res.body!, (f) => {
      if (f.data === '[DONE]') return true
      let p: Record<string, any> = {}
      try {
        p = f.data ? JSON.parse(f.data) : {}
      } catch {
        p = {}
      }
      if (typeof p.run_id === 'string' && !st.runId) st.runId = p.run_id
      if (typeof p.model === 'string' && p.model) seen.model = p.model
      const type = f.event && f.event !== 'message' ? f.event : String(p.type ?? p.event ?? '')
      switch (type) {
        case 'assistant.delta':
          if (typeof p.delta === 'string') text += p.delta
          return false
        case 'assistant.completed':
          if (typeof p.content === 'string') completed = p.content
          return false
        case 'approval.request':
          this.denyApproval(c, st, p)
          return false
        case 'error':
        case 'run.failed': {
          const nested = p.error && typeof p.error === 'object' ? p.error.message : undefined
          failure = new Error(String(p.message || (typeof p.error === 'string' ? p.error : '') || nested || p.turn_exit_reason || 'Hermes 运行失败').slice(0, 300))
          return true
        }
        case 'run.cancelled':
          failure = new Error('Hermes 已取消运行')
          return true
        case 'run.completed':
        case 'done':
          return true
        default:
          return false
      }
    })
    if (failure) throw failure
    return completed ?? text
  }

  private async pingCompat(c: HermesConn, st: RunState, prompt: string, model: string, seen: { model: string }): Promise<string> {
    const body = { model: model || 'hermes-agent', stream: true, messages: [{ role: 'user', content: prompt }] }
    const res = await this.openStream(c, st, '/v1/chat/completions', body, { 'X-Hermes-Session-Key': PING_SESSION_KEY })
    let text = ''
    let failure: Error | null = null
    await readSse(res.body!, (f) => {
      if (f.data === '[DONE]') return true
      let p: Record<string, any> = {}
      try {
        p = JSON.parse(f.data)
      } catch {
        return false
      }
      const type = f.event && f.event !== 'message' ? f.event : String(p.type ?? '')
      if (type === 'approval.request') {
        this.denyApproval(c, st, p)
        return false
      }
      if (p.error) {
        failure = new Error(String(p.error?.message ?? p.error).slice(0, 300))
        return true
      }
      if (typeof p.model === 'string' && p.model && p.model !== 'hermes-agent') seen.model = p.model
      const ch = Array.isArray(p.choices) ? p.choices[0] : undefined
      const d = ch?.delta?.content ?? ch?.message?.content
      if (typeof d === 'string') text += d
      return !!ch?.finish_reason
    })
    if (failure) throw failure
    return text
  }

  run(task: LzTask, prompt: string): ExecutorRun {
    const run = new RunHandle()
    this.runs.add(run)
    void this.execute(run, task, prompt).finally(() => this.runs.delete(run))
    return run
  }

  private async execute(run: RunHandle, task: LzTask, prompt: string): Promise<void> {
    const release = await this.sem.acquire()
    const st: RunState = { abort: new AbortController(), stopped: false, approvals: new Set(), ...(task.readOnly ? { readOnly: true } : {}) }
    const c = this.conn()
    const timeoutSec = Math.max(10, this.config.timeoutSec ?? DEFAULT_TIMEOUT_SEC)
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const acc = { text: '' }
    run.cancelHook = () => this.stop(c, st)
    try {
      if (run.isCancelled) return run.finish(false, '任务已取消')
      if (!c.baseUrl) throw new Error('Hermes 未配置地址')
      timer = setTimeout(() => {
        timedOut = true
        run.emit({ type: 'log', text: `执行超时（>${timeoutSec} 秒），正在停止…` })
        this.stop(c, st)
      }, timeoutSec * 1000)
      const model = (this.config.model ?? '').trim()
      const useModel = model && model !== 'hermes-agent' ? model : ''
      let final: string
      let sid = ''
      try {
        const body: Record<string, unknown> = { source: 'api_server', title: `${`荔枝 · ${task.title}`.slice(0, 80)} · ${task.id.slice(0, 8)}` }
        if (useModel) body.model = useModel
        const sess = await hermesJson<any>(c, 'POST', '/api/sessions', body, 15_000, st.abort.signal)
        const s = sess?.session ?? sess
        sid = String(s?.id ?? s?.session_id ?? '')
        if (!sid) throw new Error('Hermes 未返回会话 ID')
      } catch (e) {
        if (e instanceof HermesHttpError && [404, 405, 501].includes(e.status)) sid = ''
        else throw e
      }
      if (sid) {
        st.sessionId = sid
        run.emit({ type: 'log', text: `Hermes 会话 ${sid}（${c.baseUrl}）` })
        final = await this.streamSession(run, c, st, task, sid, prompt, useModel, acc)
      } else {
        run.emit({ type: 'log', text: `Hermes 服务端不支持会话接口，改用 /v1/chat/completions（${c.baseUrl}）` })
        final = await this.streamCompat(run, c, st, task, prompt, useModel, acc)
      }
      const comp = composeSummary(final)
      // 拿到了模型的正常输出：视为一次模型验证通过（被动刷新）
      if (final.trim()) this.reportOutcome({ ok: true, ...(useModel ? { model: useModel } : {}) })
      run.finish(comp.ok !== false, comp.summary)
    } catch (e) {
      const partial = acc.text.trim() ? composeSummary(acc.text).summary + '\n\n' : ''
      let msg = (e as Error).message
      if (timedOut) msg = `执行超时（>${timeoutSec} 秒）已停止`
      else if (run.isCancelled || st.stopped) msg = '任务已取消'
      else {
        this.lastError = msg
        // 401 / 额度 / 模型报错导致的失败：标红（网络断开、取消、任务超时不算模型问题）
        const reason = e instanceof HermesHttpError ? (e.status ? classifyModelError(msg, e.status) : null) : (e as { modelError?: boolean }).modelError ? classifyModelError(msg) ?? `模型报错：${msg.slice(0, 160)}` : classifyModelError(msg)
        if (reason) this.reportOutcome({ ok: false, error: reason === 'API Key 无效' || reason === '模型额度不足' ? withDetail(reason, msg) : reason })
      }
      run.finish(false, `${partial}${msg === '任务已取消' ? msg : `执行失败：${msg}`}`)
    } finally {
      if (timer) clearTimeout(timer)
      release()
    }
  }

  private async openStream(c: HermesConn, st: RunState, path: string, body: unknown, extra: Record<string, string>): Promise<Response> {
    let res: Response
    try {
      res = await fetch(c.baseUrl + path, {
        method: 'POST',
        headers: authHeaders(c.apiKey, { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...extra }),
        body: JSON.stringify(body),
        signal: st.abort.signal
      })
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error('任务已取消')
      const cause = (e as any)?.cause
      throw new Error(`无法连接 Hermes：${cause?.code || cause?.message || (e as Error).message}`)
    }
    if (!res.ok) throw new HermesHttpError(await readErrorMessage(res), res.status)
    if (!res.body) throw new Error('Hermes 流式响应体为空')
    const rid = res.headers.get('X-Hermes-Run-Id')
    if (rid) st.runId = rid
    return res
  }

  private async streamSession(
    run: RunHandle,
    c: HermesConn,
    st: RunState,
    task: LzTask,
    sid: string,
    prompt: string,
    model: string,
    acc: { text: string }
  ): Promise<string> {
    const body: Record<string, unknown> = { message: prompt }
    if (model) body.model = model
    const res = await this.openStream(c, st, `/api/sessions/${encodeURIComponent(sid)}/chat/stream`, body, { 'X-Hermes-Session-Key': `lizhi-${task.id}` })
    let completed: string | undefined
    let terminal = false
    let failure: Error | null = null
    let toolSeq = 0
    const running: { id: string; name: string }[] = []
    try {
      await readSse(res.body!, (f) => {
        if (f.data === '[DONE]') {
          terminal = true
          return true
        }
        let p: Record<string, any> = {}
        try {
          p = f.data ? JSON.parse(f.data) : {}
        } catch {
          p = {}
        }
        if (typeof p.run_id === 'string' && !st.runId) st.runId = p.run_id
        const type = f.event && f.event !== 'message' ? f.event : String(p.type ?? p.event ?? '')
        switch (type) {
          case 'assistant.delta': {
            const d = typeof p.delta === 'string' ? p.delta : ''
            if (d) {
              acc.text += d
              run.emit({ type: 'message', text: d })
            }
            break
          }
          case 'assistant.commentary': {
            const t = typeof p.text === 'string' ? p.text.trim() : ''
            if (t) run.emit({ type: 'log', text: t.slice(0, 500) })
            break
          }
          case 'tool.started': {
            const name = String(p.tool_name ?? 'tool')
            const id = String(p.tool_call_id ?? p.id ?? `hermes-tool-${++toolSeq}`)
            running.push({ id, name })
            run.emit({ type: 'tool', id, title: name, status: 'running', ...(p.preview ? { detail: String(p.preview).slice(0, 2000) } : {}) })
            break
          }
          case 'tool.progress': {
            const name = String(p.tool_name ?? '_thinking')
            const d = typeof p.delta === 'string' ? p.delta : ''
            if (d && name === '_thinking') run.emit({ type: 'thinking', text: d })
            break
          }
          case 'tool.completed':
          case 'tool.failed': {
            const name = String(p.tool_name ?? 'tool')
            const explicit = p.tool_call_id ?? p.id
            let idx = explicit ? running.findIndex((t) => t.id === String(explicit)) : -1
            if (idx === -1) {
              for (let i = running.length - 1; i >= 0; i--) if (running[i].name === name) { idx = i; break }
            }
            const id = idx >= 0 ? running.splice(idx, 1)[0].id : String(explicit ?? `hermes-tool-${++toolSeq}`)
            run.emit({ type: 'tool', id, title: name, status: type === 'tool.failed' ? 'error' : 'done', ...(p.preview ? { detail: String(p.preview).slice(0, 2000) } : {}) })
            break
          }
          case 'approval.request':
            void this.handleApproval(run, c, st, p)
            break
          case 'assistant.completed':
            if (p.interrupted === true) {
              failure = new Error('Hermes 已取消运行')
              return true
            }
            if (typeof p.content === 'string') completed = p.content
            break
          case 'error':
          case 'run.failed': {
            const nested = p.error && typeof p.error === 'object' ? p.error.message : undefined
            failure = Object.assign(new Error(String(p.message || (typeof p.error === 'string' ? p.error : '') || nested || p.turn_exit_reason || 'Hermes 运行失败').slice(0, 500)), { modelError: true })
            return true
          }
          case 'run.cancelled':
            failure = new Error('Hermes 已取消运行')
            return true
          case 'run.completed':
          case 'done':
            terminal = true
            return true
          default:
            break
        }
        return false
      })
    } catch (e) {
      if ((e as Error).name === 'AbortError' || st.stopped) throw new Error('任务已取消')
      throw e
    }
    if (failure) throw failure
    if (st.stopped) throw new Error('任务已取消')
    if (!terminal && completed === undefined) throw new Error('Hermes 流式连接在运行完成前关闭')
    return completed ?? acc.text
  }

  private async streamCompat(run: RunHandle, c: HermesConn, st: RunState, task: LzTask, prompt: string, model: string, acc: { text: string }): Promise<string> {
    const body = { model: model || 'hermes-agent', stream: true, messages: [{ role: 'user', content: prompt }] }
    const res = await this.openStream(c, st, '/v1/chat/completions', body, { 'X-Hermes-Session-Key': `lizhi-${task.id}` })
    let terminal = false
    let failure: Error | null = null
    try {
      await readSse(res.body!, (f) => {
        if (f.data === '[DONE]') {
          terminal = true
          return true
        }
        let p: Record<string, any> = {}
        try {
          p = JSON.parse(f.data)
        } catch {
          return false
        }
        const type = f.event && f.event !== 'message' ? f.event : String(p.type ?? '')
        if (type === 'approval.request') {
          void this.handleApproval(run, c, st, p)
          return false
        }
        if (p.error) {
          failure = Object.assign(new Error(String(p.error?.message ?? p.error).slice(0, 500)), { modelError: true })
          return true
        }
        const ch = Array.isArray(p.choices) ? p.choices[0] : undefined
        const d = ch?.delta?.content
        if (typeof d === 'string' && d) {
          acc.text += d
          run.emit({ type: 'message', text: d })
        }
        const r = ch?.delta?.reasoning_content ?? ch?.delta?.reasoning
        if (typeof r === 'string' && r) run.emit({ type: 'thinking', text: r })
        if (ch?.finish_reason) terminal = true
        return false
      })
    } catch (e) {
      if ((e as Error).name === 'AbortError' || st.stopped) throw new Error('任务已取消')
      throw e
    }
    if (failure) throw failure
    if (st.stopped) throw new Error('任务已取消')
    if (!terminal && !acc.text) throw new Error('Hermes 流式连接在运行完成前关闭')
    return acc.text
  }

  /** Hermes 危险命令审批：按 Agent 权限策略 + 全局危险命令策略决定自动通过或人工审批 */
  private async handleApproval(run: RunHandle, c: HermesConn, st: RunState, p: Record<string, any>): Promise<void> {
    const runId = String(p.run_id ?? st.runId ?? '')
    const requestId = typeof p.request_id === 'string' ? p.request_id : typeof p.id === 'string' ? p.id : ''
    const key = `${runId}|${requestId}`
    if (st.approvals.has(key)) return
    st.approvals.add(key)
    const command = String(p.command ?? '')
    const desc = String(p.description ?? p.title ?? '')
    const text = command || desc || '危险操作'
    // Hermes 只对它认为危险的命令发起审批，因此这里把它当作危险命令处理
    let d = decidePermission(this.config.permission, command || desc)
    if (d.kind === 'auto' && (this.config.permission ?? 'allow_once') !== 'ask') {
      // decidePermission 未识别为危险，但 Hermes 认为需要审批：仍按全局危险命令策略
      if (currentDangerPolicy() === 'ask') d = { kind: 'ask', reason: 'Hermes 判定为危险操作' }
    }
    let choice: 'once' | 'session' | 'deny'
    if (st.readOnly && isWriteCommand(command || desc)) {
      choice = 'deny'
      run.emit({ type: 'log', text: `只读任务：已拒绝 ${text.slice(0, 200)}` })
    } else if (d.kind === 'auto') {
      choice = d.always ? 'session' : 'once'
      run.emit({ type: 'log', text: `Hermes 审批：${text.slice(0, 200)} → 自动${choice === 'session' ? '本会话允许' : '允许一次'}` })
    } else {
      const allow = await run.askPermission(`Hermes 请求执行：${text.slice(0, 300)}${desc && command ? `（${desc.slice(0, 120)}）` : ''}${d.reason ? ` · ${d.reason}` : ''}`)
      choice = allow ? 'once' : 'deny'
      run.emit({ type: 'log', text: `Hermes 审批：${text.slice(0, 200)} → ${allow ? '已允许' : '已拒绝'}` })
    }
    if (!runId) {
      run.emit({ type: 'log', text: '审批提交失败：缺少 run_id' })
      return
    }
    const body: Record<string, string> = { choice }
    if (requestId) body.request_id = requestId
    try {
      await hermesJson(c, 'POST', `/v1/runs/${encodeURIComponent(runId)}/approval`, body, 12_000)
    } catch (e) {
      run.emit({ type: 'log', text: `审批提交失败：${(e as Error).message}` })
    }
  }

  private stop(c: HermesConn, st: RunState): void {
    if (st.stopped) return
    st.stopped = true
    const abort = () => st.abort.abort()
    if (st.runId && c.baseUrl) {
      hermesJson(c, 'POST', `/v1/runs/${encodeURIComponent(st.runId)}/stop`, {}, 5000)
        .catch(() => undefined)
        .finally(() => setTimeout(abort, 1500))
    } else abort()
  }

  /** 进行中（含排队）的运行数 */
  get activeRuns(): number {
    return this.runs.size
  }

  dispose(): void {
    for (const r of this.runs) r.cancel()
  }
}
