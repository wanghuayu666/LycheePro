/**
 * ChatService：会话 / 消息、发送路由、协作前言、停止 / 重新生成、附件，以及与 CaptureHub 的回合对接。
 *
 * 一次发送：选账号 → 确保页面就绪 → 打开该会话在原平台的线程（或新建）→ 页面原生输入框发送
 *          → CaptureHub 把回合映射到 assistant 消息并流式应用增量 → turn_final 后完成。
 * 延迟：页面增量到达后同步 apply + emit（无额外缓冲），渲染进程收到首帧 < 100ms。
 */
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import type { CapUp } from '@shared/capture'
import { type AccountInfo, type AgentTarget, type AppSettings, type LzAsset, type Platform, type LzBlock, type LzConversation, type LzDelta, type LzMessage, type LzGroupSend, type LzRelayInfo, type SendRequest, type StreamEvent } from '@shared/types'
import type { IAccountHost, IAssetStore, IChatService } from '../contracts'
import { emit, handle } from '../ipc'
import { dataDir } from '../store/jsonStore'
import { CaptureHub, type CaptureListener, settleRunningTools } from '../capture/hub'
import { mimeFromExt } from '../capture/assets'
import { isThreadUrl, sameThread, threadChanged } from '../../shared/thread'
import { autoOffReason, autoUsable, availability, pickAccount } from './route'
import { gateOutbound, isAutoSource, sanitizeRelay, type SendSource } from '../../shared/outbound'
import { profileOf, regionOf, platformLabelOf, severityOf, type RiskKind } from '../../shared/riskProfile'
import { riskConfig } from '../risk/riskConfig'
import { NULL_LEDGER, type SendLedger } from '../risk/ledger'
import { RiskConfirmer, riskChannel } from '../risk/confirm'
import { ALL_GROUP, allAccountsOrdered, groupAccounts, sanitizeGroups } from '../../shared/groups'
import { fullLabel } from '../../shared/labels'
import { NO_TASK_LINE, newTaskCode, taskCodeLine } from '../../shared/taskcode'
import { classifyTaskIntentDetailed, type TaskIntentDetail } from '../../shared/intent'
import { skel, stripEcho } from '../../shared/clean'
import { GROK_QUOTA_BUTTON, GROK_QUOTA_TITLE, grokQuotaCard } from '../inject/parsers/grok'
import { ConversationStore } from './store'
import { MessageCoalescer } from './coalesce'
import { SendPacer } from './pacing'

export interface ChatServiceDeps {
  accounts: IAccountHost
  assets: IAssetStore
  settings: () => AppSettings
  /** 协作前言（由 tasks 模块的 buildCollabPreamble 包装后注入） */
  preamble: (agent: AgentTarget) => string
  /** 续聊中用户换了执行端时，附在消息前告知网页 AI 的说明 */
  agentNotice?: (agent: AgentTarget) => string
  /** 已启用执行 Agent 的名字（识别「@Agent / 交给 Agent」用） */
  agentNames?: () => string[]
  /** 可选：外部创建的 CaptureHub（默认内部创建） */
  hub?: CaptureHub
  /** 可选：发送节奏（默认同平台错峰 1.5–4 秒、同账号间隔 2–5 秒；单测传关闭的） */
  pacer?: SendPacer
  /** 可选：发送账本（FIXPLAN #37 P2-11；默认不落盘） */
  ledger?: SendLedger
}

interface Job {
  conversationId: string
  userMessageId: string
  assistantMessageId: string
  text: string
  attachments: LzAsset[]
  route: SendRequest['route']
  agent: AgentTarget
  /** 荔枝内部发送（结果回传等） */
  internal?: boolean
  /** 内部发送：这一轮是否允许网页 AI 继续派单（决定是否发任务码） */
  allowTasks?: boolean
  /** 内部发送：派单提醒（必须派单档，任务码行写「必须派单」）及判定原因、被提醒的消息 */
  nudge?: InternalNudge
  strict: boolean
  options?: SendRequest['options']
  /** 来源（FIXPLAN #37）：user = 用户在输入框明确指定账号；其余都是自动来源，不会落到退出自动使用的账号上 */
  source: SendSource
}

interface Waiter {
  resolve: (m: LzMessage) => void
  promise: Promise<LzMessage>
}

interface Live {
  accountId?: string
  startAt: number
  lastActivity: number
  turnStarted: boolean
  turnEnded: boolean
  helloAfterActivity: boolean
  stopped: boolean
  quota?: { until?: number; text?: string }
  /** 本条消息在某个账号上撞到过限额（换号重试前不清，最终失败时据此画限额提示卡） */
  quotaHit?: { accountId: string; until?: number; text?: string }
  failure?: string
  settle?: () => void
  /** 本轮发出后要记下的「已告知」状态（回合开始 = 确认发出后才写入；发送失败不写，下次重发） */
  announce?: { accountId: string; announced: string; age: number }
  /** 发送前记录的该账号原网页线程（新线程时没有） */
  threadBefore?: string
  /** 本轮是否附了完整协议 */
  sentProto?: boolean
  /** 本轮撞到风控信号：不换号重试 */
  risk?: boolean
  /** 线程核对日志用：open_thread 前地址 / 请求地址 / 打开后地址 */
  urls?: { beforeOpen: string; requested?: string; afterOpen: string }
  /** 线程核对已记过日志 */
  threadLogged?: boolean
}

/** 内部发送的派单提醒：of = 被提醒的 assistant 消息；kind：must = 必须派单未派的自动追发，confirm = 用户确认交给 Agent */
export interface InternalNudge {
  of: string
  kind: 'must' | 'confirm'
  /** 判定原因（显示在提示卡里） */
  reason?: string
}

/** 内部发送的参数（IChatService.sendInternal 的超集） */
export interface SendInternalOpts {
  conversationId: string
  accountId?: string
  text: string
  tag?: string
  relay?: LzRelayInfo
  allowTasks?: boolean
  nudge?: InternalNudge
}

const NO_TURN_TIMEOUT_MS = 75_000
const IDLE_TIMEOUT_MS = 5 * 60_000
const HARD_CAP_MS = 30 * 60_000
const FINAL_GRACE_MS = 12_000
/** 限额没给恢复时间时的冷却时长 */
const QUOTA_DEFAULT_COOLDOWN_MS = 60 * 60_000
/** 风控（验证码 / 环境不安全 / 异常访问 / 请求过于频繁）冷却 */
export const RISK_COOLDOWN_MS = 30 * 60_000
/** 风控冷却的状态文字前缀（用户在原网页处理完、提示消失时据此解除） */
export const RISK_TEXT_PREFIX = '风控冷却'
/** 发送前等该账号上一轮收尾（L2 复核 / 组件等待）的上限 */
const PREV_TURN_WAIT_MS = 60_000
/** 页面在跳转 / 重新加载（探测无响应、地址刚变、刚报过 hello）时，超时后再多等的时间 */
const NAV_GRACE_MS = 15_000
/** 上一轮已结束、页面却一直显示「正在生成」多久后视为卡住（重新打开当前会话一次） */
const STUCK_GENERATING_MS = 25_000
const MAX_ATTACH_BYTES = 50 * 1024 * 1024

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const errMsg = (e: unknown): string => String((e as Error)?.message || e)

export class ChatService implements IChatService {
  readonly hub: CaptureHub
  private readonly pacer: SendPacer
  private store: ConversationStore
  private live = new Map<string, Live>()
  private waiters = new Map<string, Waiter>()
  private doneCbs = new Set<(m: LzMessage) => void>()
  private chains = new Map<string, Promise<void>>()
  private load: Record<string, number> = {}
  private lastUsed: Record<string, number> = {}
  /** 各分组上一次轮询选中的成员 */
  private groupLast: Record<string, string> = {}
  /** 同时回答的回复 → 用户消息 id（只让第一个完成的回复触发任务单） */
  private fanoutOf = new Map<string, string>()
  private fanoutDone = new Set<string>()
  private models: Record<string, string> = {}
  /** 各账号页面最近一次 hello（注入脚本加载 = 页面刚完成跳转 / 重新加载）的时间 */
  private helloAt: Record<string, number> = {}
  /** 各账号最近一条「结束时没有内容」的回复（限额信号晚于收尾到达时补画提示卡） */
  private lastEmpty: Record<string, { id: string; at: number }> = {}
  /** 等满 60 秒仍未收尾、已放弃等待的页面回合（不再为它排队） */
  private gaveUpTurns = new Set<string>()
  private watchdog: ReturnType<typeof setInterval>
  /** 同一消息 100ms 内的多次 chat:message 合并（首次立即发，窗口内只发最后状态） */
  private readonly msgOut = new MessageCoalescer<LzMessage>((m) => emit('chat:message', m))
  private readonly ledger: SendLedger
  /** 永久停用的二次确认（FIXPLAN #38） */
  private readonly riskConfirm = new RiskConfirmer()

  constructor(private deps: ChatServiceDeps) {
    this.store = new ConversationStore(dataDir('conversations'))
    const listener: CaptureListener = {
      getMessage: (id) => this.store.message(id),
      onDeltas: (id, deltas, info) => this.onDeltas(id, deltas, info),
      onTurnStart: (acc, id) => this.onTurnStart(acc, id),
      onTurnEnd: (acc, id, status, url) => this.onTurnEnd(acc, id, status, url),
      onTurnFinal: (acc, id) => this.onTurnFinal(acc, id),
      onSignal: (acc, msg) => this.onSignal(acc, msg)
    }
    this.pacer = deps.pacer ?? new SendPacer()
    this.ledger = deps.ledger ?? NULL_LEDGER
    this.hub = deps.hub ?? new CaptureHub({ accounts: deps.accounts, assets: deps.assets }, listener)
    this.hub.start()
    this.watchdog = setInterval(() => this.checkLive(), 5000)
  }

  dispose(): void {
    clearInterval(this.watchdog)
    this.msgOut.dispose()
    this.hub.dispose()
  }

  /** 整条消息同步到渲染进程（合并 100ms 内的重复推送） */
  private emitMessage(m: LzMessage): void {
    this.msgOut.push(m)
  }

  /* ================================================================ IPC */

