/**
 * AgentManager：执行 Agent 配置（dataDir()/agents.json）、API Key（safeStorage）、执行器实例、在线状态刷新、IPC。
 */
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentConfig, AgentStatus } from '@shared/types'
import type { IAgentManager, IExecutor } from '../contracts'
import { emit, handle } from '../ipc'
import { JsonDoc, dataDir } from '../store/jsonStore'
import { AcpExecutor } from './acpExecutor'
import { findDshBin } from './dsh'
import { normalizeBase, readLocalHermes } from './hermes/api'
import { HermesExecutor } from './hermesExecutor'
import { SecretStore } from './secretStore'
import type { ModelOutcome, PingResult } from './health'

interface AgentsFile {
  version: 1
  agents: AgentConfig[]
}

type ManagedExecutor = (AcpExecutor | HermesExecutor) & IExecutor

export interface AgentManagerOptions {
  /** 线路探测间隔，默认 15 秒（只降级，不升绿） */
  refreshMs?: number
}

/** 每个 Agent 的真连通状态（内存里，每次启动重新检测） */
interface HealthState {
  health: NonNullable<AgentStatus['health']>
  modelCheckedAt?: number
  latencyMs?: number
  model?: string
  healthError?: string
  /** 当前的 error 是线路探测降级造成的（线路恢复后回到 line） */
  lineDown?: boolean
  /** 线路断过又恢复：模型未重新验证 */
  recovered?: boolean
}

const DRIVERS = ['hermes-api', 'acp'] as const
const PERMS = ['allow_once', 'allow_always', 'ask'] as const
const REASONING = ['profile', 'low', 'medium', 'high'] as const

function clampInt(v: unknown, min: number, max: number, def: number): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def
}

/** 默认两条：Hermes（地址留空）+ DeepSeek Harness（ACP 自动探测） */
export function defaultAgents(): AgentConfig[] {
  return [
    {
      id: randomUUID(),
      name: 'DeepSeek Harness',
      driver: 'acp',
      role: 'DeepSeek Harness（DeepSeek 开源 Agent，用户本机）：读写编辑文件、终端命令、代码检索（grep / glob / LSP）、开发 / 修 bug / 重构 / 测试、联网搜索与网页抓取、数据分析、写文档与幻灯片、后台脚本与批处理、定时任务、子 Agent、MCP 扩展（实际可用工具以其配置为准）',
      enabled: true,
      isDefault: true,
      command: '',
      args: [],
      profile: '',
      cwd: '',
      model: '',
      reasoning: 'profile',
      permission: 'allow_once',
      concurrency: 2,
      timeoutSec: 3600
    },
    {
      id: randomUUID(),
      name: 'Hermes',
      driver: 'hermes-api',
      role: 'Hermes Agent（Nous Research）：联网搜索与网页抓取、浏览器自动化（打开网页、填表、点击、截图）、终端命令与文件读写（本机 / SSH 远程 / Docker）、运行 Python 代码（数据处理、生成图表文件）、生成图片、识别图片、语音合成、子任务委派、定时任务、长期记忆与技能、MCP 扩展；适合运维巡检、脚本自动化、资料调研、跨机器操作（实际可用工具以其配置为准）',
      enabled: true,
      isDefault: false,
      baseUrl: '',
      model: '',
      permission: 'allow_once',
      concurrency: 1,
      timeoutSec: 3600
    }
  ]
}

/** 清洗渲染进程提交的配置 */
export function sanitizeAgent(raw: Partial<AgentConfig>, prev?: AgentConfig): AgentConfig {
  const driver = (DRIVERS as readonly string[]).includes(String(raw.driver)) ? (raw.driver as AgentConfig['driver']) : (prev?.driver ?? 'acp')
  const str = (v: unknown, def = '') => (typeof v === 'string' ? v.trim() : def)
  const cfg: AgentConfig = {
    id: str(raw.id) || prev?.id || randomUUID(),
    name: str(raw.name) || prev?.name || (driver === 'acp' ? 'ACP Agent' : 'Hermes'),
    driver,
    role: str(raw.role, prev?.role ?? ''),
    enabled: raw.enabled === undefined ? (prev?.enabled ?? true) : !!raw.enabled,
    isDefault: raw.isDefault === undefined ? (prev?.isDefault ?? false) : !!raw.isDefault,
    model: str(raw.model, prev?.model ?? ''),
    permission: (PERMS as readonly string[]).includes(String(raw.permission)) ? (raw.permission as AgentConfig['permission']) : (prev?.permission ?? 'allow_once'),
    concurrency: clampInt(raw.concurrency ?? prev?.concurrency, 1, 16, driver === 'acp' ? 2 : 1),
    timeoutSec: clampInt(raw.timeoutSec ?? prev?.timeoutSec, 30, 7 * 24 * 3600, 3600)
  }
  if (driver === 'hermes-api') {
    cfg.baseUrl = normalizeBase(raw.baseUrl ?? prev?.baseUrl ?? '')
  } else {
    cfg.command = str(raw.command, prev?.command ?? '')
    cfg.args = Array.isArray(raw.args) ? raw.args.map(String).filter((a) => a !== '') : (prev?.args ?? [])
    cfg.profile = str(raw.profile, prev?.profile ?? '')
    cfg.cwd = str(raw.cwd, prev?.cwd ?? '')
    cfg.reasoning = (REASONING as readonly string[]).includes(String(raw.reasoning)) ? (raw.reasoning as AgentConfig['reasoning']) : (prev?.reasoning ?? 'profile')
  }
  return cfg
}

