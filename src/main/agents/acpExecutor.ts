/**
 * AcpExecutor：通用 ACP Client。默认接 DeepSeek Harness（dsh），也可配置 command/args 接任意 ACP Agent。
 * 一个 Agent 进程承载多个会话；并发数 concurrency；单任务超时 timeoutSec。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { AgentConfig, AgentStatus, LzTask } from '@shared/types'
import type { ExecutorEvent, ExecutorRun, IExecutor } from '../contracts'
import {
  mapSessionUpdate,
  matchModelValue,
  matchReasoningValue,
  newSessionMapState,
  pickPermissionOption,
  rawInputSummary,
  toolCallCommandText,
  type ConfigOption,
  type PermissionOption,
  type SessionMapState
} from './acp/codec'
import { ClientCapabilities, type SessionHost } from './acp/clientCaps'
import { AcpConnection, type AcpInitResult } from './acp/connection'
import { RpcRemoteError, RpcTimeoutError } from './acp/rpc'
import { childEnv, defaultWorkspace, desktopPatchPath, expandHome, fileMtime, findDshBin, readDesktopDefaultModel, which } from './dsh'
import { isWriteCommand, isWriteToolKind } from '../../shared/multi'
import { decidePermission } from './policy'
import { composeSummary } from './prompt'
import { RunHandle, Semaphore } from './runHandle'
import { classifyModelError, hasPassphrase, mismatchError, newPassphrase, pingPrompt, withDetail, type ModelOutcome, type PingResult } from './health'

/** 连通检测超时 */
const PING_TIMEOUT_MS = 45_000

interface SessionEntry {
  sessionId: string
  run: RunHandle
  host: SessionHost
  map: SessionMapState
  cancelled: boolean
  /** 已在 request_permission 中获批的命令（避免 terminal/create 再问一次） */
  approved: string[]
  /** 连通检测会话：权限请求、客户端命令一律拒绝 */
  probe?: boolean
}

export interface AcpExecutorOptions {
  clientVersion?: string
  /** 空闲多久关闭 Agent 进程（毫秒），默认 10 分钟 */
  idleCloseMs?: number
  /** 测试用：覆盖 dsh 探测 */
  findDsh?: () => string | null
  /** 测试用：覆盖桌面端 desktop profile patch 路径探测（返回 null 表示没有桌面端配置） */
  desktopPatch?: () => string | null
  /** 连通检测的固定工作目录（荔枝数据目录下 healthcheck/）；不提供时用系统临时目录 */
  healthDir?: () => string
  /** 真实任务结束时报告模型结果（被动刷新连通状态，不额外调用） */
  onModelOutcome?: (o: ModelOutcome) => void
  /** 测试用：覆盖连通检测超时（毫秒） */
  pingTimeoutMs?: number
}

const DEFAULT_TIMEOUT_SEC = 3600
/** DeepSeek Harness 内置的 ACP profile（~/.dsh/profiles/acp） */
export const DSH_DEFAULT_PROFILE = 'acp'
/** dsh 启动时对桌面端 patch 里「本 profile 没有的条目」的提示，属正常现象，不当作错误 */
const PATCH_ENTRY_MISSING_RE = /patch: entry "[^"]*" not found/