  registerIpc(): void {
    handle('chat', 'conversations', () => this.conversations())
    handle('chat', 'create', (title?: string) => this.create(title))
    handle('chat', 'rename', (id: string, title: string) => this.rename(id, title))
    handle('chat', 'remove', (id: string) => this.remove(id))
    handle('chat', 'messages', (cid: string) => this.messages(cid))
    handle('chat', 'send', (req: SendRequest) => this.send(req))
    handle('chat', 'stop', (id: string) => this.stop(id))
    handle('chat', 'regenerate', (id: string) => this.regenerate(id))
    handle('chat', 'pickFiles', () => this.pickFiles())
  }

  conversations(): LzConversation[] {
    return this.store.list()
  }

  create(title?: string, id?: string): LzConversation {
    const now = Date.now()
    const conv: LzConversation = { id: id ?? crypto.randomUUID(), title: title?.trim() || '新对话', createdAt: now, updatedAt: now, nativeThreads: {} }
    this.store.create(conv)
    this.emitConversations()
    return conv
  }

  rename(id: string, title: string): void {
    const c = this.store.get(id)
    if (!c) return
    c.title = title.trim() || c.title
    c.updatedAt = Date.now()
    this.store.save(id)
    this.emitConversations()
  }

  remove(id: string): void {
    for (const m of this.store.messages(id)) if (this.live.has(m.id)) void this.stop(m.id)
    this.store.remove(id)
    this.emitConversations()
  }

  messages(conversationId: string): LzMessage[] {
    return this.store.messages(conversationId)
  }

  getMessage(id: string): LzMessage | undefined {
    return this.store.message(id)
  }

  onAssistantDone(cb: (msg: LzMessage) => void): () => void {
    this.doneCbs.add(cb)
    return () => this.doneCbs.delete(cb)
  }

  appendBlock(messageId: string, block: LzBlock): void {
    const m = this.store.message(messageId)
    if (!m) return
    const i = m.blocks.findIndex((b) => b.id === block.id)
    if (i >= 0) m.blocks[i] = block
    else m.blocks.push(block)
    m.updatedAt = Date.now()
    emit('chat:stream', { messageId, deltas: [{ op: 'upsert', block }] })
    this.store.save(m.conversationId)
  }

  /* ================================================================ 发送 */

  async send(req: SendRequest): Promise<{ userMessageId: string; assistantMessageId: string }> {
    return this.submit(req, false)
  }

  /** 当前会话的执行端选择（派单以它为准）；旧会话没有记录时按「自动」处理 */
  agentTarget(conversationId: string): AgentTarget {
    return this.store.get(conversationId)?.agent ?? { kind: 'auto' }
  }

  private directHandler?: (conversationId: string, messageId: string, text: string, target: AgentTarget) => unknown

  /** 跳过网页 AI 直接派单的处理（由任务中心注入） */
  setDirectDispatch(fn: (conversationId: string, messageId: string, text: string, target: AgentTarget) => unknown): void {
    this.directHandler = fn
  }

  /** 跳过网页 AI：只记录用户消息和一条派单记录，交给任务中心 */
  private submitDirect(conv: LzConversation, text: string, attachments: LzAsset[], agent: AgentTarget): { userMessageId: string; assistantMessageId: string } {
    if (!text.trim()) throw new Error('直接派单需要文字说明')
    const now = Date.now()
    const user: LzMessage = {
      id: crypto.randomUUID(),
      conversationId: conv.id,
      role: 'user',
      status: 'done',
      blocks: [{ kind: 'markdown', id: crypto.randomUUID(), text }],
      ...(attachments.length ? { attachments } : {}),
      createdAt: now,
      updatedAt: now
    }
    const note =
      agent.kind === 'multi' ? '跳过网页 AI：派给多个 Agent 并行执行。' : '跳过网页 AI：直接派单给执行 Agent。'
    const rec: LzMessage = {
      id: crypto.randomUUID(),
      conversationId: conv.id,
      role: 'assistant',
      status: 'done',
      direct: true,
      blocks: [{ kind: 'markdown', id: crypto.randomUUID(), text: note }],
      createdAt: now + 1,
      updatedAt: now + 1
    }
    this.store.addMessage(user)
    this.store.addMessage(rec)
    if (conv.title === '新对话') conv.title = text.trim().replace(/\s+/g, ' ').slice(0, 30)
    conv.agent = agent
    this.store.save(conv.id)
    this.emitMessage(user)
    this.emitMessage(rec)
    this.emitConversations()
    try {
      this.directHandler?.(conv.id, rec.id, text, agent)
    } catch (e) {
      this.appendBlock(rec.id, { kind: 'error', id: crypto.randomUUID(), message: `直接派单失败：${(e as Error).message}` })
    }
    return { userMessageId: user.id, assistantMessageId: rec.id }
  }

  /** internal=true：荔枝自己发的消息（结果回传等），不改变用户的执行端选择 */
  private async submit(
    req: SendRequest,
    internal: boolean,
    relay?: LzRelayInfo,
    allowTasks?: boolean,
    extra: { nudge?: InternalNudge; noDirect?: boolean; source?: SendSource; tag?: string } = {}
  ): Promise<{ userMessageId: string; assistantMessageId: string }> {
    const text = String(req.text ?? '')
    if (!text.trim() && !req.attachments?.length) throw new Error('消息不能为空')
    const conv = this.store.get(req.conversationId) ?? this.create(undefined, req.conversationId)
    const attachments: LzAsset[] = []
    for (const f of req.attachments ?? []) {
      const p = this.deps.assets.pathOf(f.path) ?? f.path
      const buf = readFileSync(p)
      if (buf.length > MAX_ATTACH_BYTES) throw new Error(`附件过大：${f.name}`)
      const st = await this.deps.assets.putBuffer(buf, f.mime || mimeFromExt(f.name), f.name)
      attachments.push({ url: st.url, mime: st.mime, bytes: st.bytes, name: f.name, state: 'ready' })
    }
    // 跳过网页 AI 直接派单（选了具体 Agent 或多 Agent 并行时）
    if (!internal && !extra.noDirect && this.deps.settings().directDispatch && this.directHandler && (req.agent?.kind === 'agent' || req.agent?.kind === 'multi')) {
      return this.submitDirect(conv, text, attachments, req.agent)
    }
    // 发给平台组 / 全部账号：同时 = 每个可用账号各一份；轮询 = 交给路由按会话挑
    let groupSend: LzGroupSend | undefined
    let fanout: AccountInfo[] | undefined
    if (req.route?.kind === 'group' || req.route?.kind === 'all') {
      const all = this.deps.accounts.list()
      const groups = sanitizeGroups(this.deps.settings().accountGroups ?? [])
      let members: AccountInfo[]
      let gid: string
      let name: string
      let mode: 'round' | 'all'
      if (req.route.kind === 'all') {
        members = allAccountsOrdered(groups, all)
        gid = ALL_GROUP
        name = '全部账号'
        mode = 'all'
      } else {
        const g = groups.find((x) => x.id === (req.route as { groupId: string }).groupId)
        if (!g) throw new Error('指定的分组不存在')
        members = groupAccounts(g, all)
        gid = g.id
        name = g.name
        mode = g.mode
      }
      const skipped: string[] = []
      const ok: AccountInfo[] = []
      for (const a of members) {
        const av = availability(a)
        if (av.ok && autoUsable(a)) ok.push(a)
        else skipped.push(`${fullLabel(a, all)}（${av.ok ? autoOffReason(a) : (av.reason ?? '不可用')}）`)
      }
      if (!ok.length) throw new Error(`${gid === ALL_GROUP ? '' : `${name} 组里`}没有可用的网页 AI${skipped.length ? `：${skipped.join('、')}` : ''}`)
      groupSend = { groupId: gid, name, mode, ...(skipped.length ? { skipped } : {}) }
      if (mode === 'all') fanout = ok
    }
    const now = Date.now()
    const user: LzMessage = {
      id: crypto.randomUUID(),
      conversationId: conv.id,
      role: 'user',
      status: 'done',
      blocks: text.trim() ? [{ kind: 'markdown', id: crypto.randomUUID(), text }] : [],
      ...(attachments.length ? { attachments } : {}),
      ...(internal && relay ? { relay } : {}),
      ...(internal && extra.nudge ? { lizhiNote: extra.nudge.kind === 'confirm' ? ('confirm' as const) : ('nudge' as const) } : {}),
      ...(groupSend ? { group: groupSend } : {}),
      createdAt: now,
      updatedAt: now
    }
    const targets: (AccountInfo | undefined)[] = fanout ?? [undefined]
    // 来源：内部发送 = 回传 / 追发；开发端口 = dev；用户：明确指定账号 = user，广播 = broadcast，带执行端的自动路由 = agent，其余自动路由 = route
    const source: SendSource =
      extra.source ??
      (internal
        ? extra.nudge
          ? 'followup'
          : 'relay'
        : fanout
          ? 'broadcast'
          : req.route?.kind === 'account'
            ? 'user'
            : req.agent && req.agent.kind !== 'none'
              ? 'agent'
              : 'route')
    const assts: LzMessage[] = targets.map((t, i) => ({
      id: crypto.randomUUID(),
      conversationId: conv.id,
      role: 'assistant',
      status: 'pending',
      blocks: [],
      createdAt: now + 1 + i,
      updatedAt: now + 1 + i,
      ...(internal && extra.nudge ? { nudgeOf: extra.nudge.of, nudgeKind: extra.nudge.kind } : {}),
      dispatchNote: t ? `已调度至 [${fullLabel(t, this.deps.accounts.list())}] 排队中…` : '正在选择账号…'
    }))
    const asst = assts[0]!
    // 同时回答且选了执行 Agent：只用第一个完成的回复生成任务单
    if (assts.length > 1 && req.agent && req.agent.kind !== 'none') for (const a of assts) this.fanoutOf.set(a.id, user.id)
    this.store.addMessage(user)
    for (const a of assts) this.store.addMessage(a)
    if (conv.title === '新对话' && text.trim()) conv.title = text.trim().replace(/\s+/g, ' ').slice(0, 30)
    if (!internal && req.agent) conv.agent = req.agent
    this.store.save(conv.id)
    this.emitMessage(user)
    for (const a of assts) this.emitMessage(a)
    this.emitConversations()
    targets.forEach((t, i) => {
      const job: Job = {
        conversationId: conv.id,
        userMessageId: user.id,
        assistantMessageId: assts[i]!.id,
        text,
        attachments,
        // 同时回答：每份严格发给对应成员，不切换
        route: t ? { kind: 'account', accountId: t.id } : (req.route ?? { kind: 'auto' }),
        agent: req.agent ?? { kind: 'none' },
        internal,
        ...(internal && allowTasks ? { allowTasks: true } : {}),
        ...(internal && extra.nudge ? { nudge: extra.nudge } : {}),
        strict: t ? true : !!req.strict,
        ...(req.options ? { options: req.options } : {}),
        source
      }
      this.waiterFor(assts[i]!.id)
      void this.run(job)
    })
    return { userMessageId: user.id, assistantMessageId: asst.id }
  }

