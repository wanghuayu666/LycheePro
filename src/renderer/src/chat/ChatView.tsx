/**
 * 中栏：顶部状态胶囊 / 会话标题胶囊 / 刷新·筛选·任务中心开关；消息流（自动滚动，上翻暂停）；
 * 「查看原网页」时把该账号原网页显示在中栏；底部输入区。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowLeft, Check, ExternalLink, Home, ListFilter, MessagesSquare, RefreshCw, RotateCw, Upload } from 'lucide-react'
import { PLATFORM_LABEL, type LzMessage } from '@shared/types'
import { lz } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { isLive, useAccounts, useAgents, useChat, useTasks, useUi } from '@/store/stores'
import { BrandLogo } from '@/ui/BrandLogo'
import { IconButton } from '@/ui/IconButton'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '@/ui/Menu'
import { NativeView } from '@/ui/NativeView'
import { StatusBadge, StatusDot, type ConnectionStatus } from '@/ui/Status'
import { Composer, type ComposerHandle } from './Composer'
import { accountConn, accountStatusText, accountTitle, accountWho } from './logic'
import { MessageRow } from './MessageRow'
import { readyBadge } from './readyBadge'
import { RiskBanner } from './RiskBanner'

const EMPTY: LzMessage[] = []

function Header({ filter, setFilter, participants }: { filter: string | null; setFilter: (v: string | null) => void; participants: string[] }) {
  const accounts = useAccounts((s) => s.accounts)
  const agents = useAgents((s) => s.agents)
  const agentStatus = useAgents((s) => s.status)
  const conv = useChat((s) => s.conversations.find((c) => c.id === s.activeId))
  const running = useTasks((s) => Object.values(s.tasks).filter((t) => t.status === 'running' || t.status === 'queued').length)
  const [spinning, setSpinning] = useState(false)
  const route = useChat((s) => s.route)
  const nativeId = useUi((s) => (s.view === 'chat' ? s.nativeAccountId : null))
  const lastReplyAccountId = useChat((s) => {
    const list = s.messages[s.activeId ?? ''] ?? EMPTY
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.role === 'assistant' && list[i]!.accountId) return list[i]!.accountId
    return undefined
  })

  // 就绪判定与路由 availability 同等规则：热 / 暖 / 冷（休眠）/ 唤醒中都算可用，全部不可用才「未就绪」
  const rb = readyBadge(accounts)
  const ready = rb.usable
  const onlineAgents = agents.filter((a) => a.enabled && agentStatus[a.id]?.online).length
  const badge: { st: ConnectionStatus; label: string } = !lz()
    ? { st: 'offline', label: '浏览器预览' }
    : rb.kind === 'none'
      ? { st: 'offline', label: rb.label }
      : rb.kind === 'unready'
        ? { st: 'attention', label: rb.label }
        : { st: 'online', label: rb.label }

  const refresh = async () => {
    setSpinning(true)
    const chat = useChat.getState()
    await Promise.allSettled([useAccounts.getState().load(), useAgents.getState().load(), useTasks.getState().load(chat.activeId ?? undefined), chat.activeId ? chat.select(chat.activeId) : chat.loadConversations()])
    setSpinning(false)
  }

  // 对话|原网页：作用于本会话当前的网页 AI 账号（指定账号时用它，否则用最近一条回复的账号）
  const nativeAcc = (route.kind === 'account' ? accounts.find((a) => a.id === route.accountId) : undefined) ?? (lastReplyAccountId ? accounts.find((a) => a.id === lastReplyAccountId) : undefined)
  const nativeOpen = Boolean(nativeAcc && nativeId === nativeAcc.id)
  const accLabel = nativeAcc ? accountTitle(nativeAcc, accounts) : ''
  const segDisabled = !nativeAcc || !nativeAcc.enabled
  const setNative = (on: boolean) => {
    if (!nativeAcc || on === nativeOpen) return
    if (!on) return useUi.getState().showNative(null)
    useUi.getState().closeSettings()
    useUi.getState().showNative(nativeAcc.id)
  }
  const segTip = (what: string) => (nativeAcc ? (nativeAcc.enabled ? `${what}：${accLabel}` : `${accLabel} 已停用`) : '本会话还没有网页 AI 账号')
  const reasonLines = rb.reasons.map((r) => {
    const a = accounts.find((x) => x.id === r.id)
    return `${a ? accountTitle(a, accounts) : r.id}：${r.reason}`
  })
  const statusTip = `荔枝Pro · ${badge.label}\n${accounts.length} 个账号，${ready} 个可用 · ${onlineAgents} 个执行 Agent 在线${running > 0 ? `\n${running} 个任务进行中` : ''}${reasonLines.length ? `\n${reasonLines.join('\n')}` : ''}`

  return (
    <header className="drag-region flex h-[52px] shrink-0 items-center gap-3 border-b border-line pr-4 pl-6">
      <h1 title={conv?.title || '荔枝Pro'} className="min-w-0 max-w-[24em] flex-[0_1_auto] truncate text-[14px] leading-5 font-semibold text-ink">
        {conv?.title || '荔枝Pro'}
      </h1>
      {running > 0 && <span className="no-drag hidden shrink-0 text-[12px] shimmer-text xl:inline">{running} 个任务进行中…</span>}

      <div className="no-drag ml-auto flex shrink-0 items-center gap-1">
        <div
          role="group"
          aria-label={nativeAcc ? `${accLabel} 显示方式` : '显示方式'}
          className={cn('relative mr-2 inline-flex h-6 overflow-hidden rounded-full bg-ink/16 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-status-online has-[:focus-visible]:ring-offset-2', segDisabled && 'opacity-40')}
        >
          {([['对话', false], ['原网页', true]] as const).map(([label, on]) => {
            const pressed = !segDisabled && nativeOpen === on
            return (
              <button
                key={label}
                type="button"
                aria-pressed={pressed}
                disabled={segDisabled}
                title={segTip(on ? '原网页' : '对话视图')}
                onClick={() => setNative(on)}
                className={cn(
                  'press inline-flex h-full min-w-[52px] items-center justify-center px-2.5 text-[13px] leading-none whitespace-nowrap outline-none disabled:pointer-events-none',
                  pressed ? 'bg-status-online font-semibold text-white' : 'font-medium text-ink-secondary hover:bg-hover hover:text-ink'
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
        <span title={statusTip} className="mr-2 inline-flex">
          <StatusBadge status={badge.st} label={badge.label} className="h-6 pr-2.5 pl-2 text-[12px] font-medium" />
        </span>
        <IconButton label="刷新" onClick={() => void refresh()}>
          <RefreshCw className={cn(spinning && 'animate-spin')} />
        </IconButton>
        <Menu>
          <MenuTrigger asChild>
            <IconButton label="筛选消息" active={filter !== null}>
              <ListFilter />
            </IconButton>
          </MenuTrigger>
          <MenuContent align="end" className="w-64">
            <MenuLabel>只看某个网页 AI 的回复</MenuLabel>
            <MenuItem onSelect={() => setFilter(null)}>
              <span className="flex-1">全部消息</span>
              {filter === null && <Check className="text-status-online-ink" />}
            </MenuItem>
            {participants.length > 0 && <MenuSeparator />}
            {participants.map((id) => {
              const a = accounts.find((x) => x.id === id)
              return (
                <MenuItem key={id} onSelect={() => setFilter(id)}>
                  {a ? <BrandLogo brand={a.platform} px={18} /> : null}
                  <span className="min-w-0 flex-1 truncate">{a ? accountTitle(a, accounts) : '已删除账号'}</span>
                  {filter === id && <Check className="text-status-online-ink" />}
                </MenuItem>
              )
            })}
          </MenuContent>
        </Menu>
      </div>
    </header>
  )
}

/** 原网页叠加层：整块覆盖对话区（含输入框），显示该节点的真实网页（同一个后台页面，已登录、同一条对话） */
function NativePane({ accountId }: { accountId: string }) {
  const account = useAccounts((s) => s.accounts.find((a) => a.id === accountId))
  const askedUrl = useUi((s) => s.nativeUrl)
  const lastUrl = useChat((s) => {
    const list = s.messages[s.activeId ?? ''] ?? EMPTY
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.accountId === accountId && list[i]!.nativeUrl) return list[i]!.nativeUrl
    return undefined
  })
  const target = askedUrl ?? lastUrl
  const status = account?.status
  const [flash, setFlash] = useState<string | null>(null)
  const prevStatus = useRef(status)

  // 打开时跳到同一条对话（主进程只接受本平台地址；正在生成时不跳）
  useEffect(() => {
    if (target) void lz()?.accounts.nav(accountId, 'url', target).catch(() => undefined)
  }, [accountId, target])

  // 未登录 → 已登录：短暂提示
  useEffect(() => {
    if (prevStatus.current === 'needs_login' && status && status !== 'needs_login' && account?.identity) {
      setFlash(`已登录 ${account.identity}`)
      const t = setTimeout(() => setFlash(null), 4000)
      prevStatus.current = status
      return () => clearTimeout(t)
    }
    prevStatus.current = status
    return undefined
  }, [status, account?.identity])

  const nav = (action: 'back' | 'forward' | 'reload' | 'home') => void lz()?.accounts.nav(accountId, action).catch(() => undefined)
  const conn = account ? accountConn(account) : 'offline'
  return (
    <div className="absolute inset-x-0 top-[52px] bottom-0 z-30 flex min-h-0 flex-col bg-main animate-veil-in" aria-label="原网页">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-3">
        {account && <BrandLogo brand={account.platform} px={22} />}
        <span className="ml-1 flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
          <span className="shrink-0 text-[13.5px] font-medium text-ink">{account ? PLATFORM_LABEL[account.platform] : '账号已删除'}</span>
          {account && (
            <span className={cn('min-w-0 truncate text-[12.5px]', account.status === 'needs_login' ? 'text-status-attention-ink' : 'text-ink-secondary')}>
              {account.status === 'needs_login' ? '未登录 · 在下面的页面里登录' : `${accountWho(account)} · ${accountStatusText(account)}`}
            </span>
          )}
          {flash && <span className="shrink-0 rounded-full bg-status-online/15 px-2 py-0.5 text-[12px] font-medium text-status-online-ink">{flash}</span>}
        </span>
        <StatusDot status={conn} className="mr-1 size-2" />
        <IconButton size="sm" label="后退" onClick={() => nav('back')}>
          <ArrowLeft />
        </IconButton>
        <IconButton size="sm" label="刷新" onClick={() => nav('reload')}>
          <RotateCw />
        </IconButton>
        <IconButton size="sm" label="回首页" onClick={() => nav('home')}>
          <Home />
        </IconButton>
        {target && (
          <IconButton size="sm" label="在浏览器中打开" onClick={() => void lz()?.app.openExternal(target)}>
            <ExternalLink />
          </IconButton>
        )}
        <button
          type="button"
          onClick={() => useUi.getState().showNative(null)}
          className="press ml-1 inline-flex h-7 items-center gap-1 rounded-full border-[0.5px] border-line-strong bg-surface px-2.5 text-[12.5px] font-medium text-ink hover:bg-hover"
        >
          <MessagesSquare className="size-3.5" /> 回到对话
        </button>
      </div>
      {account ? <NativeView key={accountId} accountId={accountId} className="min-h-0 flex-1 rounded-none border-0" /> : <div className="flex-1" />}
    </div>
  )
}

