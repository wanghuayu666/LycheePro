/**
 * TaskService：任务队列、依赖、并发、事件日志、闭环回灌、护栏。
 *
 * 流程：chat.onAssistantDone → 解析 ```lizhi-task → enqueue（在消息里追加 task 卡片）
 * → 按依赖 / Agent 并发执行 → 事件写入 task.log 并 emit('tasks:changed')
 * → 一批（同一条消息派出的）任务全部结束后整理结果 chat.sendInternal 回灌同一会话同一账号
 * → 网页 AI 审阅，可能继续派单（受 maxRounds 限制）。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  AgentConfig,
  AgentTarget,
  AppSettings,
  DispatchCardAction,
  DispatchCardChoice,
  DispatchCardResult,
  LzAsset,
  LzBlock,
  LzMessage,
  LzRelayInfo,
  LzTask,
  MultiMode,
  TaskEnvelope,
  TaskStatus,
  TaskStep
} from '@shared/types'
import { lockKeys, locksConflict, multiAgents, parseAgentSections, titleOf } from '../../shared/multi'
import type { ExecutorEvent, ExecutorRun, IAgentManager, IChatService, ITaskService } from '../contracts'
import { emit, handle } from '../ipc'
import { JsonDoc, dataDir } from '../store/jsonStore'
import { setDangerPolicy } from '../agents/policy'
import { buildExecutorPrompt } from '../agents/prompt'
import { messageToMarkdown, parseTaskEnvelopesDetailed } from './envelope'
import { stripEcho } from '../../shared/clean'
import { buildFeedbackMessage, diffStepText } from './feedback'
import { autoPlaceholderNotice, placeholderNotice } from '../../shared/taskcode'
import { aiAsksToDispatch } from '../../shared/intent'
import { ASK_MESSAGE, ASK_TITLE, CONFIRM_TEXT, MUST_FAILED_TITLE, NUDGED_NOTICE, isMustTurn, nudgeText, planNoDispatch } from './nudge'

/** 派单卡按钮的结果 */
export interface DispatchCardActionResult {
  ok: boolean
  /** 显示给用户的结果 / 失败原因 */
  text: string
  /** 直接派单派出的任务数 */
  count?: number
}

/**
 * ChatService 在契约（IChatService）之外提供的派单卡能力：内部派单提醒、改写块、取用户原话、换个 AI 再问。
 * 都是可选的（测试替身可以不实现），没有时对应按钮返回失败原因。
 */
export interface ChatDispatchExtras {
  sendInternal(opts: {
    conversationId: string
    accountId?: string
    text: string
    tag?: string
    relay?: LzRelayInfo
    allowTasks?: boolean
    nudge?: { of: string; kind: 'must' | 'confirm'; reason?: string }
  }): Promise<LzMessage>
  updateBlock(messageId: string, blockId: string, patch: Partial<LzBlock>): LzBlock | undefined
  userRequestFor(messageId: string): { userMessageId: string; text: string; attachments: LzAsset[]; rootMessageId: string } | undefined
  askOtherAi(messageId: string): Promise<{ ok: boolean; label?: string; error?: string }>
}

/** 「确认派单」（占位符任务单）的结果 */
export interface ForceDispatchResult {
  ok: boolean
  /** 派出的任务数 */
  count?: number
  error?: string
}

export interface TaskServiceDeps {
  agents: IAgentManager
  chat: IChatService
  settings: () => AppSettings
}

interface TasksFile {
  version: 1
  tasks: LzTask[]
}

interface Runtime {
  run: ExecutorRun
  toolSteps: Map<string, string>
  planStepId?: string
  /** 正在流式追加的步骤（message / 思考） */
  streamStepId?: string
  streamKind?: 'message' | 'thinking'
  watchdog?: ReturnType<typeof setTimeout>
}

const TERMINAL: TaskStatus[] = ['done', 'failed', 'cancelled', 'skipped']
const ACTIVE: TaskStatus[] = ['running', 'waiting_approval']
const MAX_TASKS = 500
const MAX_STEPS = 1500
const MAX_STEP_TEXT = 20_000
const THINK_TITLE = '思考'

export function isTerminal(s: TaskStatus): boolean {
  return TERMINAL.includes(s)
}

export class TaskService implements ITaskService {
  private readonly doc: JsonDoc<TasksFile>
  private readonly runtimes = new Map<string, Runtime>()
  /** 回灌后等待网页 AI 回复：conversationId → 下一轮轮次 */
  private readonly awaitingReply = new Map<string, number>()
  private readonly processed = new Set<string>()
  /** 已派过单的任务码（一次性） */
  private readonly usedCodes = new Set<string>()
  /** 任务单把任务码写成占位符、等用户「确认派单」的消息：messageId → 当时的协作轮次 */
  private readonly placeholderPending = new Map<string, number>()
  /** 已自动追发过的回复（messageId，每条用户消息对应的回复最多追发 1 次） */
  private readonly nudged = new Set<string>()
  /** 挂了派单确认卡的回复：messageId → 当时的协作轮次 */
  private readonly askRound = new Map<string, number>()
  /** 派单卡按钮正在处理中（messageId:blockId），防重复点击 */
  private readonly cardBusy = new Set<string>()
  /** stopAll 后不再回灌的批次（messageId） */
  private readonly suppressed = new Set<string>()
  /** 已回灌过的批次签名，避免重复 */
  private readonly fedBack = new Map<string, string>()
  private readonly emitTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private unsubscribe: (() => void) | null = null
  private pumping = false
  private stopping = false

  constructor(private readonly deps: TaskServiceDeps, file = join(dataDir(), 'tasks.json')) {
    this.doc = new JsonDoc<TasksFile>(file, { version: 1, tasks: [] })
    if (!Array.isArray(this.doc.get().tasks)) this.doc.set({ version: 1, tasks: [] })
    this.recover()
    setDangerPolicy(() => (this.deps.settings().dangerousCommand === 'allow_once' ? 'allow_once' : 'ask'))
    this.unsubscribe = deps.chat.onAssistantDone((msg) => this.handleAssistant(msg))
  }

  /* ------------------------------ 存取 ------------------------------ */

  private get tasks(): LzTask[] {
    return this.doc.get().tasks
  }

  get(id: string): LzTask | undefined {
    return this.tasks.find((t) => t.id === id)
  }

  list(conversationId?: string): LzTask[] {
    const all = conversationId ? this.tasks.filter((t) => t.conversationId === conversationId) : this.tasks
    return all.map((t) => this.clone(t))
  }

  private clone(t: LzTask): LzTask {
    return { ...t, log: t.log.map((s) => ({ ...s })), steps: t.steps ? [...t.steps] : t.steps, dependsOn: t.dependsOn ? [...t.dependsOn] : t.dependsOn }
  }