  /** 发送并等待完成（开发端口 / 内部回灌用） */
  async sendAndWait(req: SendRequest, internal = false, relay?: LzRelayInfo, allowTasks?: boolean, nudge?: InternalNudge, source?: SendSource): Promise<LzMessage> {
    const { assistantMessageId } = await this.submit(req, internal, relay, allowTasks, { ...(nudge ? { nudge } : {}), ...(source ? { source } : {}) })
    return this.waiterFor(assistantMessageId).promise
  }

  /** nudge：派单提醒（必须派单档发任务码、记下被提醒的消息；发出的内部消息不在对话框显示） */
  async sendInternal(opts: SendInternalOpts): Promise<LzMessage> {
    // 自动回传 / 追发一律只发去敏后的摘要（≤1500 字；FIXPLAN #37 P0-2，所有平台）
    const text = opts.nudge ? opts.text : opts.tag === 'lizhi-task-result' ? opts.text : sanitizeRelay(opts.text)
    return this.sendAndWait(
      {
      conversationId: opts.conversationId,
      text,
        route: opts.accountId ? { kind: 'account', accountId: opts.accountId } : this.stickyRoute(opts.conversationId),
        agent: { kind: 'none' }
      },
      true,
      opts.relay,
      opts.allowTasks,
      opts.nudge
    )
  }

  /* ================================================================ 派单卡用 */

  /** 改写消息里的一个块（派单卡写回按钮结果），并同步到界面 */
  updateBlock(messageId: string, blockId: string, patch: Partial<LzBlock>): LzBlock | undefined {
    const m = this.store.message(messageId)
    if (!m) return undefined
    const i = m.blocks.findIndex((b) => b.id === blockId)
    if (i < 0) return undefined
    const next = { ...m.blocks[i]!, ...patch, id: blockId, kind: m.blocks[i]!.kind } as LzBlock
    m.blocks[i] = next
    m.updatedAt = Date.now()
    this.store.save(m.conversationId)
    this.emitMessage(m)
    return next
  }

  /**
   * 一条 assistant 回复对应的用户原话：顺着派单提醒（nudgeOf）找到最初那条回复，再取它前面那条用户输入的消息
   * （跳过结果回传、派单提醒这类荔枝内部消息）。
   */
  userRequestFor(messageId: string): { userMessageId: string; text: string; attachments: LzAsset[]; rootMessageId: string } | undefined {
    let m = this.store.message(messageId)
    for (let guard = 0; m?.nudgeOf && guard < 10; guard++) m = this.store.message(m.nudgeOf) ?? m
    if (!m) return undefined
    const msgs = this.store.messages(m.conversationId)
    const idx = msgs.findIndex((x) => x.id === m!.id)
    for (let i = idx - 1; i >= 0; i--) {
      const u = msgs[i]!
      if (u.role !== 'user') continue
      if (u.relay || u.lizhiNote) return undefined
      const text = u.blocks.map((b) => (b.kind === 'markdown' ? b.text : '')).filter(Boolean).join('\n\n')
      return { userMessageId: u.id, text, attachments: u.attachments ?? [], rootMessageId: m.id }
    }
    return undefined
  }

  /**
   * 「换个 AI 再问」：把这条回复对应的用户原话（含附件）发给另一个可用的网页 AI（优先不同平台），
   * 执行端沿用会话当前的选择；不走「跳过网页 AI 直接派单」。
   */
  async askOtherAi(messageId: string): Promise<{ ok: boolean; label?: string; error?: string }> {
    const m = this.store.message(messageId)
    if (!m) return { ok: false, error: '消息不存在' }
    const req = this.userRequestFor(messageId)
    if (!req || (!req.text.trim() && !req.attachments.length)) return { ok: false, error: '找不到用户原话' }
    const all = this.deps.accounts.list()
    const usable = all.filter((a) => a.enabled && a.id !== m.accountId && availability(a).ok)
    const pick = usable.find((a) => a.platform !== m.platform) ?? usable[0]
    if (!pick) return { ok: false, error: '没有其他可用的网页 AI' }
    const conv = this.store.get(m.conversationId)
    await this.submit(
      {
        conversationId: m.conversationId,
        text: req.text,
        attachments: req.attachments.map((a) => ({ path: a.url, name: a.name || 'file', mime: a.mime })),
        route: { kind: 'account', accountId: pick.id },
        strict: true,
        agent: conv?.agent ?? { kind: 'auto' }
      },
      false,
      undefined,
      undefined,
      { noDirect: true }
    )
    return { ok: true, label: fullLabel(pick, all) }
  }

