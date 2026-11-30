/**
 * 渲染进程状态（zustand）：accounts / agents / chat / tasks / settings / ui。
 * 数据来源一律是主进程（window.lizhi），事件推送通过 bootstrap() 订阅。
 */
import { create } from 'zustand'
import {
  DEFAULT_SETTINGS,
  type AccountInfo,
  type AgentConfig,
  type AgentStatus,
  type AgentTarget,
  type AppSettings,
  type LzConversation,
  type LzMessage,
  type LzTask,
  type RouteTarget,
  type StreamEvent,
  type UiLayoutSettings
} from '@shared/types'
import { lz, lzx } from '@/lib/bridge'
import { errorText } from '@/lib/format'
import { applyStreamEvent, upsertMessage } from './applyDelta'
import { SIDEBAR_WIDTH, TASK_CENTER_WIDTH, clampSidebarWidth } from '@/layout/panelWidth'

/* ------------------------------------------------------------------ settings */

interface SettingsState {
  settings: AppSettings
  loaded: boolean
  load(): Promise<void>
  set(patch: Partial<AppSettings>): Promise<void>
  receive(s: AppSettings): void
}

export const useSettings = create<SettingsState>()((set) => ({
  settings: DEFAULT_SETTINGS,
  loaded: false,
  async load() {
    const api = lz()
    if (!api) return
    const s = await api.settings.get()
    set({ settings: s, loaded: true })
  },
  async set(patch) {
    // 乐观更新
    set((st) => ({ settings: { ...st.settings, ...patch } }))
    const api = lz()
    if (!api) return
    const s = await api.settings.set(patch)
    set({ settings: s })
  },
  receive(s) {
    set({ settings: s, loaded: true })
  }
}))

/* ------------------------------------------------------------------ accounts */

interface AccountsState {
  accounts: AccountInfo[]
  loaded: boolean
  load(): Promise<void>
  receive(list: AccountInfo[]): void
}

export const useAccounts = create<AccountsState>()((set) => ({
  accounts: [],
  loaded: false,
  async load() {
    const api = lz()
    if (!api) return
    set({ accounts: await api.accounts.list(), loaded: true })
  },
  receive(list) {
    set({ accounts: list, loaded: true })
  }
}))

/* ------------------------------------------------------------------ agents */

interface AgentsState {
  agents: AgentConfig[]
  status: Record<string, AgentStatus>
  loaded: boolean
  load(): Promise<void>
  receiveStatus(list: AgentStatus[]): void
}

const indexStatus = (list: AgentStatus[]) => Object.fromEntries(list.map((s) => [s.id, s]))

export const useAgents = create<AgentsState>()((set) => ({
  agents: [],
  status: {},
  loaded: false,
  async load() {
    const api = lz()
    if (!api) return
    const [agents, status] = await Promise.all([api.agents.list(), api.agents.status()])
    set({ agents, status: indexStatus(status), loaded: true })
  },
  receiveStatus(list) {
    set({ status: indexStatus(list) })
    // 状态变化往往伴随配置变化（保存 / 删除），顺便刷新配置
    void lz()
      ?.agents.list()
      .then((agents) => set({ agents }))
      .catch(() => undefined)
  }
}))

/* ------------------------------------------------------------------ tasks */

interface TasksState {
  tasks: Record<string, LzTask>
  selectedTaskId: string | null
  load(conversationId?: string): Promise<void>
  receive(t: LzTask): void
  select(id: string | null): void
}

export const useTasks = create<TasksState>()((set) => ({
  tasks: {},
  selectedTaskId: null,
  async load(conversationId) {
    const api = lz()
    if (!api) return
    const list = await api.tasks.list(conversationId)
    set((st) => {
      const tasks = { ...st.tasks }
      for (const t of list) tasks[t.id] = t
      return { tasks }
    })
  },
  receive(t) {
    set((st) => ({ tasks: { ...st.tasks, [t.id]: t } }))
  },
  select(id) {
    set({ selectedTaskId: id })
  }
}))

