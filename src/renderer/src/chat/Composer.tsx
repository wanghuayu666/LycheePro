/**
 * 输入区：网页 AI / 执行 Agent 选择胶囊、@点名、/命令、附件（选择 / 拖拽 / 粘贴）、发送与停止、「将发送给」说明。
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type CSSProperties, type KeyboardEvent } from 'react'
import { ArrowUp, AtSign, FileText, Paperclip, Slash, Square, X } from 'lucide-react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { GROUP_MODE_LABEL, GROUP_MODE_SHORT, allAccountsOrdered, groupAccounts, sanitizeGroups } from '@shared/groups'
import type { AccountGroup, Platform } from '@shared/types'
import { multiAgents } from '../../../shared/multi'
import { lz } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { errorText } from '@/lib/format'
import { isLive, useAccounts, useAgents, useChat, useSettings, type Attachment } from '@/store/stores'
import { BrandLogo, brandForAgent } from '@/ui/BrandLogo'
import { IconButton } from '@/ui/IconButton'
import { MENU_SURFACE } from '@/ui/Menu'
import { StatusDot } from '@/ui/Status'
import {
  ACCOUNT_IDLE_TEXT,
  accountConn,
  accountName,
  accountTitle,
  agentConn,
  describePlan,
  exactSlash,
  guessMime,
  accountBlockedReason,
  mentionCandidates,
  slashCandidates,
  trailingMention,
  type SlashCommand
} from './logic'
import { MemberDropup, type DropupOption } from './MemberDropup'
import { caretCoordinates, placeAtButton, placeAtCaret } from './caret'

const MAX_HEIGHT = 200
/** @ / 菜单宽度（w-80） */
const MENU_WIDTH = 320

/** @ / 菜单从哪里打开：点 @ 按钮 / 点 / 按钮 / 打字触发 */
type MenuSource = 'button-at' | 'button-slash' | 'typed'
/** 菜单相对输入框容器的位置 */
type MenuPos = { side: 'right'; right: number; bottom: number } | { side: 'left'; left: number; bottom: number }

/** 外部（拖拽到对话区）添加附件用 */
const EMPTY_GROUPS: AccountGroup[] = []

export interface ComposerHandle {
  addFiles(files: File[]): void
}

