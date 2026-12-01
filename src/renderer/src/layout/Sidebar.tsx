/**
 * 左栏：顶栏（红绿灯右侧品牌 + 收起侧栏）、新对话 / 搜索、可折叠分区「账号」「执行 Agent」「会话」、底部「设置」。
 */
import { memo, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, MoreHorizontal, PanelLeft, Pencil, Pin, PinOff, Plus, Search, Settings, Trash2, X } from 'lucide-react'
import { type AgentConfig, type LzConversation } from '@shared/types'
import { cn } from '@/lib/cn'
import { formatRelative } from '@/lib/format'
import { sortConversations, useAccounts, useAgents, useChat, useTasks, useUi } from '@/store/stores'
import { accountBlockedReason, agentRowState } from '@/chat/logic'
import { BrandLogo, brandForAgent } from '@/ui/BrandLogo'
import { ConfirmDialog } from '@/ui/Dialog'
import { SIDEBAR_WIDTH } from './panelWidth'
import { ResizeHandle } from './ResizeHandle'
import { usePanelLayout } from './usePanelLayout'
import { IconButton } from '@/ui/IconButton'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/ui/Menu'
import { StatusDot, type ConnectionStatus } from '@/ui/Status'
import { WebAiList } from './WebAiList'
import { groupByDay, msToMidnight, parseTodayOpen } from './dayGroups'

/* ------------------------------------------------------------------ 分区（可折叠，状态存 localStorage） */

type SectionId = 'accounts' | 'agents' | 'convs'
const SECTIONS_KEY = 'lizhi.sidebar.sections'

function readSections(): Record<SectionId, boolean> {
  const def = { accounts: true, agents: true, convs: true }
  try {
    const raw = localStorage.getItem(SECTIONS_KEY)
    return raw ? { ...def, ...(JSON.parse(raw) as Partial<Record<SectionId, boolean>>) } : def
  } catch {
    return def
  }
}

function useSectionOpen(id: SectionId): [boolean, () => void] {
  const [open, setOpen] = useState(() => readSections()[id])
  const toggle = () =>
    setOpen((v) => {
      const next = !v
      try {
        localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...readSections(), [id]: next }))
      } catch {
        /* 存不下就只在本次运行内记住 */
      }
      return next
    })
  return [open, toggle]
}

/** 分区标题：左侧「账号」，行尾右对齐数字「6」；收起时行尾显示「6 · 4 可用」；有右侧操作按钮时数字在按钮左侧 */
function SectionHeader({ id, label, count, summary, title, open, onToggle, children }: { id: string; label: string; count?: number; summary?: string; title?: string; open: boolean; onToggle: () => void; children?: ReactNode }) {
  const tail = count == null ? (!open && summary ? summary : '') : !open && summary ? `${count} · ${summary}` : String(count)
  return (
    <div className="flex h-8 items-center gap-1.5 pr-1 pl-0.5">
      <h2 className="min-w-0 flex-1" title={title}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="press flex h-8 w-full min-w-0 items-center gap-1 rounded-lg pr-1.5 pl-0 text-left text-ink hover:bg-hover"
        >
          <span className="grid size-4 shrink-0 place-items-center">
            <ChevronRight aria-hidden className={cn('size-3.5 text-ink-secondary transition-transform duration-150', open && 'rotate-90')} />
          </span>
          <span className="min-w-0 truncate text-[15px] leading-5 font-semibold">{label}</span>
          {tail && <span className="ml-auto shrink-0 pl-2 text-[12px] font-medium tabular-nums text-ink-secondary">{tail}</span>}
          {title && <span className="sr-only">{`（${title}）`}</span>}
        </button>
      </h2>
      {children}
    </div>
  )
}

function useCounts() {
  const accounts = useAccounts((s) => s.accounts)
  const agents = useAgents((s) => s.agents)
  const status = useAgents((s) => s.status)
  const readyWeb = accounts.filter((a) => a.enabled && (a.status === 'ready' || a.status === 'busy')).length
  const usable = accounts.filter((a) => !accountBlockedReason(a)).length
  const onlineAgents = agents.filter((a) => a.enabled && status[a.id]?.online).length
  return { readyWeb, usable, onlineAgents, totalWeb: accounts.length, totalAgents: agents.length }
}