/* ------------------------------------------------------------------ chat */

const PIN_KEY = 'lizhi:pinned-conversations'
const ACTIVE_KEY = 'lizhi:active-conversation'
const AGENT_KEY = 'lizhi:agent-target'

/** 上次在输入框选择的执行端（新会话沿用） */
function readAgentTarget(): AgentTarget {
  try {
    const raw = localStorage.getItem(AGENT_KEY)
    const v = raw ? (JSON.parse(raw) as AgentTarget) : null
    if (v && (v.kind === 'none' || v.kind === 'auto' || (v.kind === 'agent' && typeof v.agentId === 'string'))) return v
    if (v && v.kind === 'multi' && Array.isArray(v.agentIds)) return { kind: 'multi', agentIds: v.agentIds }
  } catch {
    /* 忽略 */
  }
  return { kind: 'none' }
}

function readPins(): string[] {
  try {
    const raw = localStorage.getItem(PIN_KEY)
    return raw ? (JSON.parse(raw) as string[]) : []
  } catch {
    return []
  }
}

export interface Attachment {
  path: string
  name: string
  mime: string
}

interface ChatState {
  conversations: LzConversation[]
  /** 本地置顶（契约里没有置顶接口，存在 localStorage） */
  pinned: string[]
  activeId: string | null
  messages: Record<string, LzMessage[]>
  /** messageId → conversationId */
  index: Record<string, string>
  /** 消息还没到时先到的流式事件 */
  pending: Record<string, StreamEvent[]>
  loadingConversation: string | null
  route: RouteTarget
  agent: AgentTarget
  strict: boolean
  sending: boolean
  sendError: string | null

  loadConversations(): Promise<void>
  select(id: string): Promise<void>
  create(title?: string): Promise<LzConversation | null>
  rename(id: string, title: string): Promise<void>
  remove(id: string): Promise<void>
  togglePin(id: string): void
  setRoute(r: RouteTarget): void
  setAgent(a: AgentTarget): void
  send(text: string, attachments: Attachment[]): Promise<boolean>
  stop(messageId?: string): Promise<void>
  regenerate(messageId: string): Promise<void>
  /** 换个 AI 再问：用同一条用户消息发给另一个账号 */
  askOther(assistantMessageId: string, accountId: string): Promise<void>

  receiveConversations(list: LzConversation[]): void
  receiveMessage(m: LzMessage): void
  receiveStream(ev: StreamEvent): void
}