  private persist(): void {
    let tasks = this.tasks
    if (tasks.length > MAX_TASKS) {
      const drop = new Set(
        tasks
          .filter((t) => isTerminal(t.status))
          .sort((a, b) => (a.endedAt ?? a.createdAt) - (b.endedAt ?? b.createdAt))
          .slice(0, tasks.length - MAX_TASKS)
          .map((t) => t.id)
      )
      tasks = tasks.filter((t) => !drop.has(t.id))
    }
    this.doc.set({ version: 1, tasks })
  }

  /** 节流广播（同一任务 ≤ 每 80ms 一次） */
  private changed(t: LzTask, immediate = false): void {
    this.persist()
    const fire = () => {
      this.emitTimers.delete(t.id)
      const cur = this.get(t.id)
      if (!cur) return
      try {
        emit('tasks:changed', this.clone(cur))
      } catch {
        /* 窗口未就绪 */
      }
    }
    if (immediate) {
      const tm = this.emitTimers.get(t.id)
      if (tm) clearTimeout(tm)
      fire()
      return
    }
    if (this.emitTimers.has(t.id)) return
    this.emitTimers.set(t.id, setTimeout(fire, 80))
  }

  /** 应用重启：中断中的任务标记失败，排队的标记取消 */
  private recover(): void {
    let dirty = false
    const now = Date.now()
    for (const t of this.tasks) {
      if (ACTIVE.includes(t.status)) {
        t.status = 'failed'
        t.endedAt = now
        t.summary = (t.summary ? t.summary + '\n\n' : '') + '应用重启，任务已中断'
        dirty = true
      } else if (t.status === 'queued') {
        t.status = 'cancelled'
        t.endedAt = now
        t.summary = '应用重启，排队中的任务已取消'
        dirty = true
      }
      for (const s of t.log) {
        if (s.status === 'running' || s.status === 'pending') {
          s.status = 'error'
          dirty = true
        }
      }
    }
    if (dirty) this.persist()
  }

  private addStep(t: LzTask, step: Omit<TaskStep, 'id' | 'at'> & { id?: string }): TaskStep {
    const s: TaskStep = { id: step.id ?? randomUUID(), at: Date.now(), ...step } as TaskStep
    if (s.text && s.text.length > MAX_STEP_TEXT) s.text = s.text.slice(0, MAX_STEP_TEXT) + '…'
    t.log.push(s)
    if (t.log.length > MAX_STEPS) {
      // 保留开头 50 条与最近的步骤；不丢弃待审批步骤
      const head = t.log.slice(0, 50)
      const rest = t.log.slice(50).filter((x, i, arr) => x.kind === 'permission' || i >= arr.length - (MAX_STEPS - 100))
      t.log = [...head, { id: randomUUID(), kind: 'log', text: '（中间部分日志已省略）', at: Date.now() }, ...rest]
    }
    return s
  }

  /* ------------------------------ 入队 ------------------------------ */

  private findAgent(q: string | undefined): AgentConfig | undefined {
    const list = this.deps.agents.list()
    const s = (q ?? '').trim().toLowerCase()
    if (!s) return undefined
    return (
      list.find((a) => a.id.toLowerCase() === s) ??
      list.find((a) => a.name.toLowerCase() === s) ??
      list.find((a) => a.name.toLowerCase().includes(s) || s.includes(a.name.toLowerCase())) ??
      (/(dsh|deepseek|harness|acp)/.test(s) ? list.find((a) => a.driver === 'acp') : /hermes/.test(s) ? list.find((a) => a.driver === 'hermes-api') : undefined)
    )
  }

  /** 并行范围内负载最轻的 Agent（排队 + 执行中最少） */
  private lightest(list: AgentConfig[]): AgentConfig | undefined {
    const load = (a: AgentConfig) => this.tasks.filter((t) => t.agentId === a.id && (t.status === 'queued' || ACTIVE.includes(t.status))).length
    return [...list].sort((a, b) => load(a) - load(b))[0]
  }

  private resolveAgent(env: TaskEnvelope, override?: string, forced?: string, allowed?: AgentConfig[]): { agent?: AgentConfig; note?: string; error?: string } {
    // 多 Agent 并行：只在勾选范围内分派；AI 写了范围外的 Agent 就改派负载最轻的那个
    if (!forced && allowed?.length) {
      const named = env.agent ? this.findAgent(env.agent) : undefined
      if (named && allowed.some((a) => a.id === named.id)) return { agent: named }
      const pick = this.lightest(allowed)!
      return env.agent ? { agent: pick, note: `「${env.agent}」不在并行范围内，已改派「${pick.name}」` } : { agent: pick, note: `任务单没写 Agent，已分给「${pick.name}」` }
    }
    // 用户在输入框选定了执行端：必须用它，忽略任务单里 AI 写的 agent
    if (forced) {
      const a = this.deps.agents.list().find((x) => x.id === forced)
      if (!a) return { error: '你选择的执行 Agent 已被删除，请在输入框重新选择' }
      if (!a.enabled) return { agent: a, error: `你选择的执行 Agent「${a.name}」已停用，请在设置里启用或重新选择` }
      const named = env.agent ? this.findAgent(env.agent) : undefined
      const note = env.agent && named?.id !== a.id ? `网页 AI 指定了「${env.agent}」，已按你的选择改派「${a.name}」` : undefined
      return note ? { agent: a, note } : { agent: a }
    }
    if (override) {
      const a = this.findAgent(override)
      if (a?.enabled) return { agent: a }
    }
    if (env.agent) {
      const a = this.findAgent(env.agent)
      if (a?.enabled) return { agent: a }
      const d = this.deps.agents.defaultAgent()
      return { agent: d, note: `未找到可用的执行 Agent「${env.agent}」，改用默认${d ? `「${d.name}」` : ''}` }
    }
    return { agent: this.deps.agents.defaultAgent() }
  }