export function Composer({ registerHandle }: { registerHandle?: (h: ComposerHandle) => void }) {
  const accounts = useAccounts((s) => s.accounts)
  const agents = useAgents((s) => s.agents)
  const agentStatus = useAgents((s) => s.status)
  const route = useChat((s) => s.route)
  const agentTarget = useChat((s) => s.agent)
  const sending = useChat((s) => s.sending)
  const sendError = useChat((s) => s.sendError)
  const activeId = useChat((s) => s.activeId)
  const live = useChat((s) => (s.messages[s.activeId ?? ''] ?? []).some((m) => m.role === 'assistant' && isLive(m)))
  const directDispatch = useSettings((s) => s.settings.directDispatch)
  const rawGroups = useSettings((s) => s.settings.accountGroups ?? EMPTY_GROUPS)

  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [localError, setLocalError] = useState<string | null>(null)
  const [cursor, setCursor] = useState(0)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const atBtnRef = useRef<HTMLButtonElement>(null)
  const slashBtnRef = useRef<HTMLButtonElement>(null)
  const [menuSource, setMenuSource] = useState<MenuSource>('typed')
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null)
  // 按 Esc 关菜单时记下当时的文字；文字一变就失效（菜单可再次出现）
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const listId = useId()
  const optionId = (i: number) => `${listId}-opt-${i}`

  const resize = useCallback(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
  }, [])
  useLayoutEffect(() => resize(), [text, resize])

  /* ---------------------------------------------------------- 附件 */

  const addFiles = useCallback((files: File[]) => {
    const host = window.lizhiHost
    const next: Attachment[] = []
    let missing = 0
    for (const f of files) {
      const path = host?.pathForFile(f) ?? ''
      if (!path) {
        missing++
        continue
      }
      next.push({ path, name: f.name, mime: f.type || guessMime(f.name) })
    }
    if (next.length) setAttachments((prev) => [...prev, ...next.filter((n) => !prev.some((p) => p.path === n.path))])
    setLocalError(missing ? '剪贴板里的图片没有本机文件路径，请用附件按钮选择或直接拖入文件' : null)
  }, [])

  const registered = useRef(false)
  if (registerHandle && !registered.current) {
    registered.current = true
    registerHandle({ addFiles })
  }

  const pickFiles = async () => {
    const api = lz()
    if (!api) return
    try {
      const files = await api.chat.pickFiles()
      if (files.length) setAttachments((prev) => [...prev, ...files.filter((n) => !prev.some((p) => p.path === n.path))])
    } catch (err) {
      setLocalError(errorText(err))
    }
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length === 0) return
    e.preventDefault()
    addFiles(files)
  }

  /* ---------------------------------------------------------- 选择器 */

  const groups = useMemo(() => sanitizeGroups(rawGroups), [rawGroups])
  const enabledAccounts = accounts.filter((a) => a.enabled)
  const readyCount = enabledAccounts.filter((a) => !accountBlockedReason(a)).length
  // 平台组：组里可用账号数
  const groupMembers = (g: AccountGroup) => groupAccounts(g, accounts)
  const groupReady = (g: AccountGroup): number => groupMembers(g).filter((a) => !accountBlockedReason(a)).length
  const webOptions: DropupOption[] = [
    { key: 'auto', brand: 'app', section: '全部账号', label: '自动轮询', hint: `按会话在全部账号里轮流 · ${readyCount} 可用`, status: readyCount > 0 ? 'online' : 'attention' },
    {
      key: 'all',
      brand: 'app',
      section: '全部账号',
      label: '同时对话',
      hint: `全部可用账号各答一份 · ${readyCount} 个`,
      status: readyCount > 0 ? 'online' : 'attention',
      disabled: readyCount === 0 && route.kind !== 'all'
    }
  ]
  for (const g of groups) {
    const n = groupReady(g)
    const total = groupMembers(g).length
    webOptions.push({
      key: `group:${g.id}`,
      brand: g.id as Platform,
      section: '平台组',
      label: `${g.name} 组`,
      hint: `${GROUP_MODE_SHORT[g.mode]} · ${n}/${total} 可用`,
      status: n > 0 ? 'online' : total ? 'attention' : undefined,
      disabled: n === 0 && !(route.kind === 'group' && route.groupId === g.id)
    })
  }
  for (const a of allAccountsOrdered(groups, enabledAccounts)) {
    const blocked = accountBlockedReason(a)
    webOptions.push({
      key: a.id,
      brand: a.platform,
      section: '单个账号',
      label: accountName(a, accounts),
      short: accountName(a, accounts),
      hint: a.identity ? (blocked ? `${a.identity} · ${blocked}` : a.identity) : (blocked ?? '还没登录'),
      status: accountConn(a),
      // 冷却中 / 需要登录 的账号不可选（到点恢复后自动变回可选）
      disabled: !!blocked && !(route.kind === 'account' && route.accountId === a.id)
    })
  }
  const routeAccount = route.kind === 'account' ? accounts.find((a) => a.id === route.accountId) : undefined
  const routeGroup = route.kind === 'group' ? groups.find((g) => g.id === route.groupId) : undefined
  const routeBlocked = routeAccount
    ? accountBlockedReason(routeAccount)
    : route.kind === 'group'
      ? !routeGroup
        ? '分组不存在'
        : groupReady(routeGroup) === 0
          ? '组里没有可用的账号'
          : null
      : route.kind === 'all' && readyCount === 0
        ? '没有可用的账号'
        : null
  const webKey = route.kind === 'account' ? route.accountId : route.kind === 'group' ? `group:${route.groupId}` : route.kind
  const defaultAgent = agents.find((a) => a.isDefault && a.enabled)
  const agentOptions: DropupOption[] = [
    { key: 'auto', brand: 'app', label: '自动派单', hint: defaultAgent ? `派给默认 Agent：${defaultAgent.name}` : '派给默认 Agent' },
    { key: 'none', brand: 'app', label: '停止派单', hint: '只和网页 AI 对话，不生成执行任务单' },
    ...agents
      .filter((a) => a.enabled)
      .map((a) => ({
        key: a.id,
        brand: brandForAgent(a),
        label: a.name,
        hint: a.driver === 'hermes-api' ? a.baseUrl || 'Hermes API' : agentStatus[a.id]?.text || 'ACP',
        status: agentConn(a, agentStatus[a.id])
      }))
  ]
  const agentKey = agentTarget.kind === 'agent' ? agentTarget.agentId : agentTarget.kind
  const isMulti = agentTarget.kind === 'multi'
  const enabledAgents = agents.filter((a) => a.enabled)
  const multiList = multiAgents(agents, agentTarget)
  const multiIds = new Set(multiList.map((a) => a.id))
  // 输入框里选中的具体 Agent 已被删除 / 停用：胶囊红点 + 输入框下方提示
  const pickedAgent = agentTarget.kind === 'agent' ? agents.find((a) => a.id === agentTarget.agentId) : undefined
  const agentProblem = agentTarget.kind !== 'agent' ? null : !pickedAgent ? '所选执行 Agent 已不存在，请重新选择' : !pickedAgent.enabled ? `所选执行 Agent「${pickedAgent.name}」已停用，请重新选择或在设置里启用` : null
  const agentOverride: DropupOption | undefined =
    agentTarget.kind === 'multi'
      ? { key: 'multi', brand: 'app', label: '多 Agent 并行', short: `${multiList.length} 个 Agent 并行`, hint: multiList.map((a) => a.name).join('、') }
      : agentProblem
        ? {
            key: agentKey,
            brand: pickedAgent ? brandForAgent(pickedAgent) : 'app',
            label: pickedAgent ? pickedAgent.name : '已不存在的 Agent',
            short: pickedAgent ? `${pickedAgent.name}（已停用）` : '已不存在',
            hint: agentProblem,
            status: 'error'
          }
        : undefined
  const direct = directDispatch && (agentTarget.kind === 'agent' || isMulti)
  const setMulti = (ids: string[]) => {
    // 勾满 = 存空数组（以后新启用的 Agent 自动加入）
    const norm = enabledAgents.every((a) => ids.includes(a.id)) ? [] : ids
    useChat.getState().setAgent({ kind: 'multi', agentIds: norm })
  }
  const toggleMultiAgent = (id: string) => {
    const next = multiIds.has(id) ? [...multiIds].filter((x) => x !== id) : [...multiIds, id]
    if (next.length < Math.min(2, enabledAgents.length)) return
    setMulti(next)
  }

  const plan = describePlan({ route, agent: agentTarget, direct, accounts, agents, groups })

  /* ---------------------------------------------------------- @ 与 / */

  const mention = trailingMention(text)
  const mentions = mention ? mentionCandidates(accounts, mention.query) : []
  const mentionGroups = mention ? groups.filter((g) => groupMembers(g).length > 0 && (!mention.query || g.name.toLowerCase().includes(mention.query) || g.id.includes(mention.query))) : []
  const slashes = slashCandidates(text)
  const mentionLen = mentionGroups.length + mentions.length
  const menuOpen = dismissedFor !== text && (mentionLen > 0 || slashes.length > 0)
  // 触发字符的位置：@ 的下标，或句首的 /
  const triggerIndex = mentionLen ? (mention?.start ?? 0) : 0

  // 菜单跟随触发点：按钮打开 → 按钮正上方右对齐；打字打开 → 光标所在行上方、左缘对齐触发字符
  const [layoutTick, setLayoutTick] = useState(0)
  useEffect(() => {
    if (!menuOpen) return
    const bump = () => setLayoutTick((n) => n + 1)
    window.addEventListener('resize', bump)
    return () => window.removeEventListener('resize', bump)
  }, [menuOpen])
  useLayoutEffect(() => {
    const box = boxRef.current
    if (!menuOpen || !box) {
      setMenuPos(null)
      return
    }
    const cRect = box.getBoundingClientRect()
    const btn = menuSource === 'button-at' ? atBtnRef.current : menuSource === 'button-slash' ? slashBtnRef.current : null
    if (btn) {
      setMenuPos({ side: 'right', ...placeAtButton(cRect, btn.getBoundingClientRect(), MENU_WIDTH) })
      return
    }
    const ta = taRef.current
    if (!ta) return
    const caret = caretCoordinates(ta, triggerIndex)
    setMenuPos({ side: 'left', ...placeAtCaret(cRect, ta.getBoundingClientRect(), caret, { left: ta.scrollLeft, top: ta.scrollTop }, MENU_WIDTH) })
  }, [menuOpen, menuSource, triggerIndex, text, attachments.length, layoutTick])
  const menuStyle: CSSProperties | undefined = menuPos
    ? menuPos.side === 'right'
      ? { right: menuPos.right, bottom: menuPos.bottom, transformOrigin: 'bottom right' }
      : { left: menuPos.left, bottom: menuPos.bottom, transformOrigin: 'bottom left' }
    : undefined
  const menuLen = mentionLen || slashes.length

  const pickGroup = (id: string) => {
    if (!mention) return
    const g = groups.find((x) => x.id === id)
    if (!g || groupReady(g) === 0) return
    useChat.getState().setRoute({ kind: 'group', groupId: id })
    setText(text.slice(0, mention.start))
    setCursor(0)
    requestAnimationFrame(() => taRef.current?.focus())
  }

  const pickMention = (id: string) => {
    if (!mention) return
    const acc = accounts.find((a) => a.id === id)
    if (acc && accountBlockedReason(acc)) return
    useChat.getState().setRoute({ kind: 'account', accountId: id })
    // @ 选中即预热：冷账号提前打开网页（主进程去抖 300ms）
    void lz()?.accounts.prewarm(id).catch(() => undefined)
    setText(text.slice(0, mention.start))
    setCursor(0)
    requestAnimationFrame(() => taRef.current?.focus())
  }

  const runCommand = async (cmd: SlashCommand) => {
    setText('')
    setCursor(0)
    switch (cmd.name) {
      case '/new':
        await useChat.getState().create()
        break
      case '/stop':
        await useChat.getState().stop()
        break
    }
  }

  /* ---------------------------------------------------------- 发送 */

  // 选中的网页 AI 不可用（冷却中 / 需要登录）时不发：发出去也注定失败
  const canSend = (Boolean(text.trim()) || attachments.length > 0) && !sending && Boolean(lz()) && !routeBlocked
  const showStop = live && !text.trim() && attachments.length === 0

  const submit = async () => {
    const cmd = exactSlash(text)
    if (cmd && attachments.length === 0) {
      await runCommand(cmd)
      return
    }
    if (!canSend) return
    const body = text.trim()
    const files = attachments
    setText('')
    setAttachments([])
    setLocalError(null)
    const ok = await useChat.getState().send(body, files)
    if (!ok) {
      // 发送失败时还原输入
      setText(body)
      setAttachments(files)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return
    if (menuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setCursor((c) => (c + 1) % menuLen)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setCursor((c) => (c - 1 + menuLen) % menuLen)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        if (mentionLen) {
          const g = mentionGroups[cursor]
          if (g && groupReady(g) > 0) pickGroup(g.id)
          else {
            const cur = mentions[cursor - mentionGroups.length]
            const m = cur && !accountBlockedReason(cur) ? cur : mentions.find((a) => !accountBlockedReason(a))
            if (m) pickMention(m.id)
          }
        }
        else void runCommand(slashes[cursor] ?? slashes[0]!)
        return
      }
      if (e.key === 'Escape') {
        // 只关菜单，不改文字
        e.preventDefault()
        setDismissedFor(text)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submit()
    }
  }

  const insertAt = () => {
    setMenuSource('button-at')
    setDismissedFor(null)
    setText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@`)
    requestAnimationFrame(() => taRef.current?.focus())
  }
  const insertSlash = () => {
    setMenuSource('button-slash')
    setDismissedFor(null)
    setText('/')
    requestAnimationFrame(() => taRef.current?.focus())
  }

  const placeholder = useMemo(() => (lz() ? '发消息，或输入 @ 点名某个 AI…' : '浏览器预览模式：无法发送'), [])

  return (
    <div className="shrink-0 px-6 pt-2 pb-4">
      <div className="relative mx-auto max-w-[720px]">
        <div ref={boxRef} className="relative">
        {/* @ / 命令菜单：跟随触发点（按钮或光标），焦点始终留在输入框 */}
        {menuOpen && (
          <div
            id={listId}
            role="listbox"
            aria-label={mentionLen ? '点名网页 AI 或分组' : '命令'}
            style={menuStyle}
            className={cn('absolute z-30 flex w-80 flex-col gap-0.5 p-1.5', MENU_SURFACE, 'animate-pop-lift', !menuPos && 'invisible')}
          >
            <p aria-hidden className="px-2 pt-0.5 pb-1 text-[12px] text-ink-secondary">{mentionLen ? '点名网页 AI 或分组（选中即只发给它）' : '命令'}</p>
            {mentionGroups.map((g, i) => {
              const n = groupReady(g)
              return (
                <button
                  key={g.id}
                  id={optionId(i)}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={i === cursor}
                  onMouseEnter={() => setCursor(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pickGroup(g.id)}
                  disabled={n === 0}
                  className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] disabled:cursor-not-allowed disabled:opacity-40', i === cursor && n > 0 ? 'bg-hover' : 'enabled:hover:bg-hover')}
                >
                  <BrandLogo brand={g.id as Platform} px={24} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-ink">{g.name} 组</span>
                    <span className="block text-[12px] text-ink-secondary">
                      {GROUP_MODE_LABEL[g.mode]} · {n}/{groupMembers(g).length} 可用
                    </span>
                  </span>
                </button>
              )
            })}
            {mentions.map((a, j) => {
              const i = j + mentionGroups.length
              return (
              <button
                key={a.id}
                id={optionId(i)}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={i === cursor}
                onMouseEnter={() => setCursor(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pickMention(a.id)}
                disabled={!!accountBlockedReason(a)}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] disabled:cursor-not-allowed disabled:opacity-40',
                  i === cursor && !accountBlockedReason(a) ? 'bg-hover' : 'enabled:hover:bg-hover'
                )}
              >
                <BrandLogo brand={a.platform} px={24} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink">{accountName(a, accounts)}</span>
                  <span className="block truncate text-[12px] text-ink-secondary">{a.identity ? `${a.identity} · ` : ''}{accountBlockedReason(a) ?? ACCOUNT_IDLE_TEXT[a.status]}</span>
                </span>
                <StatusDot status={accountConn(a)} className="size-1.5" />
              </button>
              )
            })}
            {!mentionLen &&
              slashes.map((c, i) => (
                <button
                  key={c.name}
                  id={optionId(i)}
                  type="button"
                  tabIndex={-1}
                  role="option"
                  aria-selected={i === cursor}
                  onMouseEnter={() => setCursor(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void runCommand(c)}
                  className={cn('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px]', i === cursor ? 'bg-hover' : 'hover:bg-hover')}
                >
                  <span className="w-12 shrink-0 font-mono text-[12.5px] font-medium text-status-online-ink">{c.name}</span>
                  <span className="min-w-0 truncate text-ink-secondary">{c.hint}</span>
                </button>
              ))}
          </div>
        )}

        {/* 输入框：上面输入，下面一行是选择胶囊和操作 */}
        <div className="rounded-[24px] border border-line-strong bg-surface p-2 shadow-card transition-[border-color,box-shadow] duration-150 focus-within:border-status-online focus-within:shadow-[0_0_0_1px_var(--color-status-online)]">
          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1 pt-0.5 pb-1.5">
              {attachments.map((a) => (
                <span key={a.path} className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-line bg-sunken/50 py-1 pr-1 pl-2 text-[12px] text-ink-secondary" title={a.path}>
                  <FileText className="size-3.5 shrink-0 text-ink-muted" />
                  <span className="truncate">{a.name}</span>
                  <button type="button" aria-label={`移除 ${a.name}`} onClick={() => setAttachments((p) => p.filter((x) => x.path !== a.path))} className="grid size-4 place-items-center rounded hover:bg-hover">
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={taRef}
            value={text}
            rows={1}
            onChange={(e) => {
              // 菜单没开时的输入算「打字触发」；按钮打开后接着输入查询，菜单留在按钮上方
              if (!menuOpen) setMenuSource('typed')
              setText(e.target.value)
              setCursor(0)
            }}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder}
            aria-label="发消息"
            role="combobox"
            aria-multiline
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? listId : undefined}
            aria-activedescendant={menuOpen && cursor < menuLen ? optionId(cursor) : undefined}
            className="block max-h-[200px] min-h-12 w-full resize-none bg-transparent px-2 pt-1.5 pb-1 text-[15px] leading-6 text-ink caret-status-online outline-none placeholder:text-ink-secondary"
            />
          <div className="flex items-center gap-1 pt-1">
            {/* 选择胶囊 */}
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <MemberDropup
            heading="网页 AI"
            hideHeading
            options={webOptions}
            selectedKey={webKey}
            onSelect={(k) => {
              useChat.getState().setRoute(k === 'auto' ? { kind: 'auto' } : k === 'all' ? { kind: 'all' } : k.startsWith('group:') ? { kind: 'group', groupId: k.slice(6) } : { kind: 'account', accountId: k })
              // 选中具体账号即预热
              if (k !== 'auto' && k !== 'all' && !k.startsWith('group:')) void lz()?.accounts.prewarm(k).catch(() => undefined)
            }}
            emptyText="暂无启用的网页 AI：在左侧「+」或「设置 → 网页 AI 账号」添加并登录"
          />
          <MemberDropup
            heading="执行 Agent"
            options={agentOptions}
            override={agentOverride}
            selectedKey={agentKey}
            onSelect={(k) => useChat.getState().setAgent(k === 'auto' ? { kind: 'auto' } : k === 'none' ? { kind: 'none' } : { kind: 'agent', agentId: k })}
            emptyText="暂无启用的执行 Agent"
            footer={
              <>
                <FooterCheck
                  checked={direct}
                  disabled={agentTarget.kind !== 'agent' && !isMulti}
                  onChange={(v) => void useSettings.getState().set({ directDispatch: v })}
                  label="跳过网页 AI，直接派单"
                  hint={isMulti ? '直接把任务派给下面勾选的 Agent' : '选中具体 Agent 或多 Agent 并行时可用'}
                />
                <FooterCheck
                  checked={isMulti}
                  disabled={enabledAgents.length < 2}
                  onChange={(v) => useChat.getState().setAgent(v ? { kind: 'multi', agentIds: [] } : { kind: 'auto' })}
                  label="多 Agent 并行任务"
                  hint={enabledAgents.length < 2 ? '至少需要 2 个已启用的执行 Agent' : '勾选的 Agent 同时在线、同时响应'}
                />
                {agentTarget.kind === 'multi' && (
                  <div className="mx-1 mb-1 flex shrink-0 flex-col gap-0.5 rounded-lg bg-ink/[0.035] p-1.5">
                    {enabledAgents.map((a) => (
                      <FooterCheck
                        key={a.id}
                        compact
                        checked={multiIds.has(a.id)}
                        onChange={() => toggleMultiAgent(a.id)}
                        label={a.name}
                        brand={brandForAgent(a)}
                      />
                    ))}
                    <p className="px-1 pt-1 text-[12px] leading-4 text-ink-secondary">分工还是同做，在对话里说就行；同一个文件或目录不会被两个 Agent 同时改。</p>
                  </div>
                )}
              </>
            }
          />
        </div>
            <IconButton ref={atBtnRef} label="点名网页 AI（@）" onClick={insertAt}>
              <AtSign />
            </IconButton>
            <IconButton ref={slashBtnRef} label="命令（/）" onClick={insertSlash}>
              <Slash />
            </IconButton>
            <IconButton label="添加附件" onClick={() => void pickFiles()}>
              <Paperclip />
            </IconButton>
            {showStop ? (
              <button
                type="button"
                onClick={() => void useChat.getState().stop()}
                aria-label="停止"
                title="停止生成（/stop）"
                className="press-icon grid size-8 shrink-0 place-items-center rounded-full bg-ink text-white hover:bg-ink/85"
              >
                <Square className="size-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canSend && !exactSlash(text)}
                aria-label="发送"
                title={`发送给：${activeId ? plan : '新会话 · ' + plan}\n发送（Enter）· 换行（Shift+Enter）`}
                className={cn('press-icon grid size-8 shrink-0 place-items-center rounded-full transition-colors', canSend ? 'bg-status-online text-white hover:brightness-95' : 'bg-hover text-ink-faint')}
              >
                <ArrowUp className="size-4" strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
        </div>
        {(sendError || localError) ? (
          <p role="alert" className="mt-1.5 px-3 text-[12px] leading-4 [overflow-wrap:anywhere] text-status-error-ink">
            {sendError || localError}
          </p>
        ) : routeBlocked ? (
          <p role="alert" className="mt-1.5 px-3 text-[12px] leading-4 [overflow-wrap:anywhere] text-status-attention-ink">
            {routeAccount ? accountTitle(routeAccount, accounts) : route.kind === 'group' ? `${routeGroup?.name ?? ''} 组` : '同时对话'} {routeBlocked}，请换一个网页 AI 或改为「自动轮询」
          </p>
        ) : null}
        {agentProblem && (
          <p role="alert" className="mt-1.5 px-3 text-[12px] leading-4 [overflow-wrap:anywhere] text-status-error-ink">
            {agentProblem}
          </p>
        )}
      </div>
    </div>
  )
}

/** 执行 Agent 菜单底部的勾选项 */
function FooterCheck({ checked, disabled, onChange, label, hint, brand, compact }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; label: string; hint?: string; brand?: ReturnType<typeof brandForAgent>; compact?: boolean }) {
  return (
    <DropdownMenu.CheckboxItem
      checked={checked}
      disabled={disabled}
      onSelect={(e) => e.preventDefault()}
      onCheckedChange={(v) => onChange(v === true)}
      className={cn(
        'flex cursor-default items-center gap-2.5 rounded-lg px-2 text-ink outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-hover',
        compact ? 'min-h-[28px] py-1 text-[12px]' : 'min-h-[34px] py-1.5 text-[12.5px]'
      )}
    >
      <span className={cn('grid size-4 shrink-0 place-items-center rounded border', checked ? 'border-status-online bg-status-online text-white' : 'border-line-strong')}>
        {checked && <span className="text-[12px] leading-none">✓</span>}
      </span>
      {brand && <BrandLogo brand={brand} px={18} />}
      <span className="min-w-0 flex-1">
        {label}
        {hint && <span className="block text-[12px] text-ink-secondary">{hint}</span>}
      </span>
    </DropdownMenu.CheckboxItem>
  )
}