  /** 本会话回复过的账号（新的在前） */
  private recentAccounts(conversationId: string): string[] {
    const out: string[] = []
    const msgs = this.store.messages(conversationId)
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!
      if (m.role === 'assistant' && m.accountId && !out.includes(m.accountId)) out.push(m.accountId)
    }
    return out
  }

  /** 内部回灌默认发回上一次回复该会话的账号 */
  private stickyRoute(conversationId: string): SendRequest['route'] {
    const msgs = this.store.messages(conversationId)
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i]!
      if (m.role === 'assistant' && m.accountId && m.status === 'done') return { kind: 'account', accountId: m.accountId }
    }
    return { kind: 'auto' }
  }

  async stop(messageId: string): Promise<void> {
    const m = this.store.message(messageId)
    const lv = this.live.get(messageId)
    if (!m || !lv) return
    lv.stopped = true
    if (lv.accountId) {
      this.hub.cancelExpect(lv.accountId, messageId)
      if (lv.turnStarted) {
        await this.hub.request(lv.accountId, { type: 'stop' }, 5000)
        const tid = this.hub.turnForMessage(messageId)
        setTimeout(() => {
          if (this.live.has(messageId) && tid && lv.accountId) void this.hub.request(lv.accountId, { type: 'finalize', turnId: tid }, 5000)
        }, 4000)
        setTimeout(() => this.live.get(messageId)?.settle?.(), 10_000)
        return
      }
    }
    lv.settle?.()
  }

  async regenerate(messageId: string): Promise<void> {
    const m = this.store.message(messageId)
    if (!m || m.role !== 'assistant') throw new Error('只能重新生成助手消息')
    if (this.live.has(messageId)) await this.stop(messageId)
    const msgs = this.store.messages(m.conversationId)
    const idx = msgs.findIndex((x) => x.id === messageId)
    let user: LzMessage | undefined
    for (let i = idx - 1; i >= 0; i--) if (msgs[i]!.role === 'user') {
      user = msgs[i]
      break
    }
    if (!user) throw new Error('找不到对应的用户消息')
    const text = user.blocks.map((b) => (b.kind === 'markdown' ? b.text : '')).join('\n')
    m.blocks = []
    m.status = 'pending'
    delete m.error
    delete m.firstTokenMs
    delete m.durationMs
    delete m.firstTokenAt
    delete m.sentAt
    delete m.sentText
    delete m.rawText
    delete m.taskCode
    delete m.taskIntent
    delete m.intentReason
    m.dispatchNote = '正在重新生成…'
    m.updatedAt = Date.now()
    this.emitMessage(m)
    this.waiterFor(m.id)
    void this.run({
      conversationId: m.conversationId,
      userMessageId: user.id,
      assistantMessageId: m.id,
      text,
      attachments: user.attachments ?? [],
      route: m.accountId ? { kind: 'account', accountId: m.accountId } : { kind: 'auto' },
      agent: { kind: 'none' },
      strict: false,
      source: m.accountId ? 'user' : 'route'
    })
  }

  async pickFiles(): Promise<{ path: string; name: string; mime: string }[]> {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const r = win ? await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] }) : await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] })
    if (r.canceled) return []
    const out: { path: string; name: string; mime: string }[] = []
    for (const p of r.filePaths) {
      const name = basename(p)
      const buf = readFileSync(p)
      if (buf.length > MAX_ATTACH_BYTES) throw new Error(`附件过大：${name}（上限 50MB）`)
      const st = await this.deps.assets.putBuffer(buf, mimeFromExt(name), name)
      out.push({ path: this.deps.assets.pathOf(st.url) ?? p, name, mime: st.mime })
    }
    return out
  }

  /* ================================================================ 执行 */

  private waiterFor(id: string): Waiter {
    let w = this.waiters.get(id)
    if (!w) {
      let resolve!: (m: LzMessage) => void
      const promise = new Promise<LzMessage>((r) => (resolve = r))
      w = { resolve, promise }
      this.waiters.set(id, w)
    }
    return w
  }

  /** 每个账号串行执行 */
  private lock(accountId: string, fn: () => Promise<void>): Promise<void> {
    const prev = this.chains.get(accountId) ?? Promise.resolve()
    this.load[accountId] = (this.load[accountId] ?? 0) + 1
    const next = prev
      .catch(() => undefined)
      .then(fn)
      .finally(() => {
        this.load[accountId] = Math.max(0, (this.load[accountId] ?? 1) - 1)
        if (this.chains.get(accountId) === next) this.chains.delete(accountId)
      })
    this.chains.set(accountId, next)
    return next
  }

  private async run(job: Job): Promise<void> {
    const m = this.store.message(job.assistantMessageId)
    if (!m) return
    const lv: Live = { startAt: Date.now(), lastActivity: Date.now(), turnStarted: false, turnEnded: false, helloAfterActivity: false, stopped: false }
    this.live.set(m.id, lv)
    const tried = new Set<string>()
    let lastErr = ''
    for (let attempt = 0; attempt < 3 && !lv.stopped; attempt++) {
      let acc: AccountInfo
      let switched: string | undefined
      try {
        const conv = this.store.get(job.conversationId)
        const r = pickAccount({
          accounts: this.deps.accounts.list(),
          req: { text: job.text, ...(job.options ? { options: job.options } : {}), route: job.route, strict: job.strict },
          threads: conv?.nativeThreads ?? {},
          load: this.load,
          lastUsed: this.lastUsed,
          exclude: tried,
          groups: this.deps.settings().accountGroups ?? [],
          groupLast: this.groupLast,
          recent: this.recentAccounts(job.conversationId),
          autoSource: isAutoSource(job.source)
        })
        acc = r.account
        switched = r.switched
        if (r.rotateKey) this.groupLast[r.rotateKey] = acc.id
      } catch (e) {
        lastErr = attempt > 0 && lastErr ? `${lastErr}；${errMsg(e)}` : errMsg(e)
        break
      }
      tried.add(acc.id)
      const who = fullLabel(acc, this.deps.accounts.list())
      const switchedFrom = switched ? this.deps.accounts.get(switched) : undefined
      m.accountId = acc.id
      m.platform = acc.platform
      if (this.models[acc.id]) m.model = this.models[acc.id]
      m.dispatchNote = `${switchedFrom ? `原指定账号不可用，` : attempt > 0 ? `上一个账号不可用，` : ''}已调度至 [${who}] ${(this.load[acc.id] ?? 0) > 0 ? '排队中…' : '处理中…'}`
      m.updatedAt = Date.now()
      this.emitMessage(m)
      lv.accountId = acc.id
      const outcome = await new Promise<'ok' | 'retry' | 'fail'>((resolve) => {
        void this.lock(acc.id, async () => {
          if (lv.stopped) return resolve('fail')
          m.dispatchNote = `已调度至 [${who}] 处理中…`
          this.emitMessage(m)
          try {
            resolve(await this.runOn(acc, job, m, lv))
          } catch (e) {
            lastErr = errMsg(e)
            lv.failure = lastErr
            resolve(lv.turnStarted || job.strict ? 'fail' : 'retry')
          }
        })
      })
      if (outcome === 'ok') return this.finish(m, lv)
      if (outcome === 'fail') break
      // 撞到风控：不换号重试（FIXPLAN #37：禁止自动追发与重试）
      if (lv.risk) {
        lastErr = lv.failure || lastErr
        break
      }
      lastErr = lv.failure || lastErr
      // 换账号重试前清理
      this.hub.cancelExpect(acc.id, m.id)
      lv.failure = undefined
      lv.quota = undefined
      if (job.route.kind === 'account' && job.strict) break
    }
    if (lv.stopped) {
      m.status = 'stopped'
      return this.finish(m, lv)
    }
    m.status = 'error'
    m.error = lastErr || lv.failure || '发送失败'
    if (lv.quotaHit && !hasContent(m)) {
      // 限额：与原网页一致的提示卡（替换解析器给的笼统错误，去掉回显的用户原话）
      const card = quotaCard(m.platform, lv.quotaHit.text, lv.quotaHit.until, lv.quotaHit.accountId, m.nativeUrl)
      m.blocks = withQuotaCard(m.blocks, card)
      m.error = card.message
    }
    if (!m.blocks.length) m.blocks.push({ kind: 'error', id: crypto.randomUUID(), message: m.error })
    this.finish(m, lv)
  }

  /** 在一个账号上完成一次发送；返回 ok（已完成）/ retry（账号问题，可换号）/ fail */
  private async runOn(acc: AccountInfo, job: Job, m: LzMessage, lv: Live): Promise<'ok' | 'retry' | 'fail'> {
    const accounts = this.deps.accounts
    // 发送闸门（早查）：国内平台敏感话题（强制）—— 用户原话 + 附件名 / 文本；命中不唤醒、不发，也不换号
    const early = this.gate(acc, job, job.text)
    if (!early.ok) {
      lv.failure = early.notice
      this.ledger.record({ ev: 'blocked', at: Date.now(), accountId: acc.id, platform: acc.platform, source: job.source, len: Array.from(job.text).length, reason: early.reason, messageId: m.id })
      console.warn(`[外发拦截] ${acc.platform} ${acc.label} ${job.source}：${early.reason === 'sensitive' ? '敏感话题' : '超长'}`)
      return 'fail'
    }
    accounts.setStatus(acc.id, 'busy', '处理中')
    this.lastUsed[acc.id] = Date.now()
    try {
      // 冷账号（没有网页）：先唤醒，消息上显示「正在唤醒账号…」；30 秒没打开就报错（可换号重试）
      const cold = accounts.get(acc.id)?.tier === 'cold'
      if (cold) {
        m.dispatchNote = `已调度至 [${fullLabel(acc, accounts.list())}] 正在唤醒账号…（首条消息需先打开网页，约 3–8 秒）`
        m.updatedAt = Date.now()
        this.emitMessage(m)
      }
      // 冷唤醒直接打开本会话在该账号上的原线程（省一次整页加载；FIXPLAN #37 P1-8）
      const wakeThread = cold ? this.store.get(job.conversationId)?.nativeThreads[acc.id] : undefined
      const wc = await accounts.ensure(acc.id, wakeThread ? { url: wakeThread } : {})
      if (!wc) throw new Error('账号页面无法创建（可能超出常驻上限）')
      if (cold) {
        const cur = accounts.get(acc.id)
        if (cur?.status === 'loading' || cur?.waking) throw new Error(`唤醒账号超时（30 秒网页仍未打开）：${cur.statusText || '页面加载中'}`)
        if (cur?.status === 'error') throw new Error(`唤醒账号失败：${cur.statusText || '页面异常'}`)
        m.dispatchNote = `已调度至 [${fullLabel(acc, accounts.list())}] 处理中…`
        m.updatedAt = Date.now()
        this.emitMessage(m)
      }
      // 上一轮在该账号上可能还在收尾（L2 复核 / 组件等待）：排队等它结束，再看页面
      await this.waitPrevTurn(acc.id, m.id)
      let probe = await this.waitPage(acc.id, 45_000)
      const conv = this.store.get(job.conversationId)
      const thread = conv?.nativeThreads[acc.id]
      const beforeOpen = probe.url
      let threadLost = false
      lv.announce = undefined
      lv.sentProto = false
      lv.threadLogged = false
      if (thread) {
        if (!sameThread(thread, probe.url)) {
          const r = await this.hub.request(acc.id, { type: 'open_thread', url: thread }, 10_000)
          if (!r.ok) throw new Error(`打开原会话失败：${r.error || ''}`)
          try {
            probe = await this.waitPage(acc.id, 30_000, (p) => sameThread(thread, p.url), '页面没有打开原会话')
          } catch (e) {
            if (!/网页未就绪/.test(errMsg(e))) throw e
            probe = await this.waitPage(acc.id, 15_000)
          }
          // 页面可能在打开旧线程后又跳到别处（Gemini 重启后出现过每轮新开对话）：稍等再核对一次
          if (sameThread(thread, probe.url)) {
            await sleep(700)
            probe = await this.waitPage(acc.id, 15_000)
          }
          if (!sameThread(thread, probe.url)) {
            // 没落在目标线程上：本轮按新线程处理（附完整协议）；页面停在别的线程上时先新建对话，免得发进不相干的对话
            threadLost = true
            console.warn('[chat] 打开原会话后页面不在目标线程上，本轮按新线程处理', {
              account: acc.id,
              platform: acc.platform,
              beforeOpen: logUrl(beforeOpen),
              requested: logUrl(thread),
              afterOpen: logUrl(probe.url)
            })
            if (isThreadUrl(acc.platform, probe.url)) probe = await this.newChat(acc)
          }
        }
      } else if (isThreadUrl(acc.platform, probe.url)) {
        probe = await this.newChat(acc)
      }
      if (lv.stopped) return 'fail'
      const freshThread = !thread || threadLost
      lv.threadBefore = freshThread ? undefined : thread
      lv.urls = { beforeOpen, ...(thread ? { requested: thread } : {}), afterOpen: probe.url }
      let text = job.text
      // 一次性任务码：只有允许派单的发送才发；任务单必须带这个码才会派发（协议示例永远只写占位符）
      // 派单意图由荔枝本地判定：用户明确要 Agent / 涉及本机文件、项目、命令、其他机器… → 必须派；明确要 AI 直接答 → 不发码；其余 AI 按标准判断，拿不准就问
      // 内部发送：派单提醒按「必须派单」发码（判定原因沿用被提醒那条的），其余按「由你判断」
      const det: TaskIntentDetail = job.internal
        ? job.nudge && job.allowTasks
          ? { intent: 'must', ...(job.nudge.reason ? { reason: job.nudge.reason } : {}) }
          : { intent: 'judge' }
        : classifyTaskIntentDetailed(job.text, this.deps.agentNames?.() ?? [], this.recentTexts(job.conversationId, job.userMessageId))
      const intent = det.intent
      if ((job.internal ? !!job.nudge : job.agent.kind !== 'none') && det.reason) m.intentReason = det.reason
      else delete m.intentReason
      const canTask = job.internal ? !!job.allowTasks : job.agent.kind !== 'none' && intent !== 'never'
      let code = canTask ? newTaskCode() : undefined
      if (code) text = `${taskCodeLine(code, intent === 'must' ? 'must' : 'judge')}\n\n${text}`
      else if (!job.internal && job.agent.kind !== 'none' && intent === 'never') text = `${NO_TASK_LINE}\n\n${text}`
      if (!job.internal && conv) {
        // 按账号判断：新线程附协作前言；该账号还不知道协议 / 之前停止派单 → 补发完整前言；只是换了执行端 → 变更说明；
        // 每 10 轮重发一次完整协议。状态在回合开始（确认发出）后才写入
        const plan = planAnnounce({
          key: agentKey(job.agent),
          agentKind: job.agent.kind,
          freshThread,
          announced: announcedFor(conv, acc.id),
          age: conv.protoAgeBy?.[acc.id] ?? 0
        })
        if (plan.prefix === 'preamble' && intent !== 'must') {
          // 只在确需派单时附协作前言（FIXPLAN #37 P0-2）：本轮由 AI 自己判断时不附前言、也不发任务码，账号仍记为「不知道协议」
          if (code) {
            text = job.text
            code = undefined
          }
          lv.announce = undefined
        } else if (plan.prefix === 'preamble') {
          const pre = this.deps.preamble(job.agent)
          if (pre.trim()) {
            text = `${pre.trim()}\n\n${text}`
            lv.sentProto = true
          }
        } else if (plan.prefix === 'notice') {
          const note = this.deps.agentNotice?.(job.agent) ?? ''
          if (note.trim()) text = `${note.trim()}\n\n${text}`
        }
        if (!(plan.prefix === 'preamble' && intent !== 'must')) lv.announce = { accountId: acc.id, ...plan.next }
      }
      const files: { name: string; mime: string; dataUrl: string }[] = []
      for (const a of job.attachments) {
        const p = this.deps.assets.pathOf(a.url)
        if (!p) continue
        files.push({ name: a.name || basename(p), mime: a.mime, dataUrl: `data:${a.mime};base64,${readFileSync(p).toString('base64')}` })
      }
      if (code) {
        m.taskCode = code
        m.taskIntent = intent === 'must' ? 'must' : 'judge'
      } else {
        delete m.taskCode
        delete m.taskIntent
      }
      // 发送闸门（终查）：整段文字（含前言 / 任务码行）再查一次敏感话题与单条长度
      const fin = this.gate(acc, job, text)
      if (!fin.ok) {
        lv.failure = fin.notice
        this.ledger.record({ ev: 'blocked', at: Date.now(), accountId: acc.id, platform: acc.platform, source: job.source, len: Array.from(text).length, reason: fin.reason, messageId: m.id })
        console.warn(`[外发拦截] ${acc.platform} ${acc.label} ${job.source}：${fin.reason === 'sensitive' ? '敏感话题' : '超长'}`)
        return 'fail'
      }
      const truncated = !!fin.truncated
      text = fin.text
      // 节奏：同平台错峰 / 同账号最小间隔 / 多账号串行错开
      const slot = this.pacer.reserve(acc.platform, acc.id)
      if (slot.wait > 0) {
        console.info(`[节奏] ${acc.platform} ${acc.label} 等 ${(slot.wait / 1000).toFixed(1)} 秒再发`)
        await sleep(slot.wait)
        if (lv.stopped) return 'fail'
        if (this.accountBlocked(acc.id)) {
          lv.failure = availability(accounts.get(acc.id) ?? acc).reason || '账号暂不可用'
          return 'retry'
        }
      }
      m.sentText = text
      m.sentAt = Date.now()
      this.ledger.record({ ev: 'send', at: m.sentAt, accountId: acc.id, platform: acc.platform, source: job.source, len: Array.from(text).length, ...(files.length ? { attachments: files.length } : {}), messageId: m.id, ...(truncated ? { truncated: true } : {}) })
      delete m.rawText
      this.store.save(m.conversationId)
      this.hub.expect(acc.id, m.id)
      lv.startAt = Date.now()
      lv.lastActivity = Date.now()
      const done = new Promise<void>((resolve) => (lv.settle = resolve))
      const r = await this.hub.request(acc.id, { type: 'send', text, ...(files.length ? { files } : {}), ...(job.options ? { options: job.options } : {}) }, files.length ? 180_000 : 60_000)
      if (!r.ok) {
        this.hub.cancelExpect(acc.id, m.id)
        if (lv.turnStarted) {
          // 页面报失败但回合已开始（例如确认超时）：继续等
        } else {
          lv.failure = r.error || '发送失败'
          return this.accountBlocked(acc.id) ? 'retry' : lv.quota ? 'retry' : 'fail'
        }
      }
      lv.lastActivity = Date.now()
      await done
      // 网页回显的用户原话（L1 没有正文时 L2 / DOM 兜底取到了用户气泡）不算回复
      this.dropEcho(m)
      if (lv.quota && !hasContent(m)) {
        lv.failure = `额度已用完${lv.quota.text ? `：${lv.quota.text}` : ''}`
        return 'retry'
      }
      if (!lv.turnStarted && !lv.stopped) {
        lv.failure = lv.failure || '没有检测到网页 AI 的回复'
        return this.accountBlocked(acc.id) ? 'retry' : 'fail'
      }
      return 'ok'
    } finally {
      const cur = accounts.get(acc.id)
      if (cur && cur.status === 'busy' && (this.load[acc.id] ?? 1) <= 1) accounts.setStatus(acc.id, 'ready')
      lv.settle = undefined
    }
  }

  /**
   * 外发闸门（FIXPLAN #37 P0-2）：国内平台（region=cn）敏感话题一律不发（强制，任何来源 / 开关都不能绕过）；
   * 单条长度按平台配置上限。附件：文件名 + 文本类附件的内容（前 256KB）一并检查。
   */
  private gate(acc: AccountInfo, job: Job, text: string): ReturnType<typeof gateOutbound> {
    const cfg = riskConfig()
    const prof = profileOf(acc.platform, cfg)
    const region = regionOf(acc.platform, acc.region, cfg)
    const atts: { name: string; text?: string }[] = []
    for (const a of job.attachments) {
      const name = a.name || ''
      let body: string | undefined
      if (region === 'cn' && isTextMime(a.mime, name)) {
        const p = this.deps.assets.pathOf(a.url)
        if (p) {
          try {
            body = readFileSync(p).subarray(0, 256 * 1024).toString('utf8')
          } catch {
            /* 读不到就只看文件名 */
          }
        }
      }
      atts.push({ name, ...(body ? { text: body } : {}) })
    }
    return gateOutbound({
      text,
      attachments: atts,
      source: job.source,
      region,
      maxChars: prof.maxChars,
      target: `${platformLabelOf(acc.platform, cfg)}（${acc.label}）`,
      ...(cfg.extraSensitive ? { extraSensitive: cfg.extraSensitive } : {})
    })
  }

  private accountBlocked(id: string): boolean {
    const a = this.deps.accounts.get(id)
    return !a || !availability(a).ok
  }

  /**
   * 发送前：该账号上一轮（另一条消息）在页面上仍未收尾（turn_final 没到：L2 复核、组件等待、图片收尾…）时排队等待，
   * 最长 60 秒；20 秒后请页面立即收尾，到上限仍没结束就照常继续（交给 waitPage 判断页面状态）。
   */
  private async waitPrevTurn(accountId: string, selfId: string, maxMs = PREV_TURN_WAIT_MS): Promise<void> {
    const t0 = Date.now()
    let asked = false
    for (;;) {
      const t = this.hub.turnOf?.(accountId)
      if (!t || t.messageId === selfId || this.gaveUpTurns.has(t.turnId)) return
      // 页面一直没报 turn_final 的旧回合（页面刷新等）：那条消息早已结束很久，不再等
      const prev = this.store.message(t.messageId)
      if (!prev || (!this.live.has(prev.id) && Date.now() - (prev.updatedAt ?? 0) > 90_000)) return
      const waited = Date.now() - t0
      if (waited >= maxMs) {
        console.warn('[chat] 上一轮在该账号上 60 秒仍未收尾，继续发送', { account: accountId, prev: t.messageId })
        this.gaveUpTurns.add(t.turnId)
        void this.hub.request(accountId, { type: 'finalize', turnId: t.turnId }, 5000).catch(() => undefined)
        return
      }
      if (!asked && waited >= 20_000) {
        asked = true
        void this.hub.request(accountId, { type: 'finalize', turnId: t.turnId }, 5000).catch(() => undefined)
      }
      await sleep(300)
    }
  }

  /** 新建对话并等页面离开旧线程；点了没反应（页面忙 / 点击被吞）时再点一次 */
  private async newChat(acc: AccountInfo): Promise<{ url: string; ready: boolean; generating: boolean; model?: string | null }> {
    const off = (p: { url: string }): boolean => !isThreadUrl(acc.platform, p.url)
    for (let i = 0; ; i++) {
      const r = await this.hub.request(acc.id, { type: 'new_chat' }, 10_000)
      if (!r.ok) throw new Error(`新建会话失败：${r.error || ''}`)
      await sleep(300)
      try {
        return await this.waitPage(acc.id, i === 0 ? 15_000 : 30_000, off, '点了「新对话」但页面仍停在原会话')
      } catch (e) {
        if (i > 0 || !/网页未就绪/.test(errMsg(e))) throw e
      }
    }
  }

  /**
   * 轮询页面直到可发送（输入框就绪、不在生成）且满足条件。
   * 页面在跳转 / 重新加载（探测无响应、地址刚变、刚报过 hello）时超时后再宽限 15 秒；
   * 上一轮早已结束、页面却一直「正在生成」时重新打开当前会话一次；失败时错误信息带上原因。
   */
  private async waitPage(
    accountId: string,
    timeoutMs: number,
    pred?: (p: { url: string }) => boolean,
    predReason = '页面不在预期的位置'
  ): Promise<{ url: string; ready: boolean; generating: boolean; model?: string | null }> {
    const t0 = Date.now()
    let deadline = t0 + timeoutMs
    let graced = false
    const tr = new PageWaitTracker(t0)
    let reloaded = false
    for (;;) {
      if (Date.now() >= deadline) {
        // 页面正在跳转 / 刚重新加载：再等一会儿 hello 和输入框
        if (!graced && tr.navigating(Date.now(), this.helloAt[accountId])) {
          graced = true
          deadline = Date.now() + NAV_GRACE_MS
        } else break
      }
      const a = this.deps.accounts.get(accountId)
      if (a && (a.status === 'needs_login' || a.status === 'disabled')) throw new Error(a.statusText || (a.status === 'needs_login' ? '账号需要登录' : '账号已停用'))
      const r = await this.hub.request(accountId, { type: 'probe' }, 3000)
      const now = Date.now()
      if (!r.ok) tr.noResponse(now, r.error)
      else {
        const p = r.result as { url: string; ready: boolean; generating: boolean; stale?: boolean; model?: string | null }
        if (p.model) this.models[accountId] = p.model
        const ok = p.ready && !p.generating && (!pred || pred(p))
        tr.probe(now, p, ok ? undefined : !p.ready ? 'not_ready' : p.generating ? 'generating' : 'pred')
        if (ok) return p
        // 回复早已收完、页面「生成中」卡住：重新打开当前会话（内容已在服务端保存，不会丢）
        // stale = 页面判断网络流早已结束；或荔枝这边该账号已没有进行中的回合、页面却持续显示生成中
        const stuck = p.ready && p.generating && (p.stale || (!this.hub.turnOf?.(accountId) && tr.generatingFor(now) >= STUCK_GENERATING_MS))
        if (stuck && !reloaded && !this.reloadBudgetOk(accountId)) {
          reloaded = true
          console.warn('[chat] 页面一直显示正在生成，但该账号 1 小时内已重载 3 次，不再重载', { account: accountId })
        }
        if (stuck && !reloaded) {
          this.noteReload(accountId)
          reloaded = true
          console.warn('[chat] 页面一直显示正在生成，重新打开当前会话', { account: accountId, url: logUrl(p.url), stale: !!p.stale })
          await this.hub.request(accountId, { type: 'reload_page' }, 5_000).catch(() => undefined)
          await sleep(3000)
          // 重新加载需要时间：给足等待
          deadline = Math.max(deadline, Date.now() + NAV_GRACE_MS)
          continue
        }
      }
      await sleep(400)
    }
    throw new Error(`网页未就绪（${tr.lastUrl || '无响应'}）：${tr.reason(Date.now(), predReason, reloaded)}`)
  }

  /** 自动整页重载的记录（FIXPLAN #37 P1-8：同一账号每小时最多 3 次） */
  private reloads: Record<string, number[]> = {}

  private reloadBudgetOk(accountId: string, now = Date.now()): boolean {
    const list = (this.reloads[accountId] ?? []).filter((t) => now - t < 60 * 60_000)
    this.reloads[accountId] = list
    return list.length < 3
  }

  private noteReload(accountId: string): void {
    ;(this.reloads[accountId] ??= []).push(Date.now())
  }

  /** 限额信号晚于收尾到达：该账号 2 分钟内刚结束、没有内容的回复补画限额提示卡 */
  private lateQuota(acc: string, until: number, text?: string): void {
    const e = this.lastEmpty[acc]
    if (!e || Date.now() - e.at > 120_000) return
    delete this.lastEmpty[acc]
    const m = this.store.message(e.id)
    if (!m || this.live.has(m.id) || hasContent(m)) return
    const card = quotaCard(m.platform, text, until, acc, m.nativeUrl)
    m.blocks = withQuotaCard(m.blocks, card)
    m.status = 'error'
    m.error = card.message
    m.updatedAt = Date.now()
    this.store.save(m.conversationId)
    emit('chat:stream', { messageId: m.id, deltas: [], status: m.status, error: m.error })
    this.emitMessage(m)
  }

  /** 去掉只是网页回显的用户原话的 markdown 块（就地修改并同步）；返回是否改动 */
  private dropEcho(m: LzMessage): boolean {
    const ids = echoBlockIds(m.blocks, m.sentText ?? '', m.rawText, this.userTextOf(m))
    if (!ids.length) return false
    m.blocks = m.blocks.filter((b) => !ids.includes(b.id))
    emit('chat:stream', { messageId: m.id, deltas: ids.map((id) => ({ op: 'remove' as const, id })) })
    this.store.save(m.conversationId)
    return true
  }

  /** 这条回复对应的用户原话（用户消息的文字） */
  private userTextOf(m: LzMessage): string {
    const list = this.store.messages(m.conversationId)
    const i = list.findIndex((x) => x.id === m.id)
    for (let k = i - 1; k >= 0; k--) {
      const u = list[k]!
      if (u.role === 'user') return u.blocks.map((b) => (b.kind === 'markdown' ? b.text : '')).filter(Boolean).join('\n\n')
    }
    return ''
  }

  private finish(m: LzMessage, lv: Live): void {
    this.live.delete(m.id)
    if (m.status === 'pending' || m.status === 'streaming') m.status = lv.stopped ? 'stopped' : 'done'
    if (m.status === 'done' && !hasContent(m) && lv.failure) {
      m.status = 'error'
      m.error = lv.failure
    }
    if (m.accountId && !hasContent(m) && m.status !== 'stopped') this.lastEmpty[m.accountId] = { id: m.id, at: Date.now() }
    if (m.status === 'done' || m.status === 'stopped') m.dispatchNote = m.dispatchNote?.replace(/(处理中|排队中)…$/, '已完成')
    // 兜底：消息已结束，仍在「运行中」的工具块改为未完成（随下面的 chat:message 整条同步到渲染端）
    settleRunningTools(m.blocks, m.status === 'stopped' ? '未完成：回复已停止' : undefined)
    m.durationMs = Date.now() - lv.startAt
    m.updatedAt = Date.now()
    this.store.save(m.conversationId)
    emit('chat:stream', { messageId: m.id, deltas: [], status: m.status, ...(m.error ? { error: m.error } : {}) })
    this.emitMessage(m)
    this.emitConversations()
    // 已结束的等待保留 1 分钟：同步失败（如选不到账号）时 finish 可能早于 sendAndWait 取等待，避免取到一个永不结束的新等待
    const w = this.waiterFor(m.id)
    w.resolve(m)
    const t = setTimeout(() => {
      if (this.waiters.get(m.id) === w) this.waiters.delete(m.id)
    }, 60_000)
    ;(t as { unref?: () => void }).unref?.()
    let fireDone = m.status === 'done'
    const fanUser = this.fanoutOf.get(m.id)
    if (fanUser) {
      this.fanoutOf.delete(m.id)
      if (fireDone) {
        if (this.fanoutDone.has(fanUser)) fireDone = false
        else this.fanoutDone.add(fanUser)
      }
    }
    if (fireDone) for (const cb of this.doneCbs) {
      try {
        cb(m)
      } catch (e) {
        console.error('[chat] onAssistantDone 回调失败', errMsg(e))
      }
    }
  }

  /* ================================================================ CaptureHub 回调 */

  private onTurnStart(acc: string, id: string): void {
    const m = this.store.message(id)
    const lv = this.live.get(id)
    if (!m || !lv) return
    this.commitAnnounce(acc, m, lv)
    lv.turnStarted = true
    lv.lastActivity = Date.now()
    m.status = 'streaming'
    emit('chat:stream', { messageId: id, deltas: [], status: 'streaming' })
  }

  private onDeltas(id: string, deltas: LzDelta[], info: { model?: string; nativeUrl?: string; content: boolean; final?: boolean }): void {
    const m = this.store.message(id)
    if (!m) return
    const lv = this.live.get(id)
    const now = Date.now()
    if (lv) lv.lastActivity = now
    const meta: LzDelta[] = []
    if (info.model && info.model !== m.model) {
      m.model = info.model
      if (m.accountId) this.models[m.accountId] = info.model
      meta.push({ op: 'meta', model: info.model })
    }
    if (info.nativeUrl && info.nativeUrl !== m.nativeUrl) {
      m.nativeUrl = info.nativeUrl
      meta.push({ op: 'meta', nativeUrl: info.nativeUrl })
    }
    if (info.content && m.firstTokenMs === undefined && lv) {
      m.firstTokenMs = now - lv.startAt
      m.firstTokenAt = now
      meta.push({ op: 'meta', firstToken: true })
    }
    m.updatedAt = now
    const ev: StreamEvent = { messageId: id, deltas: [...meta, ...deltas] }
    if (lv && m.status !== 'streaming' && m.status === 'pending') {
      m.status = 'streaming'
      ev.status = 'streaming'
    }
    emit('chat:stream', ev)
    this.store.save(m.conversationId, lv ? 1500 : 300)
    // 回合结束后才到的最终序列（消息已因限额 / 失败结束）：回显的用户原话不算回复
    if (!lv && info.final && m.status === 'error') this.dropEcho(m)
    // 回合结束后才到的资源 / 截图：同步完整消息
    if (!lv && info.final) this.emitMessage(m)
  }

  private onTurnEnd(acc: string, id: string, status: number, nativeUrl?: string): void {
    const m = this.store.message(id)
    const lv = this.live.get(id)
    if (!m) return
    this.ledger.record({ ev: 'result', at: Date.now(), accountId: acc, platform: m.platform ?? '?', status, messageId: id })
    if (lv) {
      lv.turnEnded = true
      lv.lastActivity = Date.now()
    }
    if (nativeUrl && m.platform && isThreadUrl(m.platform, nativeUrl)) {
      m.nativeUrl = nativeUrl
      this.checkThread(acc, m, nativeUrl)
      const conv = this.store.get(m.conversationId)
      if (conv) {
        conv.nativeThreads[acc] = nativeUrl
        this.store.save(conv.id)
      }
    }
    if (status === 429 && lv) lv.quota = lv.quota ?? { text: '请求过于频繁（429）' }
    else if (status >= 400 && lv && !hasContent(m)) lv.failure = `网页返回错误（HTTP ${status}）`
    // 页面会紧接着做 L2；超时兜底
    setTimeout(() => {
      if (!this.live.has(id)) return
      const tid = this.hub.turnForMessage(id)
      if (tid) void this.hub.request(acc, { type: 'finalize', turnId: tid }, 5000)
      setTimeout(() => this.live.get(id)?.settle?.(), 8000)
    }, FINAL_GRACE_MS)
  }

  private onTurnFinal(acc: string, id: string): void {
    const m = this.store.message(id)
    const lv = this.live.get(id)
    if (!m || !lv) return
    if (m.nativeUrl && m.platform && isThreadUrl(m.platform, m.nativeUrl)) {
      this.checkThread(acc, m, m.nativeUrl)
      const conv = this.store.get(m.conversationId)
      if (conv && conv.nativeThreads[acc] !== m.nativeUrl) {
        conv.nativeThreads[acc] = m.nativeUrl
        this.store.save(conv.id)
      }
    }
    lv.turnEnded = true
    lv.settle?.()
  }

  /**
   * 风控（FIXPLAN #37 P0-1，所有平台同一套）：
   *  - 封号 / 禁言 → 账号永久停用（到期也不自动恢复），横幅 + 系统通知，只能用户手动启用；
   *  - 风控挑战 / 验证码 / 限流 / 环境异常 → 停止该账号所有自动用途 24 小时（手动消息也先提示去原网页处理）；
   *  两者都退出自动使用，直到用户手动恢复；还没开始回合的发送立即结束，且不换号重试、不自动追发。
   *  登录流程里的验证码（账号处于需要登录状态）是正常现象，只记账本不处置。
   *  二次确认（FIXPLAN #38）：封号 / 禁言类信号若不是平台明确的风控错误码（definitive），需同一账号 10 分钟内第二个独立信号
   *  （另一接口或页面文案）才永久停用；否则只记账本（level=suspect）+ 提示「疑似」，不停用、不打断当前发送。
   */
  onRisk(acc: string, hit: { kind?: RiskKind; reason: string; until?: number; evidence?: string; simulated?: boolean; definitive?: boolean; endpoint?: string; source?: 'net' | 'page' }): void {
    const accounts = this.deps.accounts
    const a = accounts.get(acc)
    let kind: RiskKind = hit.kind ?? 'captcha'
    if (!a) return
    const loginFlow = a.status === 'needs_login' && severityOf(kind) === 'hold' && (kind === 'captcha' || kind === 'challenge')
    if (loginFlow) {
      console.info(`[风控] ${a.platform} ${a.label} 登录流程中的验证（${hit.reason}），不处置`)
      this.ledger.record({ ev: 'risk', at: Date.now(), accountId: acc, platform: a.platform, kind, level: 'ignored', reason: hit.reason, ...(hit.evidence ? { evidence: hit.evidence } : {}) })
      return
    }
    const where = { ...(hit.endpoint ? { endpoint: hit.endpoint } : {}), ...(hit.source ? { source: hit.source } : {}) }
    if (severityOf(kind) === 'ban' && !hit.definitive) {
      const c = this.riskConfirm.observe(acc, { kind, channel: riskChannel(hit.endpoint, hit.source), at: Date.now(), reason: hit.reason, ...(hit.until ? { until: hit.until } : {}), ...(hit.evidence ? { evidence: hit.evidence } : {}) })
      if (!c.confirmed) {
        this.ledger.record({ ev: 'risk', at: Date.now(), accountId: acc, platform: a.platform, kind, level: 'suspect', reason: hit.reason, ...(hit.evidence ? { evidence: hit.evidence } : {}), ...where, ...(hit.simulated ? { simulated: true } : {}) })
        accounts.suspectRisk?.(acc, { kind, reason: hit.reason, ...(hit.evidence ? { evidence: hit.evidence } : {}), ...(hit.endpoint ? { endpoint: hit.endpoint } : {}) })
        if (!accounts.suspectRisk) console.warn(`[风控] ${a.platform} ${a.label} 疑似：${hit.reason}（${hit.evidence ?? kind}），单一信号，未停用`)
        return
      }
      hit = { ...hit, kind: c.kind, reason: `${c.reason}（两个独立信号确认）`, evidence: c.evidence, ...(c.until ? { until: c.until } : {}) }
      kind = c.kind
    }
    const lock = accounts.applyRisk?.(acc, { kind, reason: hit.reason, ...(hit.until ? { until: hit.until } : {}), ...(hit.evidence ? { evidence: hit.evidence } : {}), ...(hit.simulated ? { simulated: true } : {}) })
    this.ledger.record({ ev: 'risk', at: Date.now(), accountId: acc, platform: a.platform, kind, level: severityOf(kind), reason: hit.reason, ...(hit.evidence ? { evidence: hit.evidence } : {}), ...where, ...(hit.simulated ? { simulated: true } : {}) })
    if (!lock && !accounts.applyRisk) {
      // 没有风控锁能力的宿主（单测桩）：沿用冷却
      accounts.setStatus(acc, 'cooldown', `${RISK_TEXT_PREFIX}：${hit.reason}，请打开原网页处理`, Date.now() + RISK_COOLDOWN_MS)
    }
    for (const lv of this.live.values()) if (lv.accountId === acc) lv.risk = true
    this.settleBlocked(acc, `网页风控：${hit.reason}`)
  }

  private onSignal(acc: string, msg: Extract<CapUp, { type: 'hello' | 'quota' | 'needs_login' | 'captcha' | 'risk' | 'identity' }>): void {
    const accounts = this.deps.accounts
    switch (msg.type) {
      case 'risk': {
        if (msg.cleared) {
          // 风控锁只由用户手动解除（侧栏「恢复自动使用」）；提示消失只记日志
          const a = accounts.get(acc)
          if (a?.risk) console.info(`[风控] ${a.platform} ${a.label} 原网页上的风控提示已消失（需用户手动恢复自动使用）`)
          return
        }
        this.onRisk(acc, {
          ...(msg.kind ? { kind: msg.kind } : {}),
          reason: msg.reason || '网页风控提示',
          ...(msg.until ? { until: msg.until } : {}),
          ...(msg.evidence ? { evidence: msg.evidence } : {}),
          ...(msg.definitive ? { definitive: true } : {}),
          ...(msg.endpoint ? { endpoint: msg.endpoint } : {}),
          ...(msg.source ? { source: msg.source } : {})
        })
        return
      }
      case 'quota': {
        // 有恢复时间就用，没有按 1 小时冷却；冷却中自动轮询会跳过它，侧栏显示限额
        const until = msg.until && msg.until > Date.now() ? msg.until : Date.now() + QUOTA_DEFAULT_COOLDOWN_MS
        const head = msg.text ? msg.text.split('\n')[0]!.trim() : ''
        accounts.setStatus(acc, 'cooldown', head ? `额度受限：${head}` : '额度受限', until)
        for (const lv of this.live.values()) {
          if (lv.accountId !== acc) continue
          // 页面提示卡（多行：标题 + 说明）比流里的错误文字更完整，优先保留
          const text = pickQuotaText(lv.quota?.text, msg.text)
          lv.quota = { until, ...(text ? { text } : {}) }
          lv.quotaHit = { accountId: acc, until, ...(text ? { text } : {}) }
        }
        this.settleBlocked(acc)
        this.lateQuota(acc, until, msg.text)
        return
      }
      case 'needs_login':
        accounts.setStatus(acc, 'needs_login', '需要登录')
        this.settleBlocked(acc, '账号需要登录')
        return
      case 'captcha':
        this.onRisk(acc, { kind: 'captcha', reason: '网页要求完成人机验证' })
        return
      case 'identity':
        if (msg.identity) accounts.setIdentity(acc, msg.identity)
        if (msg.model) this.models[acc] = msg.model
        return
      case 'hello':
        this.helloAt[acc] = Date.now()
        for (const lv of this.live.values()) if (lv.accountId === acc && lv.turnStarted) lv.helloAfterActivity = true
        return
    }
  }

  /** 确认发出（回合开始）后才记下该账号的「已告知执行端 / 协议轮数」 */
  private commitAnnounce(acc: string, m: LzMessage, lv: Live): void {
    const a = lv.announce
    if (!a || a.accountId !== acc) return
    lv.announce = undefined
    const conv = this.store.get(m.conversationId)
    if (!conv) return
    conv.agentAnnouncedBy = { ...(conv.agentAnnouncedBy ?? {}), [acc]: a.announced }
    conv.protoAgeBy = { ...(conv.protoAgeBy ?? {}), [acc]: a.age }
    this.store.save(conv.id)
  }

  /**
   * 发送后核对原网页线程：本轮实际落在的线程与发送前记录的不同（同平台另一个对话 / 续聊变成了新对话），
   * 而本轮又没附完整协议 → 这个账号的新线程并不知道协议，清掉它的已告知状态，下一次发给它时附完整协议。
   */
  private checkThread(acc: string, m: LzMessage, url: string): void {
    const lv = this.live.get(m.id)
    if (!lv || lv.accountId !== acc) return
    const changed = threadChanged(lv.threadBefore, url)
    if (!lv.threadLogged) {
      lv.threadLogged = true
      if (changed || !lv.threadBefore) {
        console.info('[chat] 线程核对', {
          account: acc,
          platform: m.platform,
          beforeOpen: logUrl(lv.urls?.beforeOpen),
          requested: logUrl(lv.urls?.requested),
          afterOpen: logUrl(lv.urls?.afterOpen),
          afterSend: logUrl(url),
          changed,
          sentProto: !!lv.sentProto
        })
      }
    }
    if (!changed || lv.sentProto) return
    const conv = this.store.get(m.conversationId)
    if (!conv) return
    // 记成「未知」（不沿用旧版整段会话的记录），协议轮数清零
    conv.agentAnnouncedBy = { ...(conv.agentAnnouncedBy ?? {}), [acc]: UNKNOWN_ANNOUNCED }
    if (conv.protoAgeBy && acc in conv.protoAgeBy) {
      const next = { ...conv.protoAgeBy }
      delete next[acc]
      conv.protoAgeBy = next
    }
    this.store.save(conv.id)
    console.warn('[chat] 本轮实际落在另一个原网页线程，下一次发给该账号时附完整协议', { account: acc, platform: m.platform })
    lv.threadBefore = url
  }

  /** 本会话在这条用户消息之前最近 6 条消息的文字（判定「这个项目」是否指本地项目用） */
  private recentTexts(conversationId: string, userMessageId: string): string[] {
    const msgs = this.store.messages(conversationId)
    let end = msgs.findIndex((x) => x.id === userMessageId)
    if (end < 0) end = msgs.length
    return msgs
      .slice(Math.max(0, end - 6), end)
      // 助手消息去掉网页回显的协议 / 原话（协议里的示例路径不算上文路径）
      .map((x) => (x.role === 'assistant' ? stripEcho(x.blocks, x.sentText ?? '', x.rawText) : x.blocks).map((b) => (b.kind === 'markdown' ? b.text : '')).join('\n'))
      .filter((x) => x.trim())
  }

  /** 账号被阻断时，还没开始回合的发送立即结束等待（换号重试） */
  private settleBlocked(acc: string, reason?: string): void {
    for (const [id, lv] of this.live) {
      if (lv.accountId !== acc || lv.turnStarted) continue
      if (reason) lv.failure = reason
      this.hub.cancelExpect(acc, id)
      lv.settle?.()
    }
  }

  /** 看门狗：没有回合 / 长时间无进展 / 页面刷新 / 超过上限 → 请求页面收尾 */
  private checkLive(): void {
    const now = Date.now()
    for (const [id, lv] of this.live) {
      if (!lv.settle || !lv.accountId) continue
      const acc = lv.accountId
      const idle = now - lv.lastActivity
      if (!lv.turnStarted) {
        if (idle > NO_TURN_TIMEOUT_MS) {
          lv.failure = '没有检测到网页 AI 的回复（页面可能弹出了提示或发送失败）'
          this.hub.cancelExpect(acc, id)
          lv.settle()
        }
        continue
      }
      const tooLong = now - lv.startAt > HARD_CAP_MS
      if (idle > IDLE_TIMEOUT_MS || tooLong || (lv.helloAfterActivity && idle > 15_000)) {
        const tid = this.hub.turnForMessage(id)
        if (tid) void this.hub.request(acc, { type: 'finalize', turnId: tid }, 5000)
        lv.lastActivity = now
        if (tooLong || idle > IDLE_TIMEOUT_MS + 30_000) setTimeout(() => this.live.get(id)?.settle?.(), 8000)
        if (lv.helloAfterActivity) setTimeout(() => this.live.get(id)?.settle?.(), 8000)
      }
    }
  }

  private emitConversations(): void {
    emit('chat:conversations', this.store.list())
  }
}