export class AgentManager implements IAgentManager {
  private readonly doc: JsonDoc<AgentsFile>
  private readonly secrets: SecretStore
  private readonly executors = new Map<string, ManagedExecutor>()
  private timer: ReturnType<typeof setInterval> | null = null
  private refreshP: Promise<AgentStatus[]> | null = null
  private nextRefresh: Promise<AgentStatus[]> | null = null
  private lastEmitted = ''
  /** detectLocalHermes 读到的本机 key（只在主进程内存里），保存同地址配置时写入 */
  private detected: { baseUrl: string; apiKey: string } | null = null
  /** 真连通状态：启动检测 / 手动测试 / 真实任务被动刷新写入，线路探测只能降级 */
  private readonly health = new Map<string, HealthState>()
  /** 正在做模型检测的 Agent（同一 Agent 不并发检测） */
  private readonly checking = new Map<string, Promise<PingResult | null>>()

  constructor(private readonly opts: AgentManagerOptions = {}) {
    const file = join(dataDir(), 'agents.json')
    const first = !existsSync(file)
    this.doc = new JsonDoc<AgentsFile>(file, { version: 1, agents: [] })
    this.secrets = new SecretStore()
    if (first || !Array.isArray(this.doc.get().agents)) this.doc.set({ version: 1, agents: defaultAgents() })
    this.normalizeDefault()
    for (const a of this.doc.get().agents) this.executors.set(a.id, this.createExecutor(a))
    this.start()
  }

  /* ------------------------------ 查询 ------------------------------ */

  list(): AgentConfig[] {
    return this.doc.get().agents.map((a) => this.view(a))
  }

  private view(a: AgentConfig): AgentConfig {
    const v: AgentConfig = { ...a, args: a.args ? [...a.args] : a.args }
    if (a.driver === 'hermes-api') v.hasApiKey = this.secrets.has(a.id)
    else delete v.hasApiKey
    return v
  }

  executor(id: string): IExecutor | undefined {
    return this.executors.get(id)
  }

  /**
   * 自动派单用的 Agent：默认 Agent 模型正常就用它；否则优先已验证模型正常（model_ok）的已启用 Agent；
   * 都没有验证过时按原规则（默认 > 第一个已启用）。
   */
  defaultAgent(): AgentConfig | undefined {
    const all = this.doc.get().agents
    const def = all.find((x) => x.isDefault && x.enabled)
    const ok = (x: AgentConfig) => this.health.get(x.id)?.health === 'model_ok'
    const a = (def && ok(def) ? def : undefined) ?? all.find((x) => x.enabled && ok(x)) ?? def ?? all.find((x) => x.enabled)
    return a ? this.view(a) : undefined
  }

  /** 按 id / 名称（忽略大小写，可部分匹配）查找 */
  find(idOrName: string): AgentConfig | undefined {
    const q = idOrName.trim().toLowerCase()
    if (!q) return undefined
    const all = this.doc.get().agents
    const a =
      all.find((x) => x.id.toLowerCase() === q) ??
      all.find((x) => x.name.toLowerCase() === q) ??
      all.find((x) => x.name.toLowerCase().includes(q) || q.includes(x.name.toLowerCase()))
    return a ? this.view(a) : undefined
  }

  status(): AgentStatus[] {
    return this.doc.get().agents.map((a) => this.statusOf(a))
  }