export class AcpExecutor implements IExecutor {
  private conn: AcpConnection | null = null
  private connKey = ''
  private readonly sessions = new Map<string, SessionEntry>()
  private readonly caps: ClientCapabilities
  private readonly sem: Semaphore
  private readonly runs = new Set<RunHandle>()
  private lastError = ''
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    readonly config: AgentConfig,
    private readonly opts: AcpExecutorOptions = {}
  ) {
    this.caps = new ClientCapabilities((sid) => this.sessions.get(sid)?.host)
    this.sem = new Semaphore(Math.max(1, config.concurrency ?? 2))
  }

  /** 解析启动命令；找不到返回 null */
  resolveCommand(): { command: string; args: string[] } | null {
    const c = this.config
    const args = [...(c.args ?? [])]
    let command: string | null
    const custom = (c.command ?? '').trim()
    if (custom) {
      const p = expandHome(custom)
      command = which(p) ?? (existsSync(p) ? p : null)
    } else {
      command = (this.opts.findDsh ?? findDshBin)()
    }
    if (!command) return null
    // dsh 必须指定 profile：自动探测到 dsh 且未填 profile 时使用 ACP profile
    const isDsh = !custom || /(^|\/)dsh$/.test(custom)
    const profile = (c.profile ?? '').trim() || (isDsh ? DSH_DEFAULT_PROFILE : '')
    if (profile && !args.includes('--profile')) args.push('--profile', profile)
    // 跟随桌面端：叠加桌面端 desktop profile 的 patch，服务商、Key 引用与默认模型和桌面端一致
    const desk = this.desktopPatch()
    if (desk && !args.includes('--patch')) args.push('--patch', desk)
    return { command, args }
  }

  /** 是否跟随 DeepSeek Harness 桌面端（dsh 且未手动指定 profile 时） */
  private get followsDesktop(): boolean {
    const custom = (this.config.command ?? '').trim()
    return (!custom || /(^|\/)dsh$/.test(custom)) && !(this.config.profile ?? '').trim()
  }

  /** 跟随桌面端时返回桌面端 patch 路径，否则 null */
  private desktopPatch(): string | null {
    if (!this.followsDesktop) return null
    return (this.opts.desktopPatch ?? desktopPatchPath)()
  }

  private get agentLabel(): string {
    const info = this.conn?.initResult?.agentInfo
    return info ? [info.title || info.name, info.version].filter(Boolean).join(' ') : ''
  }

  /** 是否已配置（能找到启动命令） */
  configured(): boolean {
    return !!this.resolveCommand()
  }

  status(): AgentStatus {
    const cmd = this.resolveCommand()
    if (!this.config.enabled) return { id: this.config.id, online: false, text: '已停用' }
    if (!cmd) {
      const text = (this.config.command ?? '').trim()
        ? `找不到命令：${this.config.command}`
        : '未找到 dsh（请安装 DeepSeek Harness，或设置环境变量 LIZHI_DSH_BIN）'
      return { id: this.config.id, online: false, text }
    }
    const busy = this.sem.running
    const waiting = this.sem.waiting
    let text: string
    if (busy) text = `执行中 ${busy} 项` + (waiting ? `，排队 ${waiting} 项` : '')
    else if (this.lastError) text = `待命（上次错误：${this.lastError.slice(0, 60)}）`
    else text = `在线待命（ACP${this.agentLabel ? ` · ${this.agentLabel}` : ''}）`
    return { id: this.config.id, online: true, text }
  }

  async test(): Promise<AgentStatus> {
    const st = this.status()
    if (!st.online) return st
    try {
      const init = await this.ensureConnection()
      const label = this.agentLabel
      const caps: string[] = []
      if (init.agentCapabilities?.loadSession) caps.push('可恢复会话')
      if (init.agentCapabilities?.promptCapabilities?.image) caps.push('图片')
      const auth = init.authMethods?.length ? `，需认证：${init.authMethods.map((a) => a.name || a.id).join('/')}` : ''
      const desk = this.desktopPatch() ? readDesktopDefaultModel(this.desktopPatch()) : null
      if (desk) caps.push(`跟随桌面端模型 ${desk}`)
      this.scheduleIdleClose()
      return { id: this.config.id, online: true, text: `连接正常（ACP v${init.protocolVersion ?? 1}${label ? ` · ${label}` : ''}${caps.length ? ` · ${caps.join('、')}` : ''}${auth}）` }
    } catch (e) {
      const msg = (e as Error).message
      const stderr = this.lastError && this.lastError !== msg ? `（${this.lastError.slice(0, 200)}）` : ''
      this.lastError = msg
      return { id: this.config.id, online: false, text: `连接失败：${msg}${stderr}` }
    }
  }

  private async ensureConnection(): Promise<AcpInitResult> {
    if (this.disposed) throw new Error('执行器已释放')
    const cmd = this.resolveCommand()
    if (!cmd) throw new Error(this.status().text)
    // 桌面端配置文件变化（新增服务商、改 Key）时需要重启 dsh 才生效；有任务在跑时先沿用旧进程
    const key = JSON.stringify({ ...cmd, desktop: fileMtime(this.desktopPatch()) })
    if (this.conn && (this.connKey !== key || !this.conn.alive)) {
      if (this.conn.alive && this.connKey !== key && this.sessions.size > 0) return this.conn.start()
      if (this.connKey !== key) this.conn.close()
      this.conn = null
    }
    if (!this.conn) {
      this.connKey = key
      this.conn = new AcpConnection({
        command: cmd.command,
        args: cmd.args,
        cwd: homedir(),
        env: childEnv(),
        clientVersion: this.opts.clientVersion,
        onStderr: (line) => this.onStderr(line),
        onUpdate: (sid, u) => this.onUpdate(sid, u),
        onRequest: (m, p) => this.onRequest(m, p),
        onExit: (reason) => this.onExit(reason)
      })
    }
    return this.conn.start()
  }

  private onStderr(line: string): void {
    const t = line.trim()
    if (!t || PATCH_ENTRY_MISSING_RE.test(t)) return
    this.lastError = t.slice(0, 300)
    for (const s of this.sessions.values()) s.run.emit({ type: 'log', text: `agent: ${t.slice(0, 500)}` })
  }

  private onExit(reason: string): void {
    this.lastError = reason
    for (const s of this.sessions.values()) s.run.emit({ type: 'log', text: reason })
  }

  private onUpdate(sessionId: string, update: any): void {
    const s = this.sessions.get(sessionId)
    if (!s) return
    for (const ev of mapSessionUpdate(update, s.map)) s.run.emit(ev)
  }

  private async onRequest(method: string, params: any): Promise<unknown> {
    if (method === 'session/request_permission') return this.onPermission(params)
    if (this.caps.handles(method)) return this.caps.handle(method, params)
    throw new RpcRemoteError(`客户端不支持 ${method}`, -32601)
  }

  private async onPermission(params: any): Promise<unknown> {
    const s = this.sessions.get(String(params?.sessionId ?? ''))
    const options: PermissionOption[] = Array.isArray(params?.options) ? params.options : []
    const cancelled = { outcome: { outcome: 'cancelled' } }
    if (!s || s.cancelled) return cancelled
    if (s.probe) {
      // 连通检测：权限请求一律拒绝
      const rej = pickPermissionOption(options, 'reject')
      return rej ? { outcome: { outcome: 'selected', optionId: rej } } : cancelled
    }
    const tc = params?.toolCall ?? {}
    const tr = tc.toolCallId ? s.map.tools.get(String(tc.toolCallId)) : undefined
    const title = String(tc.title || tr?.title || tc.kind || '工具调用')
    const cmdText = toolCallCommandText({ ...tc, title })
    // 只读任务：改动类工具 / 会写入的命令一律拒绝
    if (s.host.readOnly && (isWriteToolKind(tc.kind) || isWriteCommand(cmdText))) {
      s.run.emit({ type: 'log', text: `只读任务：已拒绝「${title}」` })
      const rej = pickPermissionOption(options, 'reject')
      return rej ? { outcome: { outcome: 'selected', optionId: rej } } : cancelled
    }
    const d = decidePermission(this.config.permission, cmdText)
    let optionId: string | undefined
    if (d.kind === 'auto') {
      optionId = pickPermissionOption(options, d.always ? 'allow_always' : 'allow_once')
      s.run.emit({ type: 'log', text: `权限请求：${title} → 自动${d.always ? '始终允许' : '允许一次'}` })
    } else {
      const raw = rawInputSummary(tc.rawInput)
      const label = `${title}${raw && raw !== title ? `：${raw.slice(0, 300)}` : ''}${d.reason ? `（${d.reason}）` : ''}`
      const allow = await s.run.askPermission(
        label,
        options.length ? options.map((o) => ({ id: o.optionId, label: o.name || o.optionId, ...(o.kind ? { kind: o.kind } : {}) })) : undefined
      )
      if (s.cancelled) return cancelled
      optionId = pickPermissionOption(options, allow ? 'allow_once' : 'reject')
      s.run.emit({ type: 'log', text: `权限请求：${title} → ${allow ? '已允许' : '已拒绝'}` })
    }
    if (optionId && /allow/.test(options.find((o) => o.optionId === optionId)?.kind ?? 'allow')) {
      const raw = rawInputSummary(tc.rawInput)
      if (raw) s.approved.push(raw)
    }
    return optionId ? { outcome: { outcome: 'selected', optionId } } : cancelled
  }

  private reportOutcome(o: ModelOutcome): void {
    try {
      this.opts.onModelOutcome?.(o)
    } catch {
      /* 回调出错不影响任务 */
    }
  }

  /** 会话实际使用的模型名：手动指定 > 跟随桌面端 > Agent 返回的当前模型 */
  private modelName(res: any): string | undefined {
    const manual = (this.config.model ?? '').trim()
    if (manual) return manual
    const desk = this.followsDesktop ? readDesktopDefaultModel(this.desktopPatch()) : null
    if (desk) return desk
    const opts: ConfigOption[] = Array.isArray(res?.configOptions) ? res.configOptions : []
    const m = opts.find((o: any) => o?.category === 'model' || o?.id === 'model') as any
    if (m) {
      const hit = Array.isArray(m.options) ? m.options.find((o: any) => o?.value === m.currentValue) : undefined
      const name = String(hit?.name ?? m.currentValue ?? '').trim()
      if (name) return name
    }
    const cur = res?.models?.currentModelId
    return typeof cur === 'string' && cur ? cur : undefined
  }

  /**
   * 真连通测试：启动 / 复用 Agent 进程（initialize，线路）→ 在固定的检测目录 session/new（鉴权）
   * → session/prompt 问一句带随机口令的话，收集 agent_message_chunk，回答里有口令才算通过（模型）。
   * 只读会话，权限请求与客户端命令一律拒绝；45 秒超时；结束后关闭会话，进程沿用空闲关闭。
   */
  async ping(): Promise<PingResult> {
    const t0 = Date.now()
    const done = (r: Omit<PingResult, 'latencyMs'>): PingResult => ({ ...r, latencyMs: Date.now() - t0 })
    if (!this.config.enabled) return done({ ok: false, error: '已停用' })
    if (!this.resolveCommand()) return done({ ok: false, error: this.status().text })
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const limit = this.opts.pingTimeoutMs ?? PING_TIMEOUT_MS
    let entry: SessionEntry | null = null
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        if (entry) {
          entry.cancelled = true
          this.conn?.notify('session/cancel', { sessionId: entry.sessionId })
        }
        reject(new Error('模型超时'))
      }, limit)
      timer.unref?.()
    })
    deadline.catch(() => undefined)
    let stage: 'line' | 'auth' | 'model' = 'line'
    let model: string | undefined
    try {
      await Promise.race([this.ensureConnection(), deadline])
      const conn = this.conn!
      stage = 'auth'
      const cwd = this.opts.healthDir?.() ?? join(tmpdir(), 'lizhi-healthcheck')
      mkdirSync(cwd, { recursive: true })
      const res = await Promise.race([conn.request<any>('session/new', { cwd, mcpServers: [] }, limit), deadline])
      const sessionId = String(res?.sessionId ?? '')
      if (!sessionId) throw new Error('ACP session/new 未返回 sessionId')
      const run = new RunHandle()
      const e: SessionEntry = {
        sessionId,
        run,
        map: newSessionMapState(),
        cancelled: false,
        approved: [],
        probe: true,
        host: { cwd, env: childEnv(), emit: () => undefined, approveCommand: async () => false, readOnly: true }
      }
      entry = e
      this.sessions.set(sessionId, e)
      await Promise.race([this.applyOptions(conn, e, res), deadline])
      model = this.modelName(res)
      stage = 'model'
      const pass = newPassphrase()
      const r = await Promise.race([conn.request<any>('session/prompt', { sessionId, prompt: [{ type: 'text', text: pingPrompt(pass) }] }, limit), deadline])
      const stopReason = String(r?.stopReason ?? 'end_turn')
      const text = e.map.message
      if (hasPassphrase(text, pass)) return done({ ok: true, ...(model ? { model } : {}) })
      if (stopReason === 'refusal') return done({ ok: false, error: '模型拒绝回答', ...(model ? { model } : {}) })
      return done({ ok: false, error: mismatchError(text), ...(model ? { model } : {}) })
    } catch (err) {
      if (timedOut) return done({ ok: false, error: '模型超时', ...(model ? { model } : {}) })
      const msg = (err as Error)?.message ?? String(err)
      if (stage === 'line') {
        const stderr = this.lastError && this.lastError !== msg ? `（${this.lastError.slice(0, 160)}）` : ''
        this.lastError = msg
        return done({ ok: false, error: `线路不通：${msg}${stderr}` })
      }
      const reason = classifyModelError(msg) ?? (err instanceof RpcTimeoutError ? '模型超时' : `${stage === 'auth' ? '建立会话失败' : '模型报错'}：${msg.slice(0, 160)}`)
      return done({ ok: false, error: reason === 'API Key 无效' || reason === '模型额度不足' ? withDetail(reason, msg) : reason, ...(model ? { model } : {}) })
    } finally {
      if (timer) clearTimeout(timer)
      if (entry) {
        const sid = entry.sessionId
        entry.run.finish(true, '')
        this.sessions.delete(sid)
        this.caps.releaseSession(sid)
        if (this.conn?.alive) this.conn.request('session/close', { sessionId: sid }, 10_000).catch(() => undefined)
      }
      this.scheduleIdleClose()
    }
  }

  run(task: LzTask, prompt: string): ExecutorRun {
    const run = new RunHandle()
    this.runs.add(run)
    void this.execute(run, task, prompt).finally(() => {
      this.runs.delete(run)
      this.scheduleIdleClose()
    })
    return run
  }

  private async execute(run: RunHandle, task: LzTask, prompt: string): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const release = await this.sem.acquire()
    let entry: SessionEntry | null = null
    try {
      if (run.isCancelled) return run.finish(false, '任务已取消')
      run.emit({ type: 'log', text: '正在连接 ACP Agent…' })
      await this.ensureConnection()
      const conn = this.conn!
      const cwd = this.resolveCwd(task.cwd)
      mkdirSync(cwd, { recursive: true })
      const res = await conn.request<any>('session/new', { cwd, mcpServers: [] }, 120_000)
      const sessionId = String(res?.sessionId ?? '')
      if (!sessionId) throw new Error('ACP session/new 未返回 sessionId')
      const e: SessionEntry = {
        sessionId,
        run,
        map: newSessionMapState(),
        cancelled: false,
        approved: [],
        host: {
          cwd,
          env: childEnv(),
          emit: (ev: ExecutorEvent) => run.emit(ev),
          approveCommand: (cmd) => this.approveClientCommand(e, cmd),
          ...(task.readOnly ? { readOnly: true } : {})
        }
      }
      entry = e
      this.sessions.set(sessionId, e)
      run.cancelHook = () => {
        e.cancelled = true
        conn.notify('session/cancel', { sessionId })
      }
      if (run.isCancelled) {
        e.cancelled = true
        return run.finish(false, '任务已取消')
      }
      const pi = this.resolveCommand()?.args.indexOf('--profile') ?? -1
      const profile = pi >= 0 ? this.resolveCommand()!.args[pi + 1] : ''
      run.emit({ type: 'log', text: `ACP 会话 ${sessionId} 已建立${profile ? `（profile ${profile}${this.desktopPatch() ? '，跟随桌面端配置' : ''}）` : ''}，工作目录 ${cwd}` })
      await this.applyOptions(conn, e, res)
      if (run.isCancelled || e.cancelled) return run.finish(false, '任务已取消')

      const timeoutSec = Math.max(10, this.config.timeoutSec ?? DEFAULT_TIMEOUT_SEC)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        e.cancelled = true
        run.emit({ type: 'log', text: `执行超时（>${timeoutSec} 秒），正在取消…` })
        conn.notify('session/cancel', { sessionId })
      }, timeoutSec * 1000)
      let stopReason = 'end_turn'
      try {
        const promptCall = conn.request<any>('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] })
        // 取消 / 超时后，Agent 应以 stopReason=cancelled 返回；最多再等 15 秒
        const r = await Promise.race([promptCall, this.cancelGrace(e)])
        stopReason = String(r?.stopReason ?? 'end_turn')
      } finally {
        clearTimeout(timer)
      }
      let note: string | undefined
      if (timedOut) note = `执行超时（>${timeoutSec} 秒）已取消`
      else if (stopReason === 'cancelled' || run.isCancelled) note = '任务已取消'
      else if (stopReason === 'max_tokens') note = 'Agent 输出达到 token 上限'
      else if (stopReason === 'max_turn_requests') note = 'Agent 达到单轮请求上限'
      else if (stopReason === 'refusal') note = 'Agent 拒绝执行'
      else if (stopReason !== 'end_turn') note = `结束原因：${stopReason}`
      const c = composeSummary(e.map.message, note)
      const ok = !timedOut && !run.isCancelled && stopReason === 'end_turn' && c.ok !== false
      // 拿到了模型的正常输出并正常结束：视为一次模型验证通过（被动刷新）
      if (stopReason === 'end_turn' && !timedOut && e.map.message.trim()) this.reportOutcome({ ok: true, ...(this.modelName(res) ? { model: this.modelName(res)! } : {}) })
      run.finish(ok, c.summary)
    } catch (err) {
      const msg = err instanceof RpcTimeoutError || err instanceof RpcRemoteError || err instanceof Error ? err.message : String(err)
      this.lastError = msg
      // 模型 / 服务商报错（Key 无效、额度不足等）导致的失败：标红；取消、超时、进程问题不算
      if (err instanceof RpcRemoteError && !run.isCancelled) {
        const reason = classifyModelError(msg) ?? `模型报错：${msg.slice(0, 160)}`
        this.reportOutcome({ ok: false, error: reason === 'API Key 无效' || reason === '模型额度不足' ? withDetail(reason, msg) : reason })
      }
      const partial = entry?.map.message ? composeSummary(entry.map.message).summary + '\n\n' : ''
      run.finish(false, `${partial}执行失败：${msg}`)
    } finally {
      if (entry) {
        const sid = entry.sessionId
        this.sessions.delete(sid)
        this.caps.releaseSession(sid)
        if (this.conn?.alive) this.conn.request('session/close', { sessionId: sid }, 10_000).catch(() => undefined)
      }
      release()
    }
  }

  /** 取消后等待 Agent 返回的宽限期；超时则直接返回 cancelled */
  private cancelGrace(e: SessionEntry): Promise<{ stopReason: string }> {
    return new Promise((resolveP) => {
      const tick = setInterval(() => {
        if (e.cancelled) {
          clearInterval(tick)
          const t = setTimeout(() => resolveP({ stopReason: 'cancelled' }), 15_000)
          t.unref?.()
        }
        if (e.run.isSettled) clearInterval(tick)
      }, 200)
      tick.unref?.()
    })
  }

  private resolveCwd(taskCwd?: string): string {
    const base = expandHome((this.config.cwd ?? '').trim() || defaultWorkspace())
    const c = (taskCwd ?? '').trim()
    if (!c) return base
    const p = expandHome(c)
    return isAbsolute(p) ? p : resolve(base, p)
  }

  private async approveClientCommand(e: SessionEntry, cmd: string): Promise<boolean> {
    if (e.cancelled || e.probe) return false
    if (e.host.readOnly && isWriteCommand(cmd)) {
      e.run.emit({ type: 'log', text: `只读任务：已拒绝命令 ${cmd}` })
      return false
    }
    if (e.approved.some((a) => a === cmd || a.includes(cmd) || cmd.includes(a))) return true
    const d = decidePermission(this.config.permission, cmd)
    if (d.kind === 'auto') return true
    const ok = await e.run.askPermission(`运行命令：${cmd}${d.reason ? `（${d.reason}）` : ''}`)
    if (ok) e.approved.push(cmd)
    return ok && !e.cancelled
  }

  /** 按 Agent 返回的 configOptions 设置模型与推理强度 */
  private async applyOptions(conn: AcpConnection, e: SessionEntry, res: any): Promise<void> {
    let options: ConfigOption[] = Array.isArray(res?.configOptions) ? res.configOptions : []
    const set = async (configId: string, value: string, label: string) => {
      const cur = options.find((o) => o.id === configId)
      if (cur && cur.currentValue === value) return
      try {
        const r = await conn.request<any>('session/set_config_option', { sessionId: e.sessionId, configId, value }, 60_000)
        if (Array.isArray(r?.configOptions)) options = r.configOptions
        e.run.emit({ type: 'log', text: `已设置${label}：${value}` })
      } catch (err) {
        e.run.emit({ type: 'log', text: `设置${label}失败，沿用默认：${(err as Error).message}` })
      }
    }
    // 未手动指定模型时，跟随桌面端当前的默认模型（每个会话都重新读取，桌面端改了模型立即生效）
    const fromDesktop = !(this.config.model ?? '').trim() && this.followsDesktop ? readDesktopDefaultModel(this.desktopPatch()) : null
    const model = (this.config.model ?? '').trim() || fromDesktop || ''
    if (fromDesktop) e.run.emit({ type: 'log', text: `跟随 DeepSeek Harness 桌面端模型：${fromDesktop}` })
    if (model) {
      const m = matchModelValue(options, model)
      if (m) await set(m.configId, m.value, '模型')
      else if (res?.models && Array.isArray(res.models.availableModels)) {
        const lower = model.toLowerCase()
        const hit = res.models.availableModels.find(
          (x: any) => String(x?.modelId ?? '').toLowerCase() === lower || String(x?.name ?? '').toLowerCase() === lower
        )
        if (hit) {
          try {
            await conn.request('session/set_model', { sessionId: e.sessionId, modelId: hit.modelId }, 60_000)
            e.run.emit({ type: 'log', text: `已设置模型：${hit.modelId}` })
          } catch (err) {
            e.run.emit({ type: 'log', text: `设置模型失败，沿用默认：${(err as Error).message}` })
          }
        } else e.run.emit({ type: 'log', text: `Agent 不提供模型「${model}」，沿用默认` })
      } else e.run.emit({ type: 'log', text: `Agent 未提供模型配置项，沿用默认` })
    }
    const r = this.config.reasoning
    if (r && r !== 'profile') {
      const m = matchReasoningValue(options, r)
      if (m) await set(m.configId, m.value, '推理强度')
      else e.run.emit({ type: 'log', text: 'Agent 未提供推理强度配置项，沿用默认' })
    }
  }

  private scheduleIdleClose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (this.runs.size || this.sessions.size) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (!this.runs.size && !this.sessions.size && this.conn) {
        this.conn.close()
        this.conn = null
      }
    }, this.opts.idleCloseMs ?? 10 * 60_000)
    this.idleTimer.unref?.()
  }

  /** 进行中（含排队）的运行数 */
  get activeRuns(): number {
    return this.runs.size
  }

  dispose(): void {
    this.disposed = true
    for (const r of this.runs) r.cancel()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.caps.dispose()
    // 给 session/cancel 一点时间发出去再关进程
    const c = this.conn
    this.conn = null
    if (c) setTimeout(() => c.close(), 200).unref?.()
  }
}