function hasContent(m: LzMessage): boolean {
  return m.blocks.some((b) => b.kind !== 'error' && (b.kind !== 'markdown' || !!b.text.trim()))
}

/** 日志里的地址：只留 origin + 路径（去掉查询串 / 片段） */
function logUrl(u?: string): string | undefined {
  if (!u) return undefined
  try {
    const x = new URL(u)
    return `${x.origin}${x.pathname}`
  } catch {
    return u.slice(0, 120)
  }
}

/** 按账号记录里的「未知」：该账号换到了不知道协议的新线程 */
export const UNKNOWN_ANNOUNCED = 'unknown'

/** 读取某账号已确认告知的执行端；没有按账号的记录时返回 undefined（视为还不知道协议，下一次附完整协议） */
export function announcedFor(conv: Pick<LzConversation, 'agentAnnounced' | 'agentAnnouncedBy'>, accountId: string): string | undefined {
  const v = conv.agentAnnouncedBy?.[accountId]
  if (v !== undefined) return v === UNKNOWN_ANNOUNCED ? undefined : v
  // 旧版整段会话记录：只沿用「停止派单」（停止派单时什么协议都没发，沿用它不会漏告知）；其余一律视为未知
  return conv.agentAnnounced === 'none' ? 'none' : undefined
}