export const useChat = create<ChatState>()((set, get) => ({
  conversations: [],
  pinned: readPins(),
  activeId: null,
  messages: {},
  index: {},
  pending: {},
  loadingConversation: null,
  route: { kind: 'auto' },
  agent: readAgentTarget(),
  strict: true,
  sending: false,
  sendError: null,

  async loadConversations() {
    const api = lz()
    if (!api) return
    let list = await api.chat.conversations()
    if (list.length === 0) list = [await api.chat.create()]
    set({ conversations: list })
    const saved = localStorage.getItem(ACTIVE_KEY)
    const first = list.find((c) => c.id === saved) ?? sortConversations(list, get().pinned)[0]
    if (first && !get().activeId) await get().select(first.id)
  },

  async select(id) {
    // 切到某个会话时，输入框的执行端恢复为该会话上次的选择
    const conv = get().conversations.find((c) => c.id === id)
    set({ activeId: id, sendError: null, ...(conv?.agent ? { agent: conv.agent } : {}) })
    localStorage.setItem(ACTIVE_KEY, id)
    const api = lz()
    if (!api) return
    set({ loadingConversation: id })
    try {
      const list = await api.chat.messages(id)
      set((st) => {
        const index = { ...st.index }
        for (const m of list) index[m.id] = id
        // 本地已在流式中的消息比磁盘快照新，保留本地版本
        const local = new Map((st.messages[id] ?? []).map((m) => [m.id, m]))
        const merged = list.map((m) => {
          const l = local.get(m.id)
          return l && l.updatedAt > m.updatedAt ? l : m
        })
        return { messages: { ...st.messages, [id]: merged }, index }
      })
      void useTasks.getState().load(id)
    } finally {
      set((st) => (st.loadingConversation === id ? { loadingConversation: null } : {}))
    }
  },

  async create(title) {
    const api = lz()
    if (!api) return null
    const c = await api.chat.create(title)
    set((st) => ({ conversations: [c, ...st.conversations.filter((x) => x.id !== c.id)] }))
    await get().select(c.id)
    return c
  },

  async rename(id, title) {
    const t = title.trim()
    if (!t) return
    set((st) => ({ conversations: st.conversations.map((c) => (c.id === id ? { ...c, title: t } : c)) }))
    await lz()?.chat.rename(id, t)
  },

  async remove(id) {
    const api = lz()
    if (!api) return
    await api.chat.remove(id)
    set((st) => {
      const messages = { ...st.messages }
      delete messages[id]
      return {
        conversations: st.conversations.filter((c) => c.id !== id),
        messages,
        pinned: st.pinned.filter((p) => p !== id)
      }
    })
    localStorage.setItem(PIN_KEY, JSON.stringify(get().pinned))
    if (get().activeId === id) {
      set({ activeId: null })
      const next = sortConversations(get().conversations, get().pinned)[0]
      if (next) await get().select(next.id)
      else await get().create()
    }
  },

  togglePin(id) {
    set((st) => {
      const pinned = st.pinned.includes(id) ? st.pinned.filter((p) => p !== id) : [id, ...st.pinned]
      localStorage.setItem(PIN_KEY, JSON.stringify(pinned))
      return { pinned }
    })
  },

  setRoute(route) {
    set({ route })
  },
  setAgent(agent) {
    set({ agent })
    localStorage.setItem(AGENT_KEY, JSON.stringify(agent))
  },

  async send(text, attachments) {
    const api = lz()
    if (!api) {
      set({ sendError: '需要在荔枝Pro桌面端中使用' })
      return false
    }
    let convId = get().activeId
    if (!convId) {
      const c = await get().create()
      convId = c?.id ?? null
    }
    if (!convId) return false
    set({ sending: true, sendError: null })
    try {
      const { route, agent, strict } = get()
      await api.chat.send({
        conversationId: convId,
        text,
        attachments: attachments.length ? attachments : undefined,
        route,
        agent,
        strict: route.kind === 'account' ? strict : undefined
      })
      return true
    } catch (err) {
      set({ sendError: errorText(err) })
      return false
    } finally {
      set({ sending: false })
    }
  },

  async stop(messageId) {
    const api = lz()
    if (!api) return
    const ids = messageId ? [messageId] : streamingIds(get().messages[get().activeId ?? ''] ?? [])
    await Promise.all(ids.map((id) => api.chat.stop(id).catch(() => undefined)))
  },

  async regenerate(messageId) {
    try {
      await lzx().chat.regenerate(messageId)
    } catch (err) {
      set({ sendError: errorText(err) })
    }
  },

  async askOther(assistantMessageId, accountId) {
    const convId = get().index[assistantMessageId]
    if (!convId) return
    const list = get().messages[convId] ?? []
    const i = list.findIndex((m) => m.id === assistantMessageId)
    const user = list
      .slice(0, i)
      .reverse()
      .find((m) => m.role === 'user' && !m.relay)
    if (!user) return
    const text = user.blocks
      .filter((b) => b.kind === 'markdown')
      .map((b) => (b.kind === 'markdown' ? b.text : ''))
      .join('\n')
    const attachments = (user.attachments ?? [])
      .map((a) => ({ path: a.url, name: a.name ?? 'file', mime: a.mime }))
      .filter((a) => a.path)
    try {
      await lzx().chat.send({
        conversationId: convId,
        text,
        attachments: attachments.length ? attachments : undefined,
        route: { kind: 'account', accountId },
        agent: get().agent,
        strict: true
      })
    } catch (err) {
      set({ sendError: errorText(err) })
    }
  },

  receiveConversations(list) {
    set({ conversations: list })
  },

  receiveMessage(m) {
    set((st) => {
      let msg = m
      const queued = st.pending[m.id]
      const pending = { ...st.pending }
      if (queued) {
        for (const ev of queued) msg = applyStreamEvent(msg, ev)
        delete pending[m.id]
      }
      const list = st.messages[m.conversationId]
      // 未加载过的会话：只记索引，打开时再拉取
      if (!list && st.activeId !== m.conversationId) {
        return { index: { ...st.index, [m.id]: m.conversationId }, pending }
      }
      return {
        messages: { ...st.messages, [m.conversationId]: upsertMessage(list ?? [], msg) },
        index: { ...st.index, [m.id]: m.conversationId },
        pending
      }
    })
  },

  receiveStream(ev) {
    set((st) => {
      const convId = st.index[ev.messageId]
      const list = convId ? st.messages[convId] : undefined
      const cur = list?.find((m) => m.id === ev.messageId)
      if (!convId || !list || !cur) {
        // 消息尚未到达：缓存（上限 500 条，防止泄漏）
        const q = (st.pending[ev.messageId] ?? []).concat(ev).slice(-500)
        return { pending: { ...st.pending, [ev.messageId]: q } }
      }
      const next = applyStreamEvent(cur, ev)
      return { messages: { ...st.messages, [convId]: list.map((m) => (m.id === ev.messageId ? next : m)) } }
    })
  }
}))