function EmptyState() {
  const accounts = useAccounts((s) => s.accounts)
  return (
    <div className="flex min-h-0 flex-1 animate-veil-in flex-col items-center justify-center gap-4 px-8 pb-6 text-center">
      <BrandLogo brand="app" px={56} />
      <h2 className="text-[17px] leading-6 font-medium tracking-tight text-ink">荔枝Pro</h2>
      <p className="max-w-md text-[13px] leading-5 text-ink-secondary">
        多个网页 AI 账号一起响应你的需求；多Agent同时执行落地，让网页端AI也能干活写代码。输入 @ 点名某个 AI，/ 查看命令。
      </p>
      {accounts.length === 0 && (
        <button type="button" onClick={() => useUi.getState().openSettings('accounts')} className="press h-9 rounded-full bg-status-online px-4 text-[14px] font-semibold text-white hover:brightness-95">
          添加网页 AI 账号
        </button>
      )}
    </div>
  )
}

export function ChatView() {
  const activeId = useChat((s) => s.activeId)
  const messages = useChat((s) => s.messages[s.activeId ?? ''] ?? EMPTY)
  const loading = useChat((s) => s.loadingConversation === s.activeId && !(s.activeId && s.messages[s.activeId]))
  const nativeId = useUi((s) => s.nativeAccountId)
  const [filter, setFilter] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const composer = useRef<ComposerHandle | null>(null)
  const dragDepth = useRef(0)

  useEffect(() => {
    setFilter(null)
    follow.current = true
    setAtBottom(true)
  }, [activeId])

  const participants = useMemo(() => Array.from(new Set(messages.filter((m) => m.role === 'assistant' && m.accountId).map((m) => m.accountId!))), [messages])
  const visible = useMemo(() => {
    if (!filter) return messages
    // 保留被筛选账号的回复及其前一条用户消息
    const out: LzMessage[] = []
    messages.forEach((m, i) => {
      if (m.role === 'assistant' && m.accountId === filter) {
        const prev = messages[i - 1]
        if (prev?.role === 'user' && out[out.length - 1] !== prev) out.push(prev)
        out.push(m)
      }
    })
    return out
  }, [messages, filter])

  // 跟随最新消息：流式内容变化时滚到底（用户上翻时暂停）
  const tail = visible[visible.length - 1]
  const tailKey = tail ? `${tail.id}:${tail.updatedAt}:${tail.blocks.length}:${tail.status}` : ''
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && follow.current) el.scrollTop = el.scrollHeight
  }, [visible.length, tailKey, nativeId])

  // 内容异步变高（图片加载、图表渲染）时也保持贴底
  useEffect(() => {
    const el = scrollRef.current
    const inner = el?.firstElementChild
    if (!el || !inner) return
    const ro = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [activeId, nativeId, visible.length === 0])

  const live = messages.some((m) => m.role === 'assistant' && isLive(m))

  const onDrag = {
    onDragEnter: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      dragDepth.current++
      setDragging(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: () => {
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop: (e: DragEvent) => {
      dragDepth.current = 0
      setDragging(false)
      const files = Array.from(e.dataTransfer.files)
      if (!files.length) return
      e.preventDefault()
      composer.current?.addFiles(files)
    }
  }

  return (
    <section className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-main" {...onDrag}>
      <Header filter={filter} setFilter={setFilter} participants={participants} />
      <RiskBanner />

      {visible.length === 0 && !loading ? (
        filter ? <p className="flex-1 pt-16 text-center text-[13px] text-ink-secondary">这个网页 AI 在本会话里还没有回复</p> : <EmptyState />
      ) : (
        <div className="relative min-h-0 flex-1">
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const v = e.currentTarget
              const near = v.scrollHeight - v.scrollTop - v.clientHeight < 120
              follow.current = near
              setAtBottom(near)
            }}
            className="h-full overflow-y-auto px-6 py-5"
          >
              <div className="flex flex-col gap-6 pb-2">
                {visible.map((m) => (
                  <MessageRow key={m.id} m={m} />
                ))}
              </div>
          </div>
          {!atBottom && (
            <button
              type="button"
              onClick={() => {
                const el = scrollRef.current
                if (!el) return
                follow.current = true
                setAtBottom(true)
                el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
              }}
              className={cn('press absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border-[0.5px] border-line-strong bg-main px-3 py-1.5 text-[12px] text-ink-secondary shadow-float hover:text-ink', live && 'text-status-online-ink')}
            >
              <ArrowDown className="size-3.5" /> {live ? '有新回复' : '回到底部'}
            </button>
          )}
        </div>
      )}

      <Composer registerHandle={(h) => (composer.current = h)} />

      {nativeId && <NativePane accountId={nativeId} />}

      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-40 grid place-items-center rounded-3xl border-2 border-dashed border-status-online bg-status-online/5 animate-fade-in">
          <span className="inline-flex items-center gap-2 text-[14px] font-medium text-status-online-ink">
            <Upload className="size-4" /> 松开即可添加附件
          </span>
        </div>
      )}
    </section>
  )
}