  enqueue(
    conversationId: string,
    messageId: string,
    envelopes: TaskEnvelope[],
    agentOverride?: string,
    round = 0,
    forcedAgentId?: string,
    opts: { multi?: { agents: AgentConfig[]; mode: MultiMode }; direct?: boolean; forced?: (string | undefined)[]; planner?: { agentIds: string[] }; code?: string } = {}
  ): LzTask[] {
    const now = Date.now()
    const created: LzTask[] = []
    const byTitle = new Map<string, string>()
    for (const [ei, env] of envelopes.entries()) {
      const { agent, note, error } = this.resolveAgent(env, agentOverride, opts.forced?.[ei] ?? forcedAgentId, opts.multi?.agents)
      const readOnly = !!env.readonly || opts.multi?.mode === 'same' || !!opts.planner
      const t: LzTask = {
        id: randomUUID(),
        conversationId,
        messageId,
        title: env.title,
        goal: env.goal,
        ...(env.steps?.length ? { steps: [...env.steps] } : {}),
        ...(env.acceptance ? { acceptance: env.acceptance } : {}),
        ...(env.cwd ? { cwd: env.cwd } : {}),
        agentId: agent?.id ?? '',
        status: 'queued',
        createdAt: now + created.length,
        log: [],
        round,
        ...(env.targets?.length && !readOnly ? { targets: [...env.targets] } : {}),
        ...(readOnly ? { readOnly: true } : {}),
        ...(opts.direct ? { direct: true } : {}),
        ...(opts.planner ? { planner: opts.planner } : {}),
        ...(opts.code ? { code: `${opts.code}-${ei + 1}` } : {})
      }
      this.addStep(t, { kind: 'log', text: `任务已创建${t.code ? `（${t.code}）` : ''}，执行 Agent：${agent?.name ?? '（无）'}` })
      if (note) this.addStep(t, { kind: 'log', text: note })
      if (readOnly) this.addStep(t, { kind: 'log', text: '只读任务：只查看、不改动文件，可与其他任务同时执行' })
      else if (t.targets?.length) this.addStep(t, { kind: 'log', text: `改动目标：${t.targets.join('、')}` })
      if (!agent || error) {
        t.status = 'failed'
        t.endedAt = now
        t.summary = error ?? '没有可用的执行 Agent（请在设置里启用或添加）'
      }
      created.push(t)
      if (!byTitle.has(env.title.trim().toLowerCase())) byTitle.set(env.title.trim().toLowerCase(), t.id)
    }
    // 依赖：同批 title / 序号（1 起）/ 会话内已有任务的 title 或 id
    const prior = this.tasks.filter((x) => x.conversationId === conversationId)
    envelopes.forEach((env, i) => {
      const t = created[i]
      const deps: string[] = []
      for (const raw of env.depends_on ?? []) {
        const key = raw.trim().toLowerCase().replace(/^#/, '')
        let id = byTitle.get(key)
        if (!id && /^\d+$/.test(key)) id = created[Number(key) - 1]?.id
        if (!id) id = prior.find((p) => p.id === raw.trim())?.id ?? [...prior].reverse().find((p) => p.title.trim().toLowerCase() === key)?.id
        if (id && id !== t.id && !deps.includes(id)) deps.push(id)
        else if (!id) this.addStep(t, { kind: 'log', text: `找不到依赖任务「${raw}」，已忽略` })
      }
      if (deps.length) t.dependsOn = deps
    })
    // 循环依赖检测
    const ids = new Map(created.map((t) => [t.id, t]))
    const state = new Map<string, number>()
    const cyc = new Set<string>()
    const dfs = (id: string, path: string[]): void => {
      const s = state.get(id)
      if (s === 1) {
        for (const p of path.slice(path.indexOf(id))) cyc.add(p)
        return
      }
      if (s === 2) return
      state.set(id, 1)
      for (const d of ids.get(id)?.dependsOn ?? []) if (ids.has(d)) dfs(d, [...path, d])
      state.set(id, 2)
    }
    for (const t of created) dfs(t.id, [t.id])
    for (const t of created) {
      if (cyc.has(t.id) && t.status === 'queued') {
        t.status = 'failed'
        t.endedAt = now
        t.summary = '任务之间存在循环依赖，无法执行'
      }
    }

    this.doc.get().tasks.push(...created)
    this.persist()
    for (const t of created) {
      try {
        this.deps.chat.appendBlock(messageId, { kind: 'task', id: randomUUID(), taskId: t.id })
      } catch {
        /* 消息可能已不存在 */
      }
      this.changed(t, true)
    }
    this.pump()
    return created.map((t) => this.clone(t))
  }

  /* ------------------------------ 调度 ------------------------------ */

  private pump(): void {
    if (this.pumping || this.stopping) return
    this.pumping = true
    try {
      let progressed = true
      while (progressed) {
        progressed = false
        const queued = this.tasks.filter((t) => t.status === 'queued').sort((a, b) => a.createdAt - b.createdAt)
        for (const t of queued) {
          const deps = (t.dependsOn ?? []).map((id) => this.get(id)).filter((x): x is LzTask => !!x)
          const bad = deps.find((d) => d.status === 'failed' || d.status === 'cancelled' || d.status === 'skipped')
          if (bad) {
            this.endTask(t, 'skipped', `前置任务「${bad.title}」${bad.status === 'failed' ? '失败' : bad.status === 'cancelled' ? '已取消' : '被跳过'}，本任务已跳过`)
            progressed = true
            continue
          }
          if (!deps.every((d) => d.status === 'done')) continue
          const cfg = this.deps.agents.list().find((a) => a.id === t.agentId)
          const ex = this.deps.agents.executor(t.agentId)
          if (!cfg || !ex || !cfg.enabled) {
            this.endTask(t, 'failed', cfg && !cfg.enabled ? `执行 Agent「${cfg.name}」已停用` : '执行 Agent 不存在')
            progressed = true
            continue
          }
          const active = this.tasks.filter((x) => x.agentId === t.agentId && ACTIVE.includes(x.status)).length
          if (active >= Math.max(1, cfg.concurrency ?? 1)) continue
          // 目标锁：同一目标同一时间只允许一个会改动的任务在执行（只读任务不占锁）
          if (!t.readOnly) {
            const agentsAll = this.deps.agents.list()
            const cwdOf = (x: LzTask) => agentsAll.find((a) => a.id === x.agentId)?.cwd
            const mine = lockKeys(t, cwdOf(t))
            const holder = this.tasks.find((x) => x.id !== t.id && !x.readOnly && ACTIVE.includes(x.status) && locksConflict(mine, lockKeys(x, cwdOf(x))))
            if (holder) {
              const msg = `等待「${holder.title}」完成（同一改动目标）`
              const last = [...t.log].reverse().find((x) => x.kind === 'log')
              if (last?.text !== msg) {
                this.addStep(t, { kind: 'log', text: msg })
                this.changed(t)
              }
              continue
            }
          }
          this.start(t, cfg)
          progressed = true
        }
      }
    } finally {
      this.pumping = false
    }
  }

  private start(t: LzTask, cfg: AgentConfig): void {
    const ex = this.deps.agents.executor(cfg.id)!
    t.status = 'running'
    t.startedAt = Date.now()
    delete t.endedAt
    this.addStep(t, { kind: 'log', text: `开始执行（${cfg.name}）` })
    const prompt = t.planner ? this.plannerPrompt(t) : buildExecutorPrompt(t, { agentRole: cfg.role, ...(cfg.cwd ? { cwd: cfg.cwd } : {}) })
    let run: ExecutorRun
    try {
      run = ex.run(this.clone(t), prompt)
    } catch (e) {
      this.endTask(t, 'failed', `启动失败：${(e as Error).message}`)
      return
    }
    const rt: Runtime = { run, toolSteps: new Map() }
    this.runtimes.set(t.id, rt)
    // 兜底看门狗：执行器自身超时之外再留 90 秒
    const limit = (Math.max(10, cfg.timeoutSec ?? 3600) + 90) * 1000
    rt.watchdog = setTimeout(() => {
      const cur = this.get(t.id)
      if (!cur || isTerminal(cur.status)) return
      this.addStep(cur, { kind: 'log', text: '执行超时，强制停止' })
      run.cancel()
      setTimeout(() => {
        const c2 = this.get(t.id)
        if (c2 && !isTerminal(c2.status)) this.finishRun(c2.id, { ok: false, summary: `执行超时（>${cfg.timeoutSec ?? 3600} 秒）` })
      }, 20_000).unref?.()
    }, limit)
    rt.watchdog.unref?.()
    run.onEvent((ev) => this.onEvent(t.id, ev))
    run.done.then(
      (r) => this.finishRun(t.id, r),
      (e) => this.finishRun(t.id, { ok: false, summary: `执行异常：${(e as Error)?.message ?? e}` })
    )
    this.changed(t, true)
  }

  private onEvent(taskId: string, ev: ExecutorEvent): void {
    const t = this.get(taskId)
    const rt = this.runtimes.get(taskId)
    if (!t || !rt || isTerminal(t.status)) return
    const stepById = (id?: string) => (id ? t.log.find((s) => s.id === id) : undefined)
    if (ev.type === 'message' || ev.type === 'thinking') {
      const kind = ev.type
      const cur = rt.streamKind === kind ? stepById(rt.streamStepId) : undefined
      if (cur && t.log[t.log.length - 1] === cur) {
        cur.text = (cur.text ?? '') + ev.text
        if (cur.text.length > MAX_STEP_TEXT) cur.text = '…' + cur.text.slice(cur.text.length - MAX_STEP_TEXT)
      } else {
        const s = this.addStep(t, kind === 'message' ? { kind: 'message', text: ev.text } : { kind: 'log', title: THINK_TITLE, text: ev.text })
        rt.streamStepId = s.id
        rt.streamKind = kind
      }
      this.changed(t)
      return
    }
    rt.streamStepId = undefined
    rt.streamKind = undefined
    switch (ev.type) {
      case 'tool': {
        const sid = rt.toolSteps.get(ev.id)
        const s = stepById(sid)
        if (s) {
          s.title = ev.title || s.title
          s.status = ev.status
          if (ev.detail) s.text = ev.detail.slice(0, MAX_STEP_TEXT)
        } else {
          const n = this.addStep(t, { kind: 'tool', title: ev.title, status: ev.status, ...(ev.detail ? { text: ev.detail } : {}) })
          rt.toolSteps.set(ev.id, n.id)
        }
        break
      }
      case 'plan': {
        const text = ev.entries.map((e) => `${e.status === 'completed' ? '[x]' : e.status === 'in_progress' ? '[~]' : '[ ]'} ${e.content}`).join('\n')
        const s = stepById(rt.planStepId)
        if (s) {
          s.text = text
          s.at = Date.now()
        } else rt.planStepId = this.addStep(t, { kind: 'plan', title: '计划', text }).id
        break
      }
      case 'diff':
        this.addStep(t, { kind: 'diff', title: ev.path, status: 'done', text: diffStepText(ev.oldText, ev.newText) })
        break
      case 'permission':
        this.addStep(t, { id: ev.id, kind: 'permission', title: ev.title, status: 'pending', text: ev.options.map((o) => o.label).join(' / ') })
        t.status = 'waiting_approval'
        this.changed(t, true)
        return
      case 'log':
        this.addStep(t, { kind: 'log', text: ev.text })
        break
    }
    this.changed(t)
  }

  private finishRun(taskId: string, r: { ok: boolean; summary: string }): void {
    const t = this.get(taskId)
    const rt = this.runtimes.get(taskId)
    if (rt?.watchdog) clearTimeout(rt.watchdog)
    this.runtimes.delete(taskId)
    if (!t) return
    for (const s of t.log) if (s.kind === 'permission' && s.status === 'pending') s.status = 'error'
    if (isTerminal(t.status)) {
      // 已被用户取消：保留取消状态，补上执行器的输出
      if (!t.summary && r.summary) t.summary = r.summary
      this.changed(t, true)
      this.afterEnd(t)
      return
    }
    this.endTask(t, r.ok ? 'done' : 'failed', r.summary)
  }

  private endTask(t: LzTask, status: TaskStatus, summary: string): void {
    t.status = status
    t.endedAt = Date.now()
    t.summary = summary
    this.addStep(t, { kind: 'result', title: status === 'done' ? '完成' : status === 'skipped' ? '已跳过' : status === 'cancelled' ? '已取消' : '失败', status: status === 'done' ? 'done' : 'error', text: summary })
    this.changed(t, true)
    if (t.planner && status === 'done') this.spawnFromPlanner(t)
    this.afterEnd(t)
  }

  private afterEnd(t: LzTask): void {
    this.pump()
    this.checkBatch(t.messageId)
  }

  /* ------------------------------ 回灌 ------------------------------ */

  private checkBatch(messageId: string): void {
    const batch = this.tasks.filter((t) => t.messageId === messageId)
    if (!batch.length || batch.some((t) => !isTerminal(t.status))) return
    if (this.suppressed.has(messageId)) return
    if (batch.every((t) => t.status === 'cancelled' || t.status === 'skipped')) return
    // 跳过网页 AI 直接派发的任务：结果只留在任务卡里，不回传网页 AI
    if (batch.every((t) => t.direct)) return
    const sig = batch.map((t) => `${t.id}:${t.status}:${t.endedAt}`).join('|')
    if (this.fedBack.get(messageId) === sig) return
    this.fedBack.set(messageId, sig)
    const settings = this.deps.settings()
    const round = Math.max(...batch.map((t) => t.round)) + 1
    const names = new Map(this.deps.agents.list().map((a) => [a.id, a.name]))
    const text = buildFeedbackMessage(batch, { round, maxRounds: Math.max(1, settings.maxRounds), agentName: (id) => names.get(id) ?? id })
    const conversationId = batch[0].conversationId
    const accountId = this.deps.chat.getMessage(messageId)?.accountId
    this.awaitingReply.set(conversationId, round)
    let p: Promise<LzMessage>
    try {
      const agentNames: string[] = []
      for (const t of batch) {
        const n = names.get(t.agentId) ?? t.agentId
        if (n && !agentNames.includes(n)) agentNames.push(n)
      }
      const relay: LzRelayInfo = {
        kind: 'task-result',
        round,
        maxRounds: Math.max(1, settings.maxRounds),
        taskIds: batch.map((t) => t.id),
        total: batch.length,
        done: batch.filter((t) => t.status === 'done').length,
        failed: batch.filter((t) => t.status === 'failed').length,
        agents: agentNames
      }
      // 还没到轮次上限、且用户没选「停止派单」时，回传这一轮才发任务码，让 AI 可以继续派单
      const target = this.deps.chat.agentTarget?.(conversationId) ?? { kind: 'auto' as const }
      const allowTasks = round < Math.max(1, settings.maxRounds) && target.kind !== 'none'
      p = this.deps.chat.sendInternal({ conversationId, ...(accountId ? { accountId } : {}), text, tag: 'lizhi-task-result', relay, allowTasks })
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      (reply) => this.handleAssistant(reply, round),
      (e) => {
        if (this.awaitingReply.get(conversationId) === round) this.awaitingReply.delete(conversationId)
        for (const t of batch) {
          const cur = this.get(t.id)
          if (!cur) continue
          this.addStep(cur, { kind: 'log', text: `执行结果回传网页 AI 失败：${(e as Error)?.message ?? e}` })
          this.changed(cur)
        }
      }
    )
  }

  /** 处理一条完成的 assistant 消息：解析任务单并入队 */
  handleAssistant(msg: LzMessage, roundHint?: number): LzTask[] {
    if (!msg || msg.role !== 'assistant' || msg.status !== 'done') return []
    if (this.processed.has(msg.id)) return []
    this.processed.add(msg.id)
    if (this.processed.size > 2000) {
      const first = this.processed.values().next().value
      if (first !== undefined) this.processed.delete(first)
    }
    let round = roundHint
    const waiting = this.awaitingReply.get(msg.conversationId)
    if (waiting !== undefined && (roundHint === undefined || roundHint === waiting)) {
      round = waiting
      this.awaitingReply.delete(msg.conversationId)
    }
    round = round ?? 0
    const r = this.parseReply(msg, round)
    if (msg.taskCode && !r.dispatched) this.afterNoDispatch(msg, round, r.source)
    return r.tasks
  }

  /** 解析一条回复里的任务单并派发；dispatched = 派出了任务、或有等用户「确认派单」的占位符任务单、或本轮码已用过 */
  private parseReply(msg: LzMessage, round: number): { tasks: LzTask[]; dispatched: boolean; source: string } {
    // 只认 AI 自己写的文字：优先网络流原文；没有时用显示内容去掉网页回显（荔枝发出去的协议 / 原话 / 回传）后的部分
    const source = msg.rawText ?? messageToMarkdown({ blocks: stripEcho(msg.blocks, msg.sentText ?? '') })
    const out = (tasks: LzTask[], dispatched = tasks.length > 0) => ({ tasks, dispatched, source })
    const code = msg.taskCode
    if (!code) {
      // 本轮没有发任务码（停止派单 / 已到轮次上限 / 旧消息）：任何任务单都不派发
      const probe = parseTaskEnvelopesDetailed(source)
      if (probe.envelopes.length) {
        const target = this.deps.chat.agentTarget?.(msg.conversationId) ?? { kind: 'auto' as const }
        const max = Math.max(1, this.deps.settings().maxRounds)
        this.appendError(
          msg.id,
          target.kind === 'none'
            ? `当前选择「停止派单」，本条回复里的 ${probe.envelopes.length} 个任务单未执行（在输入框选择执行 Agent 后重新发送即可）`
            : round >= max
              ? `已达到最大协作轮次（${max}），本条回复里的 ${probe.envelopes.length} 个任务单未执行`
              : `本轮没有任务码，回复里的 ${probe.envelopes.length} 个任务单未执行`
        )
      }
      return out([])
    }
    const { envelopes, errors, missingCode, wrongCode, placeholderEnvelopes } = parseTaskEnvelopesDetailed(source, { code })
    const why = msg.intentReason ? `（判定：${msg.intentReason}）` : ''
    if (!envelopes.length) {
      if (wrongCode) this.appendError(msg.id, `任务码不符（本轮是 ${code}），${wrongCode} 个任务单未派单${why}`)
      else if (missingCode) this.appendError(msg.id, `任务单没有写本轮任务码 ${code}，${missingCode} 个任务单未派单${why}`)
      else if (placeholderEnvelopes.length && !this.usedCodes.has(code)) {
        // AI 自己写的任务单把任务码写成了占位符（协议示例的回显已在解析时静默丢弃；source 是网络流原文或去掉回显后的内容）：
        // 本轮发过码、码没用过、没选「停止派单」、没到轮次上限 → 按本轮码自动派单，只留一条信息提示
        const target = this.deps.chat.agentTarget?.(msg.conversationId) ?? { kind: 'auto' as const }
        const max = Math.max(1, this.deps.settings().maxRounds)
        if (target.kind !== 'none' && round < max) {
          const r = this.dispatchParsed(msg, placeholderEnvelopes, round, code)
          if (r.error) this.appendError(msg.id, r.error)
          else if (r.tasks.length) this.appendNotice(msg.id, autoPlaceholderNotice(code, r.tasks.length, msg.intentReason))
          return out(r.tasks, r.tasks.length > 0 || !!r.used)
        }
        // 不满足自动派单条件：等用户点「确认派单」
        this.placeholderPending.set(msg.id, round)
        if (this.placeholderPending.size > 500) {
          const first = this.placeholderPending.keys().next().value
          if (first !== undefined) this.placeholderPending.delete(first)
        }
        this.appendError(msg.id, placeholderNotice(code, placeholderEnvelopes.length, msg.intentReason))
        return out([], true)
      } else if (errors.length) this.appendError(msg.id, `任务单解析失败：${errors[0]}${why}`)
      return out([])
    }
    const r = this.dispatchParsed(msg, envelopes, round, code)
    if (r.error) this.appendError(msg.id, r.error)
    return out(r.tasks, r.tasks.length > 0 || !!r.used)
  }


  /* ------------------------------ 派单提醒与派单卡 ------------------------------ */

  private get extras(): Partial<ChatDispatchExtras> {
    return this.deps.chat as unknown as Partial<ChatDispatchExtras>
  }

  /** 有任务码却没派出任务：必须派单 → 自动追发 / 未派单卡；由你判断且 AI 反问 → 确认卡 */
  private afterNoDispatch(msg: LzMessage, round: number, source: string): void {
    const target = this.deps.chat.agentTarget?.(msg.conversationId) ?? { kind: 'auto' as const }
    const max = Math.max(1, this.deps.settings().maxRounds)
    const must = isMustTurn(msg)
    const plan = planNoDispatch({
      must,
      ...(msg.nudgeOf && msg.nudgeKind ? { nudgeReply: msg.nudgeKind } : {}),
      stopped: target.kind === 'none',
      round,
      maxRounds: max,
      alreadyNudged: this.nudged.has(msg.id),
      // 必须派单档反问也走自动追发，不用识别
      asked: !must && !msg.nudgeOf && aiAsksToDispatch(source, this.deps.agents.list().map((a) => a.name)),
      ...(msg.intentReason ? { reason: msg.intentReason } : {})
    })
    if (plan.kind === 'nudge') this.nudge(msg, round)
    else if (plan.kind === 'must_failed') this.appendCard(msg.id, 'must_failed', plan.why, MUST_FAILED_TITLE)
    else if (plan.kind === 'ask') {
      this.askRound.set(msg.id, round)
      if (this.askRound.size > 500) {
        const first = this.askRound.keys().next().value
        if (first !== undefined) this.askRound.delete(first)
      }
      this.appendCard(msg.id, 'ask', ASK_MESSAGE, ASK_TITLE)
    }
  }

  /** 必须派单却没派：给同一会话同一账号追发一次（带新的必须派单任务码，计入轮次） */
  private nudge(msg: LzMessage, round: number): void {
    const send = this.extras.sendInternal
    if (!send) return
    this.nudged.add(msg.id)
    if (this.nudged.size > 2000) {
      const first = this.nudged.values().next().value
      if (first !== undefined) this.nudged.delete(first)
    }
    this.appendCard(msg.id, 'nudged', NUDGED_NOTICE, undefined, true)
    const next = round + 1
    this.awaitingReply.set(msg.conversationId, next)
    let p: Promise<LzMessage>
    try {
      p = send.call(this.deps.chat, {
        conversationId: msg.conversationId,
        ...(msg.accountId ? { accountId: msg.accountId } : {}),
        text: nudgeText(msg.intentReason),
        tag: 'lizhi-dispatch-nudge',
        allowTasks: true,
        nudge: { of: msg.id, kind: 'must', ...(msg.intentReason ? { reason: msg.intentReason } : {}) }
      })
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      (reply) => this.handleAssistant(reply, next),
      (e) => {
        if (this.awaitingReply.get(msg.conversationId) === next) this.awaitingReply.delete(msg.conversationId)
        this.appendCard(msg.id, 'must_failed', `自动提醒 AI 重新派单失败：${(e as Error)?.message ?? e}`, MUST_FAILED_TITLE)
      }
    )
  }

  /**
   * 派单卡上的按钮：
   *   confirm —— 确认卡「交给 Agent」：给同一个 AI 发内部消息让它直接输出任务单（必须派单码，计入轮次）
   *   dismiss —— 确认卡「不用」：收起
   *   direct  —— 未派单卡「直接交给 Agent」：跳过网页 AI，把用户原话派给会话所选执行 Agent（自动时用默认 Agent）
   *   other   —— 未派单卡「换个 AI 再问」：把用户原话发给另一个网页 AI
   * 结果写回块（result / dismissed），按钮据此禁用；同一张卡只处理一次。
   */
  async cardAction(messageId: string, blockId: string, choice: DispatchCardChoice): Promise<DispatchCardActionResult> {
    const msg = this.deps.chat.getMessage(messageId)
    if (!msg || msg.role !== 'assistant') return { ok: false, text: '消息不存在' }
    const block = msg.blocks.find((b) => b.id === blockId)
    if (!block || block.kind !== 'error' || !block.action) return { ok: false, text: '找不到这张派单卡' }
    const allowed: Record<DispatchCardAction, DispatchCardChoice[]> = { ask: ['confirm', 'dismiss'], must_failed: ['direct', 'other'], nudged: [] }
    if (!allowed[block.action].includes(choice)) return { ok: false, text: '这张卡不支持这个操作' }
    if (block.dismissed) return { ok: false, text: '已选择不用' }
    if (block.result?.ok) return { ok: false, text: `已处理过：${block.result.text}` }
    const key = `${messageId}:${blockId}`
    if (this.cardBusy.has(key)) return { ok: false, text: '正在处理' }
    this.cardBusy.add(key)
    try {
      const r = await this.runCardChoice(msg, choice)
      if (choice === 'dismiss') this.extras.updateBlock?.call(this.deps.chat, messageId, blockId, { dismissed: true } as Partial<LzBlock>)
      else {
        const result: DispatchCardResult = { choice, ok: r.ok, text: r.text, at: Date.now() }
        this.extras.updateBlock?.call(this.deps.chat, messageId, blockId, { result } as Partial<LzBlock>)
      }
      return r
    } catch (e) {
      const r = { ok: false, text: (e as Error)?.message ?? String(e) }
      this.extras.updateBlock?.call(this.deps.chat, messageId, blockId, { result: { choice, ok: false, text: r.text, at: Date.now() } } as Partial<LzBlock>)
      return r
    } finally {
      this.cardBusy.delete(key)
    }
  }

  private async runCardChoice(msg: LzMessage, choice: DispatchCardChoice): Promise<DispatchCardActionResult> {
    if (choice === 'dismiss') {
      this.askRound.delete(msg.id)
      return { ok: true, text: '已收起' }
    }
    const target = this.deps.chat.agentTarget?.(msg.conversationId) ?? { kind: 'auto' as const }
    if (choice === 'confirm') {
      const send = this.extras.sendInternal
      if (!send) return { ok: false, text: '当前版本不支持发送内部消息' }
      if (target.kind === 'none') return { ok: false, text: '当前选择「停止派单」，请先在输入框选择执行 Agent' }
      if ((msg.taskCode && this.usedCodes.has(msg.taskCode)) || this.tasks.some((t) => t.messageId === msg.id && !t.direct)) return { ok: false, text: '本轮任务单已经派过了' }
      const max = Math.max(1, this.deps.settings().maxRounds)
      const next = (this.askRound.get(msg.id) ?? this.roundFallback(msg)) + 1
      if (next >= max) return { ok: false, text: `已达到最大协作轮次（${max}），不能再让 AI 派单` }
      this.askRound.delete(msg.id)
      this.awaitingReply.set(msg.conversationId, next)
      const p = send.call(this.deps.chat, {
        conversationId: msg.conversationId,
        ...(msg.accountId ? { accountId: msg.accountId } : {}),
        text: CONFIRM_TEXT,
        tag: 'lizhi-dispatch-confirm',
        allowTasks: true,
        nudge: { of: msg.id, kind: 'confirm', reason: '用户确认' }
      })
      p.then(
        (reply) => this.handleAssistant(reply, next),
        (e) => {
          if (this.awaitingReply.get(msg.conversationId) === next) this.awaitingReply.delete(msg.conversationId)
          this.appendError(msg.id, `发给 AI 失败：${(e as Error)?.message ?? e}`)
        }
      )
      return { ok: true, text: '已发送，等待 AI 输出任务单' }
    }
    // direct / other：都要用户原话
    const req = this.extras.userRequestFor?.call(this.deps.chat, msg.id)
    if (choice === 'other') {
      const ask = this.extras.askOtherAi
      if (!ask) return { ok: false, text: '当前版本不支持换个 AI 再问' }
      const r = await ask.call(this.deps.chat, req?.rootMessageId ?? msg.id)
      return r.ok ? { ok: true, text: `已发给「${r.label ?? '其他网页 AI'}」` } : { ok: false, text: r.error ?? '发送失败' }
    }
    if (!req || !req.text.trim()) return { ok: false, text: '找不到用户原话，不能直接派单' }
    if (this.tasks.some((t) => t.messageId === msg.id && t.direct)) return { ok: false, text: '已经直接派过单了' }
    let direct: AgentTarget
    if (target.kind === 'none') return { ok: false, text: '当前选择「停止派单」，请先在输入框选择执行 Agent' }
    if (target.kind === 'agent' || target.kind === 'multi') direct = target
    else {
      const d = this.deps.agents.defaultAgent()
      if (!d || !d.enabled) return { ok: false, text: '没有可用的默认执行 Agent（请在设置里启用或在输入框选择）' }
      direct = { kind: 'agent', agentId: d.id }
    }
    const tasks = this.dispatchDirect(msg.conversationId, msg.id, req.text, direct)
    if (!tasks.length) return { ok: false, text: '没有派出任务' }
    const failed = tasks.filter((t) => t.status === 'failed')
    if (failed.length === tasks.length) return { ok: false, text: failed[0]?.summary ?? '派单失败' }
    const names = [...new Set(tasks.map((t) => this.deps.agents.list().find((a) => a.id === t.agentId)?.name).filter((x): x is string => !!x))]
    return { ok: true, count: tasks.length, text: `已派单给「${names.join('、') || '执行 Agent'}」` }
  }

  /** 已通过任务码检查的任务单：受一次性任务码、「停止派单」、最大轮次约束后入队 */
  private dispatchParsed(msg: LzMessage, envelopes: TaskEnvelope[], round: number, code: string): { tasks: LzTask[]; error?: string; used?: boolean } {
    if (this.usedCodes.has(code)) return { tasks: [], used: true }
    this.usedCodes.add(code)
    if (this.usedCodes.size > 2000) {
      const first = this.usedCodes.values().next().value
      if (first !== undefined) this.usedCodes.delete(first)
    }
    // 执行端以用户在输入框的选择为准：停止派单 → 不执行；指定 Agent → 全部派给它；自动 → 听任务单 / 默认
    const target = this.deps.chat.agentTarget?.(msg.conversationId) ?? { kind: 'auto' as const }
    if (target.kind === 'none') {
      return { tasks: [], error: `当前选择「停止派单」，本条回复里的 ${envelopes.length} 个任务单未执行（在输入框选择执行 Agent 后重新发送即可）` }
    }
    const max = Math.max(1, this.deps.settings().maxRounds)
    if (round >= max) {
      return { tasks: [], error: `已达到最大协作轮次（${max}），本条回复里的 ${envelopes.length} 个任务单未执行` }
    }
    if (target.kind === 'multi') {
      const agents = multiAgents(this.deps.agents.list(), target)
      if (!agents.length) return { tasks: [], error: '多 Agent 并行：没有已启用的执行 Agent，任务单未执行' }
      return { tasks: this.enqueue(msg.conversationId, msg.id, envelopes, undefined, round, undefined, { multi: { agents, mode: 'split' }, code }) }
    }
    return { tasks: this.enqueue(msg.conversationId, msg.id, envelopes, undefined, round, target.kind === 'agent' ? target.agentId : undefined, { code }) }
  }

  /**
   * 用户点了「确认派单」：任务单把任务码写成了占位符时，用这条消息本轮的任务码重新解析（把占位符视为本轮码），
   * 走正常入队（仍受一次性任务码、「停止派单」、最大轮次约束）。协议示例的回显永远不会被派。
   */
  forceDispatch(messageId: string): ForceDispatchResult {
    const msg = this.deps.chat.getMessage(messageId)
    if (!msg || msg.role !== 'assistant') return { ok: false, error: '消息不存在' }
    if (msg.status !== 'done') return { ok: false, error: '回复还没有结束' }
    const code = msg.taskCode
    if (!code) return { ok: false, error: '本条回复没有任务码，不能派单' }
    if (this.usedCodes.has(code) || this.tasks.some((t) => t.messageId === messageId && !t.direct)) return { ok: false, error: '本轮任务单已经派过了' }
    const source = msg.rawText ?? messageToMarkdown({ blocks: stripEcho(msg.blocks, msg.sentText ?? '') })
    const { envelopes } = parseTaskEnvelopesDetailed(source, { code, placeholderAsCode: true })
    if (!envelopes.length) return { ok: false, error: '没有找到可派的任务单' }
    const round = this.placeholderPending.get(messageId) ?? this.roundFallback(msg)
    const r = this.dispatchParsed(msg, envelopes, round, code)
    if (r.used) return { ok: false, error: '本轮任务单已经派过了' }
    if (r.error) {
      this.appendError(msg.id, r.error)
      return { ok: false, error: r.error }
    }
    this.placeholderPending.delete(messageId)
    return { ok: true, count: r.tasks.length }
  }

  /** 应用重启后没有记录时估计这条回复的轮次：会话里在它之前创建的任务的最大轮次 + 1 */
  private roundFallback(msg: LzMessage): number {
    const prior = this.tasks.filter((t) => t.conversationId === msg.conversationId && t.createdAt <= msg.createdAt)
    return prior.length ? Math.max(...prior.map((t) => t.round)) + 1 : 0
  }

  /* ------------------------------ 直接派单（跳过网页 AI） ------------------------------ */

  /**
   * 用户跳过网页 AI 直接派单。
   * - 指定 Agent：整条消息作为一个任务交给它
   * - 多 Agent：按「@Agent名」分段各派各的；没写 @ 时先由第一个 Agent 只读拆分安排
   *   （按用户的话决定分工还是同做；同做一律只读），再按它的任务单同时分派
   */
  dispatchDirect(conversationId: string, messageId: string, text: string, target: AgentTarget): LzTask[] {
    const goal = text.trim()
    if (target.kind === 'agent') {
      return this.enqueue(conversationId, messageId, [{ title: titleOf(goal), goal }], undefined, 0, target.agentId, { direct: true })
    }
    if (target.kind !== 'multi') return []
    const agents = multiAgents(this.deps.agents.list(), target)
    if (!agents.length) {
      this.appendError(messageId, '多 Agent 并行：没有已启用的执行 Agent')
      return []
    }
    const { common, sections } = parseAgentSections(goal, agents)
    if (sections.length) {
      const envs = sections.map((sec) => {
        const name = agents.find((a) => a.id === sec.agentId)?.name ?? ''
        return { title: `${titleOf(sec.text)} · ${name}`, goal: common ? `${common}\n\n${sec.text}` : sec.text }
      })
      return this.enqueue(conversationId, messageId, envs, undefined, 0, undefined, { direct: true, forced: sections.map((x) => x.agentId), multi: { agents, mode: 'split' } })
    }
    const lead = agents[0]!
    return this.enqueue(conversationId, messageId, [{ title: `拆分任务：${titleOf(goal)}`, goal }], undefined, 0, lead.id, {
      direct: true,
      planner: { agentIds: agents.map((a) => a.id) }
    })
  }

  private plannerPrompt(t: LzTask): string {
    const all = this.deps.agents.list()
    const agents = (t.planner?.agentIds ?? []).map((id) => all.find((a) => a.id === id)).filter((a): a is AgentConfig => !!a)
    return [
      '你是荔枝的任务安排助手。用户要让下面几个执行 Agent 同时处理一件事。你只负责拆分，不要执行任何任务，不要改动任何文件（可以只读查看项目结构来帮助拆分）。',
      '可用执行 Agent：',
      ...agents.map((a) => `- \`${a.name}\`：${a.role || '通用执行'}${a.cwd ? `（默认工作目录 ${a.cwd}）` : ''}`),
      '',
      `【用户任务】${t.goal}`,
      '',
      '输出一个语言标记为 lizhi-task 的代码块，内容是 JSON 数组，每项一个任务：title、goal、steps、agent（必填，上面的名字之一）、cwd、targets（会改动的文件或目录，绝对路径）、depends_on、readonly。',
      '规则：按用户的话决定是分工（不同的事给不同 Agent）还是同做（多个 Agent 同时做同一件事）；分工时按任务类型分给最合适的 Agent；互不依赖的任务不写 depends_on，让它们同时执行；绝不能让两个任务同时改同一个文件或目录（同一目标放进同一个任务，或用 depends_on 串行）；出方案、找根因、审查这类可以多个 Agent 同时做同一件事，写 "readonly": true。',
      '只输出说明一两句 + 这个代码块。'
    ].join('\n')
  }

  private spawnFromPlanner(t: LzTask): void {
    const out = t.log.filter((x) => x.kind === 'message').map((x) => x.text ?? '').join('\n')
    const { envelopes, errors } = parseTaskEnvelopesDetailed(`${out}\n${t.summary ?? ''}`)
    if (!envelopes.length) {
      this.addStep(t, { kind: 'log', text: `没能从拆分结果里得到任务单${errors[0] ? `：${errors[0]}` : ''}` })
      this.changed(t, true)
      return
    }
    const all = this.deps.agents.list()
    const agents = (t.planner?.agentIds ?? []).map((id) => all.find((a) => a.id === id && a.enabled)).filter((a): a is AgentConfig => !!a)
    const created = this.enqueue(t.conversationId, t.messageId, envelopes, undefined, t.round, undefined, { direct: true, multi: { agents, mode: 'split' } })
    this.addStep(t, { kind: 'log', text: `已拆成 ${created.length} 个任务并分派` })
    this.changed(t, true)
  }

  /** 派单相关的信息提示（不是错误）：与未派单提示同样画成白色卡片 */
  private appendNotice(messageId: string, message: string): void {
    try {
      this.deps.chat.appendBlock(messageId, { kind: 'error', id: randomUUID(), message, dispatch: true, info: true })
    } catch {
      /* ignore */
    }
  }

  /** 带操作的派单卡（确认卡 / 未派单卡 / 自动提醒提示） */
  private appendCard(messageId: string, action: DispatchCardAction, message: string, title?: string, info = false): void {
    try {
      this.deps.chat.appendBlock(messageId, { kind: 'error', id: randomUUID(), message, dispatch: true, action, ...(title ? { title } : {}), ...(info ? { info: true } : {}) })
    } catch {
      /* ignore */
    }
  }

  private appendError(messageId: string, message: string): void {
    try {
      this.deps.chat.appendBlock(messageId, { kind: 'error', id: randomUUID(), message, dispatch: true })
    } catch {
      /* ignore */
    }
  }

  /* ------------------------------ 操作 ------------------------------ */

  cancel(taskId: string): void {
    const t = this.get(taskId)
    if (!t || isTerminal(t.status)) return
    const rt = this.runtimes.get(taskId)
    this.endTask(t, 'cancelled', '已手动取消')
    rt?.run.cancel()
  }

  retry(taskId: string): void {
    const t = this.get(taskId)
    if (!t || !isTerminal(t.status)) return
    const revive = (x: LzTask) => {
      x.status = 'queued'
      delete x.startedAt
      delete x.endedAt
      delete x.summary
      x.log = []
      this.addStep(x, { kind: 'log', text: '重新排队执行' })
      this.changed(x, true)
    }
    revive(t)
    // 被它连带跳过的后续任务一并恢复
    const queue = [t.id]
    while (queue.length) {
      const id = queue.shift()!
      for (const d of this.tasks) {
        if (d.status === 'skipped' && d.dependsOn?.includes(id)) {
          revive(d)
          queue.push(d.id)
        }
      }
    }
    this.suppressed.delete(t.messageId)
    this.fedBack.delete(t.messageId)
    this.pump()
  }

  approve(taskId: string, stepId: string, allow: boolean): void {
    const t = this.get(taskId)
    const rt = this.runtimes.get(taskId)
    if (!t) return
    const s = t.log.find((x) => x.id === stepId && x.kind === 'permission')
    if (s && s.status === 'pending') {
      s.status = allow ? 'done' : 'error'
      s.text = `${s.text ? s.text + '\n' : ''}${allow ? '已允许' : '已拒绝'}`
    }
    rt?.run.respond(stepId, allow)
    if (t.status === 'waiting_approval' && !t.log.some((x) => x.kind === 'permission' && x.status === 'pending')) t.status = 'running'
    this.changed(t, true)
  }

  /** 一键全停：取消全部排队 / 执行中的任务，并且不再回灌 */
  stopAll(): void {
    const live = this.tasks.filter((t) => !isTerminal(t.status))
    for (const t of live) this.suppressed.add(t.messageId)
    this.stopping = true
    try {
      for (const t of live) {
        const cur = this.get(t.id)
        if (!cur || isTerminal(cur.status)) continue
        const rt = this.runtimes.get(t.id)
        this.endTask(cur, 'cancelled', '已一键全停')
        rt?.run.cancel()
      }
    } finally {
      this.stopping = false
    }
    this.awaitingReply.clear()
  }

  registerIpc(): void {
    handle('tasks', 'list', (conversationId?: string) => this.list(conversationId))
    handle('tasks', 'cancel', (id: string) => this.cancel(id))
    handle('tasks', 'retry', (id: string) => this.retry(id))
    handle('tasks', 'approve', (taskId: string, stepId: string, allow: boolean) => this.approve(taskId, stepId, !!allow))
    handle('tasks', 'stopAll', () => this.stopAll())
    handle('tasks', 'forceDispatch', (messageId: string) => this.forceDispatch(String(messageId ?? '')))
    handle('tasks', 'cardAction', (messageId: string, blockId: string, choice: DispatchCardChoice) =>
      ['confirm', 'dismiss', 'direct', 'other'].includes(choice)
        ? this.cardAction(String(messageId ?? ''), String(blockId ?? ''), choice)
        : { ok: false, text: '未知操作' }
    )
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const rt of this.runtimes.values()) {
      if (rt.watchdog) clearTimeout(rt.watchdog)
      rt.run.cancel()
    }
    for (const tm of this.emitTimers.values()) clearTimeout(tm)
    this.emitTimers.clear()
  }
}