export function isLive(m: LzMessage): boolean {
  return m.status === 'pending' || m.status === 'streaming'
}

function streamingIds(list: LzMessage[]): string[] {
  return list.filter((m) => m.role === 'assistant' && isLive(m)).map((m) => m.id)
}

/** 置顶在前，其余按更新时间倒序 */
export function sortConversations(list: LzConversation[], pinned: string[]): LzConversation[] {
  const pin = new Set(pinned)
  return list.slice().sort((a, b) => {
    const pa = pin.has(a.id) || a.pinned ? 1 : 0
    const pb = pin.has(b.id) || b.pinned ? 1 : 0
    if (pa !== pb) return pb - pa
    return b.updatedAt - a.updatedAt
  })
}

/* ------------------------------------------------------------------ ui */

export type SettingsTab = 'agents' | 'accounts' | 'proxy' | 'general' | 'about'

interface UiState {
  view: 'chat' | 'settings' | 'gallery'
  settingsTab: SettingsTab
  taskCenterOpen: boolean
  sidebarCollapsed: boolean
  projectOpen: boolean
  /** 中栏正在显示原网页的账号 */
  nativeAccountId: string | null
  /** 打开原网页时要跳到的对话地址（消息卡入口带上该条回复的地址） */
  nativeUrl: string | null
  /** 侧栏展开时的偏好宽度（px）；实际宽度由 layoutPanels 按窗口夹紧 */
  sidebarWidth: number
  /** 任务中心展开时的偏好宽度（px） */
  taskCenterWidth: number
  openSettings(tab?: SettingsTab): void
  closeSettings(): void
  openGallery(): void
  toggleTaskCenter(open?: boolean): void
  toggleSidebar(): void
  toggleProject(): void
  showNative(accountId: string | null, url?: string): void
  setPanelWidth(panel: 'sidebar' | 'taskCenter', width: number): void
  /** 从设置读入宽度（启动时一次） */
  hydrateWidths(ui: UiLayoutSettings | undefined): void
  /** 把当前两栏宽度写进设置（一次调节结束时调用） */
  persistWidths(): void
}