  private statusOf(a: AgentConfig): AgentStatus {
    const ex = this.executors.get(a.id)
    // Hermes 的 status() 返回最近一次探活结果（执行中时显示进度）；ACP 实时检查启动器
    const base = ex?.status() ?? { id: a.id, online: false, text: '未初始化' }
    if (!a.enabled || !ex || !ex.configured()) return { ...base, health: 'unconfigured' }
    const h = this.health.get(a.id)
    const st: AgentStatus = { ...base }
    if (h) {
      st.health = h.health
      if (h.modelCheckedAt !== undefined) st.modelCheckedAt = h.modelCheckedAt
      if (h.latencyMs !== undefined) st.latencyMs = h.latencyMs
      if (h.model) st.model = h.model
      if (h.healthError) st.healthError = h.healthError
      if (h.recovered && h.health === 'line') st.text = `线路恢复，模型未验证 · ${base.text}`
    } else if (base.online) {
      st.health = 'line'
    } else {
      st.health = 'error'
      st.healthError = `线路不通：${base.text}`
    }
    return st
  }

  /* ------------------------------ 真连通 ------------------------------ */

  /** 写入一个 Agent 的检测结果（执行器已被替换时丢弃旧结果） */
  private applyPing(id: string, ex: ManagedExecutor, r: PingResult): void {
    if (this.executors.get(id) !== ex) return
    const prev = this.health.get(id)
    if (r.ok) {
      this.health.set(id, { health: 'model_ok', modelCheckedAt: Date.now(), latencyMs: r.latencyMs, ...(r.model ? { model: r.model } : {}) })
    } else {
      const model = r.model ?? prev?.model
      this.health.set(id, {
        health: 'error',
        latencyMs: r.latencyMs,
        healthError: r.error || '检测失败',
        ...(prev?.modelCheckedAt !== undefined ? { modelCheckedAt: prev.modelCheckedAt } : {}),
        ...(model ? { model } : {}),
        ...((r.error ?? '').startsWith('线路不通') ? { lineDown: true } : {})
      })
    }
  }

  /** 对一个 Agent 做完整 L1 线路 → L3 模型检测（ping 里含线路与鉴权），结果写回状态；未启用 / 未配置返回 null */
  private checkOne(id: string): Promise<PingResult | null> {
    const running = this.checking.get(id)
    if (running) return running
    const cfg = this.doc.get().agents.find((a) => a.id === id)
    const ex = this.executors.get(id)
    if (!cfg || !ex || !cfg.enabled || !ex.configured()) {
      this.health.delete(id)
      return Promise.resolve(null)
    }
    const prev = this.health.get(id)
    this.health.set(id, { ...(prev ?? {}), health: 'checking', recovered: false })
    this.emitStatus(true)
    const p = ex
      .ping()
      .catch((e): PingResult => ({ ok: false, latencyMs: 0, error: `检测失败：${(e as Error)?.message ?? e}` }))
      .then((r) => {
        this.applyPing(id, ex, r)
        return r
      })
      .finally(() => {
        this.checking.delete(id)
        this.emitStatus(true)
      })
    this.checking.set(id, p)
    return p
  }

  /**
   * 应用启动时调用一次：所有已启用 Agent 后台并行做 L1 → L3 检测，不阻塞；期间 health = 'checking'。
   * 返回全部完成的 Promise（调用方不必等待）。
   */
  startupCheck(): Promise<void> {
    const ids = this.doc.get().agents.map((a) => a.id)
    for (const id of ids) {
      const cfg = this.doc.get().agents.find((a) => a.id === id)!
      const ex = this.executors.get(id)
      if (cfg.enabled && ex?.configured()) this.health.set(id, { ...(this.health.get(id) ?? {}), health: 'checking' })
    }
    this.emitStatus(true)
    return Promise.all(ids.map((id) => this.checkOne(id))).then(() => undefined)
  }

  /** 真实任务的被动刷新：拿到模型正常输出 → model_ok；因 401 / 额度 / 模型报错失败 → error */
  private onModelOutcome(id: string, ex: ManagedExecutor, o: ModelOutcome): void {
    if (this.executors.get(id) !== ex) return
    const prev = this.health.get(id)
    if (o.ok) {
      const model = o.model ?? prev?.model
      this.health.set(id, {
        health: 'model_ok',
        modelCheckedAt: Date.now(),
        ...(prev?.latencyMs !== undefined ? { latencyMs: prev.latencyMs } : {}),
        ...(model ? { model } : {})
      })
    } else {
      this.health.set(id, {
        health: 'error',
        healthError: o.error,
        ...(prev?.modelCheckedAt !== undefined ? { modelCheckedAt: prev.modelCheckedAt } : {}),
        ...(prev?.latencyMs !== undefined ? { latencyMs: prev.latencyMs } : {}),
        ...(prev?.model ? { model: prev.model } : {})
      })
    }
    this.emitStatus(true)
  }