export interface AnnouncePlan {
  /** 本轮消息前附什么：完整协议 / 执行端变更说明 / 不附 */
  prefix: 'preamble' | 'notice' | 'none'
  /** 确认发出后该账号的新状态 */
  next: { announced: string; age: number }
}

/**
 * 按账号决定本轮附什么（纯函数）：
 * - 新线程：附完整协议（停止派单时不附）；
 * - 停止派单：该账号之前不是「停止派单」→ 附变更说明；
 * - 该账号还不知道协议（没有记录）或之前是停止派单 → 补发完整协议；
 * - 只是换了执行端 → 变更说明；
 * - 距上次完整协议满 10 轮 → 重发完整协议。
 */
export function planAnnounce(o: { key: string; agentKind: AgentTarget['kind']; freshThread: boolean; announced?: string; age: number }): AnnouncePlan {
  if (o.freshThread) return { prefix: o.agentKind !== 'none' ? 'preamble' : 'none', next: { announced: o.key, age: 0 } }
  if (o.agentKind === 'none') {
    return o.announced !== 'none' ? { prefix: 'notice', next: { announced: 'none', age: o.age } } : { prefix: 'none', next: { announced: 'none', age: o.age + 1 } }
  }
  if (o.announced === undefined || o.announced === 'none') return { prefix: 'preamble', next: { announced: o.key, age: 0 } }
  if (o.announced !== o.key) return { prefix: 'notice', next: { announced: o.key, age: o.age } }
  if (o.age >= 10) return { prefix: 'preamble', next: { announced: o.key, age: 0 } }
  return { prefix: 'none', next: { announced: o.key, age: o.age + 1 } }
}