/** 顶栏品牌（红绿灯右侧）：logo + 名称；就绪数量与运行状态放在 title 里 */
function useBrandState() {
  const accounts = useAccounts((s) => s.accounts)
  const streaming = useChat((s) => Object.values(s.messages).some((l) => l.some((m) => m.role === 'assistant' && (m.status === 'streaming' || m.status === 'pending'))))
  const running = useTasks((s) => Object.values(s.tasks).filter((t) => t.status === 'running' || t.status === 'queued' || t.status === 'waiting_approval').length)
  const { readyWeb, onlineAgents, totalWeb, usable } = useCounts()
  const subtitle = streaming ? '网页 AI 回复中…' : running > 0 ? `${running} 个任务进行中` : `${readyWeb} 网页 AI 就绪 · ${onlineAgents} 执行 Agent`
  const dot: ConnectionStatus = accounts.length === 0 ? 'offline' : readyWeb === 0 ? 'attention' : streaming || running > 0 ? 'busy' : 'online'
  const title = `荔枝Pro · ${subtitle}\n${totalWeb} 个账号，${usable} 个可用 · ${onlineAgents} 个执行 Agent 在线`
  return { subtitle, dot, title }
}

function Brand() {
  const { title } = useBrandState()
  return (
    <button type="button" title={title} onClick={() => useUi.getState().closeSettings()} className="no-drag press flex min-w-0 items-center gap-2 rounded-lg px-1 py-1 text-left">
      <BrandLogo brand="app" px={20} className="rounded-[5px] outline outline-1 -outline-offset-1 outline-black/10" />
      <span className="truncate text-[14px] leading-5 font-medium text-ink">荔枝Pro</span>
      <span className="sr-only">{title}</span>
    </button>
  )
}

/** 收起侧栏时的品牌按钮 */
function CompactBrand() {
  const view = useUi((s) => s.view)
  const { dot, title } = useBrandState()
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={() => useUi.getState().closeSettings()}
      className={cn('no-drag press-icon relative mx-auto grid size-11 place-items-center rounded-2xl', view === 'chat' ? 'bg-active' : 'hover:bg-hover')}
    >
      <BrandLogo brand="app" px={30} />
      <StatusDot status={dot} className="absolute right-1.5 bottom-1.5 size-2 ring-2 ring-canvas" />
    </button>
  )
}

/* ------------------------------------------------------------------ 账号分区 */