  /** 线路探测结果只能降级：断线 → error；之前因断线变红、现在恢复 → line（模型未验证），不会升成 model_ok */
  private applyLine(a: AgentConfig): void {
    const ex = this.executors.get(a.id)
    if (!a.enabled || !ex || !ex.configured()) return
    const h = this.health.get(a.id)
    if (h?.health === 'checking') return
    const base = ex.status()
    if (!base.online) {
      const err = `线路不通：${base.text.replace(/^离线：/, '')}`
      this.health.set(a.id, { ...(h ?? {}), health: 'error', healthError: err, lineDown: true, recovered: false })
    } else if (h?.lineDown) {
      const next: HealthState = { ...h, health: 'line', lineDown: false, recovered: true }
      delete next.healthError
      this.health.set(a.id, next)
    }
  }

  /* ------------------------------ 修改 ------------------------------ */

  save(input: AgentConfig & { apiKey?: string }): AgentConfig {
    const agents = this.doc.get().agents
    const idx = input.id ? agents.findIndex((a) => a.id === input.id) : -1
    const prev = idx >= 0 ? agents[idx] : undefined
    const cfg = sanitizeAgent(input, prev)
    if (idx < 0 && agents.some((a) => a.id === cfg.id)) cfg.id = randomUUID()
    const next = [...agents]
    if (idx >= 0) next[idx] = cfg
    else next.push(cfg)
    if (cfg.isDefault) for (const a of next) if (a.id !== cfg.id) a.isDefault = false
    this.doc.set({ version: 1, agents: next })
    this.normalizeDefault()

    // API Key：undefined 保持；'' 清除；其它写入
    if (cfg.driver === 'hermes-api') {
      if (typeof input.apiKey === 'string') {
        if (input.apiKey.trim()) this.secrets.set(cfg.id, input.apiKey)
        else this.secrets.delete(cfg.id)
      } else if (!this.secrets.has(cfg.id) && this.detected?.apiKey && normalizeBase(cfg.baseUrl) === this.detected.baseUrl) {
        this.secrets.set(cfg.id, this.detected.apiKey)
      }
    } else {
      this.secrets.delete(cfg.id)
    }

    // 配置变了：之前的检测结果不再代表新配置，回到「模型未验证」（只在启动时自动检测；可在设置里手动测试）
    if (!prev || JSON.stringify(prev) !== JSON.stringify(cfg) || typeof input.apiKey === 'string') this.health.delete(cfg.id)
    this.replaceExecutor(cfg)
    this.emitStatus(true)
    void this.refresh()
    return this.view(this.doc.get().agents.find((a) => a.id === cfg.id) ?? cfg)
  }

  remove(id: string): void {
    const agents = this.doc.get().agents
    if (!agents.some((a) => a.id === id)) return
    this.doc.set({ version: 1, agents: agents.filter((a) => a.id !== id) })
    this.normalizeDefault()
    this.secrets.delete(id)
    this.health.delete(id)
    const ex = this.executors.get(id)
    this.executors.delete(id)
    ex?.dispose()
    this.emitStatus(true)
  }

  /** 设置页「测试连接」：线路 / 鉴权信息（test）+ 完整模型检测（ping），结果写回状态 */
  async test(id: string): Promise<AgentStatus> {
    const ex = this.executors.get(id)
    const cfg = this.doc.get().agents.find((a) => a.id === id)
    if (!ex || !cfg) return { id, online: false, text: '执行 Agent 不存在' }
    const st = await ex.test()
    if (!st.online || !ex.configured()) {
      if (cfg.enabled && ex.configured()) {
        this.health.set(id, { ...(this.health.get(id) ?? {}), health: 'error', healthError: st.text.startsWith('API Key') ? 'API Key 无效' : `线路不通：${st.text.replace(/^连接失败：/, '')}`, lineDown: !st.text.startsWith('API Key') })
      }
      this.emitStatus(true)
      return { ...this.statusOf(cfg), online: false, text: st.text }
    }
    // 启动检测正在进行时等它结束后再测一次，保证结果是这次点击的
    await this.checking.get(id)
    const r = await this.checkOne(id)
    // 返回这次检测的结果（health / model / latencyMs / healthError 已写回状态）；text 保留线路与鉴权说明
    const merged = this.statusOf(cfg)
    if (!r) return { ...merged, text: st.text }
    return { ...merged, latencyMs: r.latencyMs, ...(r.model ? { model: r.model } : {}), text: st.text }
  }