/** 执行端选择的比较键 */
export function agentKey(a: AgentTarget): string {
  return a.kind === 'agent' ? `agent:${a.agentId}` : a.kind === 'multi' ? `multi:${[...a.agentIds].sort().join(',')}` : a.kind
}

/* ================================================================ 限额提示卡 / 回显 / 页面等待（纯逻辑，可单测） */

type QuotaCardBody = Extract<LzBlock, { kind: 'error' }> extends infer B ? Omit<B, 'id'> : never

/** 两段限额文字取更完整的：多行（页面提示卡：标题 + 说明）优先，其次取新的 */
export function pickQuotaText(prev?: string, next?: string): string | undefined {
  if (!next) return prev
  if (!prev) return next
  const lines = (t: string): number => t.split('\n').filter((x) => x.trim()).length
  return lines(prev) > lines(next) ? prev : next
}

/**
 * 限额提示卡：页面提示卡的文字（「标题\n说明」）原样作标题 / 说明；Grok 没拿到页面文字时用原网页的标准文案；
 * 其它平台只有一句匹配文字时，标题「额度已达上限」、说明为原文。按钮打开该账号的原网页（原网页上的升级等按钮由用户自己点）。
 */
export function quotaCard(platform: Platform | undefined, text: string | undefined, until: number | undefined, accountId?: string, nativeUrl?: string): QuotaCardBody {
  const lines = (text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
  const grok = platform === 'grok' || lines[0] === GROK_QUOTA_TITLE
  let card: QuotaCardBody
  if (lines.length >= 2) {
    const title = lines[0]!
    const detail = lines.slice(1).join('\n')
    card = { kind: 'error', message: `${title}：${detail}`, notice: 'quota', title, detail }
  } else if (grok) {
    card = grokQuotaCard(text)
  } else {
    const t = lines[0] ?? ''
    card = { kind: 'error', message: t ? `额度已达上限：${t}` : '额度已达上限', notice: 'quota', title: '额度已达上限', detail: t || '请稍后重试' }
  }
  return {
    ...card,
    ...(until ? { until } : {}),
    link: {
      label: grok ? GROK_QUOTA_BUTTON : '查看原网页',
      ...(accountId ? { accountId } : {}),
      ...(nativeUrl ? { url: nativeUrl } : {}),
      hint: grok ? '在原网页中打开，点原网页的「升级」' : '在原网页中查看限额提示'
    }
  }
}

/** 把限额提示卡放进块序列：替换笼统的错误块（不动派单卡 / 其它提示卡）与已有的限额卡（沿用其 id） */
export function withQuotaCard(blocks: LzBlock[], card: QuotaCardBody): LzBlock[] {
  const old = blocks.find((b) => b.kind === 'error' && b.notice === 'quota')
  const plain = (b: LzBlock): boolean => b.kind === 'error' && !b.dispatch && !b.action && !b.info && !b.notice
  const out = blocks.filter((b) => !plain(b) && !(b.kind === 'error' && b.notice === 'quota'))
  out.push({ ...card, id: old?.id ?? crypto.randomUUID() } as LzBlock)
  return out
}

/**
 * 只是网页回显「用户原话」的 markdown 块 id（纯函数）。
 * 只在网络流里没有 AI 正文时判断（raw 为空：L1 没取到字，正文来自 L2 / DOM 兜底，可能取到了用户气泡）；
 * 块的文字骨架整体出现在荔枝发出的原文里，且足够长（≥ 12 字，或与用户原话完全相同）才算回显。
 */
export function echoBlockIds(blocks: LzBlock[], sent: string, raw: string | undefined, userText = ''): string[] {
  if (raw && skel(raw)) return []
  const sentSkel = skel(sent || userText)
  if (!sentSkel) return []
  const userSkel = skel(userText)
  const ids: string[] = []
  for (const b of blocks) {
    if (b.kind !== 'markdown') continue
    const s = skel(b.text)
    if (!s) continue
    if (sentSkel.includes(s) && (s.length >= 12 || s === userSkel)) ids.push(b.id)
  }
  return ids
}

/** waitPage 的状态记录：最近一次探测、各种「未就绪」持续了多久，用于判断页面是否在跳转与给出原因 */
export class PageWaitTracker {
  lastUrl = ''
  private lastKind: 'no_response' | 'not_ready' | 'generating' | 'pred' | 'ok' | '' = ''
  private lastErr = ''
  private urlChangedAt = 0
  private genSince = 0
  private lastRespAt = 0
  constructor(private readonly startAt: number) {}

  probe(now: number, p: { url: string }, kind?: 'not_ready' | 'generating' | 'pred'): void {
    if (p.url !== this.lastUrl) {
      if (this.lastUrl) this.urlChangedAt = now
      this.lastUrl = p.url
    }
    this.lastRespAt = now
    this.lastKind = kind ?? 'ok'
    if (kind === 'generating') {
      if (!this.genSince) this.genSince = now
    } else this.genSince = 0
  }

  noResponse(now: number, err?: string): void {
    this.lastKind = 'no_response'
    this.lastErr = err || ''
    this.genSince = 0
    void now
  }

  /** 页面连续显示「正在生成」的时长 */
  generatingFor(now: number): number {
    return this.genSince ? now - this.genSince : 0
  }

  /** 是否像在跳转 / 重新加载：最近一次探测无响应 / 输入框还没出来且地址刚变 / 刚报过 hello（页面重新注入） */
  navigating(now: number, helloAt?: number): boolean {
    if (this.lastKind === 'no_response') return true
    if (helloAt && helloAt >= this.startAt && now - helloAt < NAV_GRACE_MS) return true
    return this.lastKind === 'not_ready' && !!this.urlChangedAt && now - this.urlChangedAt < NAV_GRACE_MS
  }

  reason(now: number, predReason: string, reloaded: boolean): string {
    const secs = (ms: number): number => Math.round(ms / 1000)
    switch (this.lastKind) {
      case 'no_response':
        return `页面无响应（可能正在跳转或重新加载${this.lastErr ? `；${this.lastErr}` : ''}）`
      case 'not_ready':
        return '输入框没有出现（页面可能还在加载，或弹出了提示 / 需要登录）'
      case 'generating':
        return `页面一直显示正在生成（已 ${secs(this.generatingFor(now))} 秒${reloaded ? '，重新打开会话后仍是这样' : ''}）`
      case 'pred':
        return predReason
      default:
        return this.lastRespAt ? '页面状态未知' : '页面没有应答'
    }
  }
}

/** 文本类附件（敏感话题检查读取内容） */
function isTextMime(mime: string | undefined, name: string): boolean {
  if (/^text\//i.test(mime || '') || /json|xml|yaml|javascript|typescript|csv|markdown/i.test(mime || '')) return true
  return /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|conf|cfg|ini|toml|js|ts|py|sh|rb|go|java|c|cpp|h|rs|sql)$/i.test(name)
}