export const useUi = create<UiState>()((set, get) => ({
  view: 'chat',
  settingsTab: 'agents',
  taskCenterOpen: true,
  sidebarCollapsed: false,
  projectOpen: true,
  nativeAccountId: null,
  nativeUrl: null,
  sidebarWidth: SIDEBAR_WIDTH.default,
  taskCenterWidth: TASK_CENTER_WIDTH.default,
  openSettings(tab) {
    set((st) => ({ view: 'settings', settingsTab: tab ?? st.settingsTab, nativeAccountId: null }))
  },
  closeSettings() {
    set({ view: 'chat' })
  },
  openGallery() {
    set({ view: 'gallery', nativeAccountId: null })
  },
  toggleTaskCenter(open) {
    set((st) => ({ taskCenterOpen: open ?? !st.taskCenterOpen }))
  },
  toggleSidebar() {
    set((st) => ({ sidebarCollapsed: !st.sidebarCollapsed }))
  },
  toggleProject() {
    set((st) => ({ projectOpen: !st.projectOpen }))
  },
  showNative(accountId, url) {
    set(accountId ? { nativeAccountId: accountId, nativeUrl: url ?? null, view: 'chat' } : { nativeAccountId: null, nativeUrl: null })
  },
  setPanelWidth(panel, width) {
    if (!Number.isFinite(width)) return
    const w = Math.round(width)
    set(panel === 'sidebar' ? { sidebarWidth: w } : { taskCenterWidth: w })
  },
  hydrateWidths(ui) {
    if (!ui) return
    const patch: Partial<Pick<UiState, 'sidebarWidth' | 'taskCenterWidth'>> = {}
    if (typeof ui.sidebarWidth === 'number' && Number.isFinite(ui.sidebarWidth)) patch.sidebarWidth = clampSidebarWidth(ui.sidebarWidth)
    // 任务中心上限依赖窗口宽度，这里只夹到绝对范围，实际宽度渲染时再按窗口夹紧
    if (typeof ui.taskCenterWidth === 'number' && Number.isFinite(ui.taskCenterWidth))
      patch.taskCenterWidth = Math.round(Math.min(TASK_CENTER_WIDTH.max, Math.max(TASK_CENTER_WIDTH.min, ui.taskCenterWidth)))
    set(patch)
  },
  persistWidths() {
    const { sidebarWidth, taskCenterWidth } = get()
    const prev = useSettings.getState().settings.ui
    if (prev?.sidebarWidth === sidebarWidth && prev?.taskCenterWidth === taskCenterWidth) return
    void useSettings
      .getState()
      .set({ ui: { ...prev, sidebarWidth, taskCenterWidth } })
      .catch(() => undefined)
  }
}))

/* ------------------------------------------------------------------ 启动与事件订阅 */

let booted = false

/** 拉取初始数据并订阅主进程事件；返回取消订阅函数 */
export function bootstrap(): () => void {
  const api = lz()
  if (!api || booted) return () => undefined
  booted = true
  const offs = [
    api.on('accounts:changed', (l) => useAccounts.getState().receive(l)),
    api.on('agents:changed', (l) => useAgents.getState().receiveStatus(l)),
    api.on('chat:stream', (ev) => useChat.getState().receiveStream(ev)),
    api.on('chat:message', (m) => useChat.getState().receiveMessage(m)),
    api.on('chat:conversations', (l) => useChat.getState().receiveConversations(l)),
    api.on('tasks:changed', (t) => useTasks.getState().receive(t)),
    api.on('settings:changed', (s) => useSettings.getState().receive(s))
  ]
  void Promise.allSettled([
    useSettings
      .getState()
      .load()
      .then(() => useUi.getState().hydrateWidths(useSettings.getState().settings.ui)),
    useAccounts.getState().load(),
    useAgents.getState().load(),
    useChat.getState().loadConversations(),
    useTasks.getState().load()
  ])
  return () => {
    offs.forEach((off) => off())
    booted = false
  }
}