  detectLocalHermes(): { baseUrl?: string; hasKey: boolean } | null {
    const r = readLocalHermes()
    if (!r) return null
    this.detected = { baseUrl: normalizeBase(r.baseUrl), apiKey: r.apiKey }
    return { baseUrl: this.detected.baseUrl, hasKey: !!r.apiKey }
  }

  detectDsh(): string | null {
    return findDshBin()
  }

  /* ------------------------------ 内部 ------------------------------ */

  /** 保证恰好一个默认（优先已启用的） */
  private normalizeDefault(): void {
    const agents = this.doc.get().agents
    if (!agents.length) return
    const defs = agents.filter((a) => a.isDefault)
    let keep = defs.find((a) => a.enabled) ?? defs[0]
    if (!keep) keep = agents.find((a) => a.enabled) ?? agents[0]
    let changed = false
    for (const a of agents) {
      const want = a.id === keep.id
      if (a.isDefault !== want) {
        a.isDefault = want
        changed = true
      }
    }
    if (changed) this.doc.set({ version: 1, agents: [...agents] })
  }

  private createExecutor(cfg: AgentConfig): ManagedExecutor {
    const c = { ...cfg }
    // 被动刷新：执行器在真实任务结束时报告模型结果（ex 在创建后赋值，回调只会在任务结束时触发）
    let ex: ManagedExecutor | null = null
    const onModelOutcome = (o: ModelOutcome) => {
      if (ex) this.onModelOutcome(c.id, ex, o)
    }
    if (c.driver === 'hermes-api') {
      ex = new HermesExecutor(c, { getApiKey: () => this.secrets.get(c.id), onModelOutcome })
      return ex
    }
    let version = '0.1.0'
    try {
      version = app.getVersion()
    } catch {
      /* 非 Electron 环境 */
    }
    ex = new AcpExecutor(c, { clientVersion: version, onModelOutcome, healthDir: () => join(dataDir(), 'healthcheck') })
    return ex
  }

  /** 替换执行器；旧执行器若有进行中的任务，等它们结束再释放 */
  private replaceExecutor(cfg: AgentConfig): void {
    const old = this.executors.get(cfg.id)
    this.executors.set(cfg.id, this.createExecutor(cfg))
    if (!old) return
    if (old.activeRuns === 0) return old.dispose()
    const t = setInterval(() => {
      if (old.activeRuns === 0) {
        clearInterval(t)
        old.dispose()
      }
    }, 2000)
    t.unref?.()
  }

  private start(): void {
    if (this.timer) return
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), this.opts.refreshMs ?? 15_000)
    this.timer.unref?.()
  }

  /** 刷新线路状态（不调用模型）：Hermes 探活，ACP 检查启动器；结果只能把真连通状态降级 */
  async refresh(): Promise<AgentStatus[]> {
    // 已有一轮在跑：等它结束后再跑一轮（合并成一次），保证新替换的执行器也被探测到
    if (this.refreshP) {
      this.nextRefresh ??= this.refreshP.then(() => {
        this.nextRefresh = null
        return this.refresh()
      })
      return this.nextRefresh
    }
    this.refreshP = this.doRefresh()
    try {
      return await this.refreshP
    } finally {
      this.refreshP = null
    }
  }

  private async doRefresh(): Promise<AgentStatus[]> {
    try {
      await Promise.all(
        [...this.executors.values()].map(async (ex) => {
          if (ex instanceof HermesExecutor) await ex.probe()
          else ex.status()
        })
      )
      for (const a of this.doc.get().agents) this.applyLine(a)
    } catch {
      /* 探测异常不影响下一轮 */
    }
    this.emitStatus(false)
    return this.status()
  }

  private emitStatus(force: boolean): void {
    const list = this.status()
    const key = JSON.stringify(list)
    if (!force && key === this.lastEmitted) return
    this.lastEmitted = key
    try {
      emit('agents:changed', list)
    } catch {
      /* 窗口未就绪 */
    }
  }

  registerIpc(): void {
    handle('agents', 'list', () => this.list())
    handle('agents', 'status', () => this.status())
    handle('agents', 'save', (cfg: AgentConfig & { apiKey?: string }) => this.save(cfg))
    handle('agents', 'remove', (id: string) => this.remove(id))
    handle('agents', 'test', (id: string) => this.test(id))
    handle('agents', 'detectLocalHermes', () => this.detectLocalHermes())
    handle('agents', 'detectDsh', () => this.detectDsh())
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const ex of this.executors.values()) ex.dispose()
    this.executors.clear()
    this.health.clear()
  }
}