function AccountsSection() {
  const accounts = useAccounts((s) => s.accounts)
  const route = useChat((s) => s.route)
  const [open, toggle] = useSectionOpen('accounts')
  const { usable } = useCounts()
  return (
    <section aria-label="账号">
      <SectionHeader id="lz-sb-accounts" label="账号" count={accounts.length} summary={`${usable} 可用`} title={`${accounts.length} 个账号，${usable} 个可用`} open={open} onToggle={toggle} />
      {open && (
        <div id="lz-sb-accounts">
          <WebAiList accounts={accounts} route={route} />
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ 执行 Agent 分区（只读） */

const DRIVER_SHORT: Record<AgentConfig['driver'], string> = { 'hermes-api': 'API Server', acp: 'ACP' }

function AgentsSection() {
  const agents = useAgents((s) => s.agents)
  const status = useAgents((s) => s.status)
  const tasksMap = useTasks((s) => s.tasks)
  const [open, toggle] = useSectionOpen('agents')
  const tasks = useMemo(() => Object.values(tasksMap), [tasksMap])
  const rows = agents.map((a) => ({ a, row: agentRowState(a, status[a.id], tasks) }))
  const online = rows.filter((r) => r.row.online).length
  const busy = rows.filter((r) => r.row.running > 0).length
  const summary = busy > 0 ? `${busy} 执行中` : `${online} 在线`
  return (
    <section aria-label="执行 Agent">
      <SectionHeader
        id="lz-sb-agents"
        label="执行 Agent"
        count={agents.length}
        summary={summary}
        title={`${agents.length} 个执行 Agent，${online} 个在线${busy > 0 ? `，${busy} 个执行中` : ''}`}
        open={open}
        onToggle={toggle}
      />
      {open && (
        <ul id="lz-sb-agents" className="flex flex-col gap-px">
          {agents.length === 0 && (
            <li>
              <button type="button" onClick={() => useUi.getState().openSettings('agents')} className="press flex h-[34px] w-full items-center rounded-[10px] pl-[22px] text-left text-[12px] text-ink-secondary hover:bg-hover hover:text-ink">
                还没有执行 Agent，去添加
              </button>
            </li>
          )}
          {rows.map(({ a, row }) => (
            <li key={a.id}>
              <button
                type="button"
                onClick={() => useUi.getState().openSettings('agents')}
                title={`${row.title}\n点击打开执行 Agent 设置`}
                className="press flex h-[34px] w-full min-w-0 items-center gap-2 rounded-[10px] pr-2 pl-[22px] text-left hover:bg-hover"
              >
                <BrandLogo brand={brandForAgent(a)} px={20} />
                <span className={cn('min-w-0 truncate text-[14px] font-medium', a.enabled ? 'text-ink' : 'font-normal text-ink-secondary')}>{a.name}</span>
                <span className="min-w-0 shrink truncate text-[12px] text-ink-secondary">{DRIVER_SHORT[a.driver]}</span>
                <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
                  <StatusDot status={row.conn} pulse={row.conn === 'busy'} className="size-[7px]" />
                  <span className={cn('text-[12px] font-medium tabular-nums', ROW_INK[row.conn])}>{row.text}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** 行尾状态文字颜色（只用现有 token） */
const ROW_INK: Record<ConnectionStatus, string> = {
  online: 'text-status-online-ink',
  busy: 'text-status-busy-ink',
  attention: 'text-status-attention-ink',
  error: 'text-status-error-ink',
  offline: 'text-ink-secondary'
}

/* ------------------------------------------------------------------ 会话列表 */

function ConversationRow({ c, active, pinned, onDelete }: { c: LzConversation; active: boolean; pinned: boolean; onDelete: (c: LzConversation) => void }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(c.title)
  const commit = () => {
    setEditing(false)
    if (draft.trim() && draft.trim() !== c.title) void useChat.getState().rename(c.id, draft)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit()
    if (e.key === 'Escape') {
      setDraft(c.title)
      setEditing(false)
    }
  }
  return (
    <li className={cn('group/conv flex min-h-[34px] items-center gap-1 rounded-[10px] pr-1 transition-colors', active ? 'bg-active' : 'hover:bg-hover')}>
      {editing ? (
        <input
          autoFocus
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={onKey}
          aria-label="会话名称"
          className="m-1 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-1.5 py-0.5 text-[13px] text-ink outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            useUi.getState().closeSettings()
            void useChat.getState().select(c.id)
          }}
          onDoubleClick={() => {
            setDraft(c.title)
            setEditing(true)
          }}
          title={c.title || '新会话'}
          className="press flex min-h-[34px] min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-2 text-left"
        >
          {pinned && <Pin aria-label="已置顶" className="size-3 shrink-0 text-ink-secondary" />}
          <span className={cn('min-w-0 flex-1 truncate text-[13px] leading-5', active ? 'font-medium text-ink' : 'text-ink-secondary')}>{c.title || '新会话'}</span>
          <span className="shrink-0 pr-1 text-[12px] text-ink-secondary tabular-nums group-hover/conv:hidden">{formatRelative(c.updatedAt)}</span>
        </button>
      )}
      {!editing && (
        <Menu>
          <MenuTrigger asChild>
            <button
              type="button"
              aria-label={`${c.title} 更多操作`}
              className="press-icon hidden size-6 shrink-0 place-items-center rounded-md text-ink-muted group-hover/conv:grid hover:bg-hover hover:text-ink data-[state=open]:grid"
            >
              <MoreHorizontal className="size-3.5" />
            </button>
          </MenuTrigger>
          <MenuContent align="end" className="min-w-40">
            <MenuItem
              onSelect={() => {
                setDraft(c.title)
                setEditing(true)
              }}
            >
              <Pencil /> 重命名
            </MenuItem>
            <MenuItem onSelect={() => useChat.getState().togglePin(c.id)}>
              {pinned ? <PinOff /> : <Pin />} {pinned ? '取消置顶' : '置顶'}
            </MenuItem>
            <MenuSeparator />
            <MenuItem danger onSelect={() => onDelete(c)}>
              <Trash2 /> 删除会话
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </li>
  )
}

/** 展开过的日期（本次运行内记住；重启后恢复默认折叠） */
const openDays = new Set<string>()

/** 「今天」组展开状态：默认展开，存 localStorage（重启后保持）；新会话 / 新消息不会自动展开 */
const TODAY_OPEN_KEY = 'lizhi.sidebar.todayOpen'
function readTodayOpen(): boolean {
  try {
    return parseTodayOpen(localStorage.getItem(TODAY_OPEN_KEY))
  } catch {
    return true
  }
}
function writeTodayOpen(open: boolean): void {
  try {
    localStorage.setItem(TODAY_OPEN_KEY, open ? '1' : '0')
  } catch {
    /* 存不下就只在本次运行内记住 */
  }
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // 过了零点自动刷新：今天的会话收进「昨天」
    const t = setTimeout(() => setNow(Date.now()), msToMidnight(now))
    return () => clearTimeout(t)
  }, [now])
  return now
}

function ConversationList({ query }: { query: string }) {
  const conversations = useChat((s) => s.conversations)
  const pinned = useChat((s) => s.pinned)
  const activeId = useChat((s) => s.activeId)
  const view = useUi((s) => s.view)
  const now = useNow()
  const [deleting, setDeleting] = useState<LzConversation | null>(null)
  const [, bump] = useState(0)
  const isPinned = (c: LzConversation) => pinned.includes(c.id) || Boolean(c.pinned)
  const q = query.trim().toLowerCase()
  const list = useMemo(() => {
    const sorted = sortConversations(conversations, pinned)
    return q ? sorted.filter((c) => c.title.toLowerCase().includes(q)) : sorted
  }, [conversations, pinned, q])
  const grouped = useMemo(() => groupByDay(list, (c) => pinned.includes(c.id) || Boolean(c.pinned), now), [list, pinned, now])
  const activeDay = grouped.days.find((d) => d.items.some((c) => c.id === activeId))?.key
  // 正在看的会话所在那天默认展开（用「!日期」记住用户手动收起）
  const dayOpen = (key: string) => !!q || (key === activeDay ? !openDays.has(`!${key}`) : openDays.has(key))
  const toggleDay = (key: string) => {
    const k = key === activeDay ? `!${key}` : key
    if (openDays.has(k)) openDays.delete(k)
    else openDays.add(k)
    bump((n) => n + 1)
  }
  const [todayOpenRaw, setTodayOpenRaw] = useState(readTodayOpen)
  const todayOpen = !!q || todayOpenRaw
  const setTodayOpen = (v: boolean) => {
    setTodayOpenRaw(v)
    writeTodayOpen(v)
  }
  const anyClosed = (grouped.today.length > 0 && !todayOpen) || grouped.days.some((d) => !dayOpen(d.key))
  // 「全部折叠 / 展开」包含「今天」；「置顶」不折叠
  const setAll = (open: boolean) => {
    openDays.clear()
    if (open) for (const d of grouped.days) openDays.add(d.key)
    else if (activeDay) openDays.add(`!${activeDay}`)
    if (grouped.today.length > 0) setTodayOpen(open)
    bump((n) => n + 1)
  }
  const row = (c: LzConversation) => <ConversationRow key={c.id} c={c} active={view === 'chat' && c.id === activeId} pinned={isPinned(c)} onDelete={setDeleting} />
  const [open, toggleOpen] = useSectionOpen('convs')
  /** 日期组标题：14px 半粗、比会话条目深一级；上方多留一点白 */
  const dayHead = (key: string, label: string, count: number, dOpen: boolean, onToggle: () => void) => (
    <button
      type="button"
      aria-expanded={dOpen}
      aria-label={`${dOpen ? '折叠' : '展开'} ${label}（${count} 个会话）`}
      onClick={onToggle}
      data-day={key}
      className="press mt-1.5 flex h-7 items-center gap-1 rounded-lg pr-2 pl-2 text-left text-ink hover:bg-hover"
    >
      <span className="min-w-0 flex-1 truncate text-[14px] leading-5 font-semibold">{label}</span>
      <span className="shrink-0 text-[12px] text-ink-secondary tabular-nums">{count}</span>
      <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-ink-secondary transition-transform duration-150', dOpen && 'rotate-90')} />
    </button>
  )

  return (
    <section aria-label="会话">
      <SectionHeader id="lz-sb-convs" label="会话" count={conversations.length} summary={`今天 ${grouped.today.length}`} title={`${conversations.length} 个会话，今天 ${grouped.today.length} 个`} open={open || !!q} onToggle={toggleOpen}>
        {(open || !!q) && grouped.days.length + (grouped.today.length > 0 ? 1 : 0) > 0 && !q && (
          <button
            type="button"
            title={anyClosed ? '全部展开' : '全部折叠'}
            aria-label={anyClosed ? '全部展开日期' : '全部折叠日期'}
            onClick={() => setAll(anyClosed)}
            className="press-icon grid size-7 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-hover hover:text-ink"
          >
            {anyClosed ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}
          </button>
        )}
      </SectionHeader>
      {(open || !!q) && (
        <ul id="lz-sb-convs" className="flex flex-col gap-px">
          {grouped.pinned.length > 0 && (
            <li className="flex flex-col gap-px">
              {/* 置顶不折叠、始终展开 */}
              <div className="mt-1.5 flex h-7 items-center gap-1 pr-2 pl-2 text-ink">
                <span className="min-w-0 flex-1 truncate text-[14px] leading-5 font-semibold">置顶</span>
                <span className="shrink-0 text-[12px] text-ink-secondary tabular-nums">{grouped.pinned.length}</span>
              </div>
              <ul className="flex flex-col gap-px">{grouped.pinned.map(row)}</ul>
            </li>
          )}
          {grouped.today.length > 0 && (
            <li className="flex flex-col gap-px">
              {dayHead('today', '今天', grouped.today.length, todayOpen, () => setTodayOpen(!todayOpenRaw))}
              {todayOpen && <ul className="flex flex-col gap-px">{grouped.today.map(row)}</ul>}
            </li>
          )}
          {grouped.days.map((d) => {
            const dOpen = dayOpen(d.key)
            return (
              <li key={d.key} className="flex flex-col gap-px">
                {dayHead(d.key, d.label, d.items.length, dOpen, () => toggleDay(d.key))}
                {dOpen && <ul className="flex flex-col gap-px">{d.items.map(row)}</ul>}
              </li>
            )
          })}
          {list.length === 0 && <li className="px-2 py-2 text-[12px] text-ink-secondary">{query ? '没有匹配的会话' : '还没有会话'}</li>}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(deleting)}
        title="删除会话？"
        description={`「${deleting?.title ?? ''}」的全部消息将被删除，无法恢复。网页 AI 原网页里的对话不受影响。`}
        confirmText="删除"
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          const c = deleting
          setDeleting(null)
          if (c) void useChat.getState().remove(c.id)
        }}
      />
    </section>
  )
}

/* ------------------------------------------------------------------ 侧栏 */

/** 侧栏外壳：宽度（可拖动调节，收起时 68px）+ 拖动条；内容在 SidebarBody，拖动时不重渲染 */
export function Sidebar() {
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const layout = usePanelLayout()
  const [dragging, setDragging] = useState(false)
  return (
    <aside
      style={{ width: layout.sidebar }}
      className={cn('relative flex h-full shrink-0 flex-col bg-canvas', !dragging && 'transition-[width] duration-200')}
    >
      <SidebarBody />
      {!collapsed && (
        <ResizeHandle
          side="right"
          label="调整侧栏宽度"
          value={layout.sidebar}
          range={layout.sidebarRange}
          defaultValue={SIDEBAR_WIDTH.default}
          onChange={(w) => useUi.getState().setPanelWidth('sidebar', w)}
          onCommit={() => useUi.getState().persistWidths()}
          onDragging={setDragging}
        />
      )}
    </aside>
  )
}

const SidebarBody = memo(function SidebarBody() {
  const collapsed = useUi((s) => s.sidebarCollapsed)
  const toggleSidebar = useUi((s) => s.toggleSidebar)
  const view = useUi((s) => s.view)
  const [query, setQuery] = useState('')
  const isMac = window.lizhiHost?.platform === 'darwin' || navigator.userAgent.includes('Mac')
  const newChat = () => {
    useUi.getState().closeSettings()
    void useChat.getState().create()
  }

  return (
    <>
      {/* 顶栏：红绿灯同一行，整行可拖动（按钮除外） */}
      <header className={cn('drag-region flex h-[52px] shrink-0 items-center gap-1 pr-2.5', collapsed ? 'justify-center px-2' : isMac ? 'pl-[84px]' : 'pl-3')}>
        {!collapsed && <Brand />}
        {!collapsed && <span className="flex-1" />}
        <IconButton size="sm" label={collapsed ? '展开侧栏' : '收起侧栏'} onClick={toggleSidebar} className={cn(collapsed && isMac && 'mt-6')}>
          <PanelLeft />
        </IconButton>
      </header>

      {collapsed ? (
        <div className="flex min-h-0 flex-1 flex-col items-center px-2 pt-6">
          <CompactBrand />
          <IconButton label="新对话" className="mt-2" onClick={newChat}>
            <Plus />
          </IconButton>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-col gap-2 px-3 pt-1">
            <button
              type="button"
              onClick={newChat}
              className="no-drag press flex h-9 items-center gap-2 rounded-full border-[0.5px] border-line-strong bg-surface pr-2.5 pl-3.5 text-[14px] font-medium text-ink shadow-soft hover:bg-surface hover:shadow-float"
            >
              <Plus aria-hidden className="size-4" /> 新对话
            </button>
            <div className="no-drag relative">
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-secondary" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
                placeholder="搜索会话…"
                aria-label="搜索会话"
                className="h-9 w-full rounded-full border border-line-strong bg-surface pr-8 pl-9 text-[14px] text-ink outline-none placeholder:text-ink-secondary focus-visible:ring-2 focus-visible:ring-status-online focus-visible:ring-offset-1 [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button type="button" aria-label="清空搜索" onClick={() => setQuery('')} className="press-icon absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-full text-ink-secondary hover:bg-hover hover:text-ink">
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="no-drag min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pt-3.5 pb-2">
            <div className="flex flex-col gap-2">
              <AccountsSection />
              <AgentsSection />
              <ConversationList query={query} />
            </div>
          </div>
        </>
      )}

      <footer className={cn('flex shrink-0 items-center gap-2 border-t border-line p-1.5', collapsed && 'flex-col')}>
        <button
          type="button"
          onClick={() => (view === 'settings' ? useUi.getState().closeSettings() : useUi.getState().openSettings())}
          title="设置"
          aria-label={collapsed ? '设置' : undefined}
          className={cn(
            'no-drag press flex h-9 min-w-0 items-center gap-2.5 rounded-[10px] px-2 text-left transition-colors',
            collapsed ? 'justify-center' : 'flex-1',
            view === 'settings' ? 'bg-active' : 'hover:bg-hover'
          )}
        >
          <Settings aria-hidden className="size-4 shrink-0 text-ink-secondary" />
          {!collapsed && <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">设置</span>}
        </button>
      </footer>
    </>
  )
})
