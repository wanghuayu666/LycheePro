/**
 * 左栏「网页 AI」列表：固定 5 个平台组（组名 = 平台名，不能改名 / 删除），账号自动归入本平台组。
 *   - 组标题栏：折叠 · 平台图标 · 平台名 · 「可用/账号数」 · 回答方式（小灰字，右键切换） · 组内＋（必选回答方式、可选标签名，添加后打开原网页登录）
 *   - 节点行：标签名（自定义 / 邮箱前缀 / 未登录）+ 运行方式 + 状态；第二行完整邮箱；右侧原网页按钮与开关
 *   - 组内拖动排序（轮询回答按这个顺序）；右键菜单：原网页、重新载入、启用 / 停用、复制、改标签名、删除节点
 */
import { useMemo, useState, type KeyboardEvent } from 'react'
import { Check, ChevronRight, Copy, Globe, Link2, Loader2, Mail, MessagesSquare, Pencil, Plus, Power, RotateCw, Trash2 } from 'lucide-react'
import { GROUP_MODE_LABEL, groupAccounts, reorderMember, sanitizeGroups } from '@shared/groups'
import { LABEL_UNITS, clampLabel, customLabel, displayLabels, labelUnits } from '@shared/labels'
import { PLATFORM_LABEL, type AccountGroup, type AccountInfo, type GroupMode, type Platform, type RouteTarget } from '@shared/types'
import { lz } from '@/lib/bridge'
import { errorText } from '@/lib/format'
import { cn } from '@/lib/cn'
import { useOverlayLock } from '@/lib/overlay'
import { useAccounts, useChat, useSettings, useUi } from '@/store/stores'
import { accountBlockedReason, accountChips, accountConn, accountWho, type Chip } from '@/chat/logic'
import { BrandLogo } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { SwitchPill } from '@/ui/Controls'
import { ConfirmDialog } from '@/ui/Dialog'
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from '@/ui/Menu'
import { StatusDot } from '@/ui/Status'
import { regionOf } from '@shared/riskProfile'
import { DetectExitButton, NetFields } from '@/settings/NetFields'
import { EMPTY_NET, netError, netPayload, netSummary, validateProxy, type NetValue } from '@/settings/netIdentityForm'

const DRAG_TYPE = 'application/x-lizhi-account'

/** 风控时间：M月D日 HH:mm */
function fmtRiskTime(ms: number): string {
  const d = new Date(ms)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const MODE_OPTIONS: { value: GroupMode; desc: string }[] = [
  { value: 'round', desc: '每个会话固定用组里一个可用账号，新会话轮到下一个，适合分摊额度。' },
  { value: 'all', desc: '一条消息同时发给组里每个可用账号，各答一份，适合对比答案。' }
]
const MODE_TIP = '轮询回答：每个会话固定用组里一个可用账号，新会话轮到下一个\n同时回答：一条消息发给组里每个可用账号，各答一份\n右键组标题可切换'

function useGroups(): AccountGroup[] {
  const raw = useSettings((s) => s.settings.accountGroups)
  return useMemo(() => sanitizeGroups(raw), [raw])
}
function saveGroups(next: AccountGroup[]): void {
  void useSettings.getState().set({ accountGroups: next })
}

/** 账号名后的状态字（就绪时不显示） */
const STATUS_WORD: Record<Chip['tone'], string> = {
  online: 'text-status-online-ink',
  busy: 'text-status-busy-ink',
  attention: 'text-status-attention-ink',
  error: 'text-status-error-ink',
  muted: 'text-ink-secondary',
  neutral: 'text-ink-secondary'
}

/* ------------------------------------------------------------------ 节点行 */

function AccountRow({ a, name, selected, onDropBefore }: { a: AccountInfo; name: string; selected: boolean; onDropBefore: (dragId: string, beforeId: string) => void }) {
  const [pending, setPending] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [dropOver, setDropOver] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const conn = accountConn(a)
  const nativeOpen = useUi((s) => s.nativeAccountId === a.id && s.view === 'chat')
  const lastUrl = useChat((s) => {
    const list = s.messages[s.activeId ?? ''] ?? []
    for (let i = list.length - 1; i >= 0; i--) if (list[i]!.accountId === a.id && list[i]!.nativeUrl) return list[i]!.nativeUrl
    return undefined
  })
  const needsLogin = a.enabled && a.status === 'needs_login'
  const chips = accountChips(a, { nativeOpen })
  const custom = customLabel(a)

  const toNode = () => {
    useUi.getState().closeSettings()
    useChat.getState().setRoute({ kind: 'account', accountId: a.id })
    // 选中即预热：冷账号提前打开网页，发出时多半已就绪（主进程去抖 300ms）
    if (a.enabled) void lz()?.accounts.prewarm(a.id).catch(() => undefined)
  }
  const onOpen = () => {
    toNode()
    if (needsLogin) useUi.getState().showNative(a.id)
  }
  const toggleNative = () => {
    if (nativeOpen) return useUi.getState().showNative(null)
    toNode()
    useUi.getState().showNative(a.id)
  }
  const setEnabled = (v: boolean) => {
    setPending(true)
    if (!v && useUi.getState().nativeAccountId === a.id) useUi.getState().showNative(null)
    void lz()
      ?.accounts.setEnabled(a.id, v)
      .finally(() => setPending(false))
  }
  const copy = (what: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(what)
      setTimeout(() => setCopied(null), 1500)
    })
  }
  const startRename = () => {
    setDraft(custom)
    setRenaming(true)
  }
  const commitRename = () => {
    setRenaming(false)
    const v = clampLabel(draft)
    // 清空 = 回到自动（登录邮箱前缀）
    if (v !== custom) void lz()?.accounts.rename(a.id, v).then(() => useAccounts.getState().load())
  }
  const onRenameKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename()
    if (e.key === 'Escape') {
      setDraft(custom)
      setRenaming(false)
    }
  }
  const doDelete = async () => {
    setDeleting(false)
    const api = lz()
    if (!api) return
    if (useUi.getState().nativeAccountId === a.id) useUi.getState().showNative(null)
    const route = useChat.getState().route
    if (route.kind === 'account' && route.accountId === a.id) useChat.getState().setRoute({ kind: 'auto' })
    await api.accounts.remove(a.id)
    const gs = sanitizeGroups(useSettings.getState().settings.accountGroups)
    if (gs.some((g) => g.members.includes(a.id))) saveGroups(gs.map((g) => ({ ...g, members: g.members.filter((x) => x !== a.id) })))
    await useAccounts.getState().load()
  }

  return (
    <li
      draggable={!renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, a.id)
        e.dataTransfer.setData(`${DRAG_TYPE}-${a.platform}`, '1')
        e.dataTransfer.effectAllowed = 'move'
      }}
      // 只能在本平台组内拖动排序（轮询按这个顺序）
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(`${DRAG_TYPE}-${a.platform}`)) return
        e.preventDefault()
        setDropOver(true)
      }}
      onDragLeave={() => setDropOver(false)}
      onDrop={(e) => {
        setDropOver(false)
        const id = e.dataTransfer.getData(DRAG_TYPE)
        if (id && id !== a.id && e.dataTransfer.types.includes(`${DRAG_TYPE}-${a.platform}`)) {
          e.preventDefault()
          onDropBefore(id, a.id)
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenuOpen(true)
      }}
      className={cn(
        'group/wrow relative flex min-h-[44px] items-center rounded-[10px] pr-1.5 pl-0.5 transition-colors',
        dropOver && 'shadow-[inset_0_2px_0_var(--color-status-online)]',
        selected ? 'bg-active' : 'hover:bg-hover',
        menuOpen && 'shadow-[inset_0_0_0_1px_var(--color-line-strong)]'
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected || undefined}
        title={`${PLATFORM_LABEL[a.platform]} · ${name}\n${needsLogin ? '还没登录：点击打开原网页登录' : accountWho(a)}\n${[chips.mode?.text, chips.status.text].filter(Boolean).join(' · ')}${chips.mode?.title ? `（${chips.mode.title}）` : ''}\n右键打开更多操作`}
        className="press flex min-w-0 flex-1 items-start self-stretch rounded-[10px] py-[5px] pr-2 text-left focus-visible:outline-offset-1"
      >
        <span className="grid h-5 w-10 shrink-0 place-items-center pl-5 mr-2">
          {needsLogin ? (
            <span role="img" aria-label="未登录" className="inline-block size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--color-status-offline)]" />
          ) : (
            <StatusDot status={conn} pulse={a.status === 'busy'} className={cn('size-2', selected && 'ring-2 ring-surface')} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-baseline gap-1.5">
            {renaming ? (
              <input
                autoFocus
                value={draft}
                placeholder="不填用邮箱前缀"
                onChange={(e) => setDraft((e.nativeEvent as InputEvent).isComposing ? e.target.value : clampLabel(e.target.value))}
                onCompositionEnd={(e) => setDraft(clampLabel(e.currentTarget.value))}
                onBlur={commitRename}
                onKeyDown={onRenameKey}
                onClick={(e) => e.stopPropagation()}
                aria-label="标签名"
                className="min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-1.5 text-[14px] leading-[18px] text-ink outline-none focus-visible:border-status-online"
              />
            ) : (
              <span className={cn('min-w-0 truncate text-[14px] leading-5', a.enabled ? 'font-medium text-ink' : 'text-ink-secondary')}>{name}</span>
            )}
            {!renaming && !needsLogin && chips.status.tone !== 'online' && (
              <span title={chips.status.title} className={cn('shrink-0 text-[12px] leading-5 font-medium whitespace-nowrap', STATUS_WORD[chips.status.tone], chips.status.tone === 'busy' && 'animate-pulse')}>
                {chips.status.text}
              </span>
            )}
          </span>
          {a.risk && !copied ? (
            <span title={a.statusText || a.risk.reason} className="block truncate text-[12px] leading-4 text-status-error-ink">
              {a.risk.reason}
              {a.risk.until ? ` · 至 ${fmtRiskTime(a.risk.until)}` : a.risk.holdUntil ? ` · 暂停至 ${fmtRiskTime(a.risk.holdUntil)}` : ''}
            </span>
          ) : (
            <span className="block truncate text-[12px] leading-4 text-ink-secondary">{copied ? `已复制${copied}` : a.identity || (needsLogin ? '还没登录' : accountWho(a))}</span>
          )}
        </span>
      </button>

      <Menu open={menuOpen} onOpenChange={setMenuOpen}>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label={`${name} 更多操作`}
            tabIndex={-1}
            className="pointer-events-none -ml-2 h-7 w-0 shrink-0 overflow-hidden opacity-0"
          />
        </MenuTrigger>
        <MenuContent align="end" className="w-56">
          <MenuItem disabled={!a.enabled} onSelect={toggleNative}>
            {nativeOpen ? <MessagesSquare /> : <Globe />} {nativeOpen ? '回到对话' : needsLogin ? '打开原网页登录' : '切换到原网页'}
          </MenuItem>
          <MenuItem disabled={!a.enabled} onSelect={() => void lz()?.accounts.reload(a.id)}>
            <RotateCw /> 重新载入页面
          </MenuItem>
          <MenuItem disabled={pending} onSelect={() => setEnabled(!a.enabled)}>
            <Power /> {a.enabled ? '停用' : '启用'}
          </MenuItem>
          <MenuSeparator />
          <MenuSub>
            <MenuSubTrigger>
              <Copy /> 复制
            </MenuSubTrigger>
            <MenuSubContent>
              <MenuItem disabled={!a.identity} onSelect={() => a.identity && copy('邮箱', a.identity)} hint={a.identity ? undefined : '未登录'}>
                <Mail /> 邮箱
              </MenuItem>
              <MenuItem disabled={!lastUrl} onSelect={() => lastUrl && copy('对话链接', lastUrl)} hint={lastUrl ? undefined : '本会话无回复'}>
                <Link2 /> 当前对话链接
              </MenuItem>
            </MenuSubContent>
          </MenuSub>
          <MenuItem onSelect={startRename}>
            <Pencil /> 改标签名
          </MenuItem>
          <MenuSeparator />
          <MenuItem danger onSelect={() => setDeleting(true)}>
            <Trash2 /> 删除节点
          </MenuItem>
        </MenuContent>
      </Menu>

      <span className="relative z-[1] flex shrink-0 items-center gap-1.5">
        {a.enabled && a.autoOff && (
          <button
            type="button"
            onClick={() => void lz()?.accounts.resumeAuto(a.id).catch(() => undefined)}
            title={
              a.autoOff === 'risk'
                ? `已退出自动使用（轮询 / 广播 / Agent 派单 / 自动回传）：${a.risk?.reason ?? '出现过风控信号'}${a.risk?.evidence ? `（${a.risk.evidence}）` : ''}。\n请先在原网页确认账号正常，再点此恢复。手动指定它发送不受影响。`
                : `${PLATFORM_LABEL[a.platform]} 是高风险平台，默认不参与自动使用（轮询 / 广播 / Agent 派单 / 自动回传），只在你手动指定时使用。\n点此允许它参与自动使用。`
            }
            className={cn(
              'press rounded-md text-[12px] leading-5 font-medium whitespace-nowrap underline decoration-1 underline-offset-2 hover:decoration-2',
              a.autoOff === 'risk' ? 'text-status-attention-ink' : 'text-ink-secondary'
            )}
          >
            {a.autoOff === 'risk' ? '恢复自动使用' : '仅手动'}
          </button>
        )}
        {needsLogin && (
          <button
            type="button"
            onClick={onOpen}
            title={`未登录 · 在 ${PLATFORM_LABEL[a.platform]} 原网页中登录 ${name}`}
            className="press rounded-md text-[12px] leading-5 font-medium whitespace-nowrap text-status-online-ink underline decoration-1 underline-offset-2 hover:decoration-2"
          >
            未登录 · 去登录
          </button>
        )}
        <SwitchPill size="sm" checked={a.enabled} disabled={pending} aria-label={`启用 ${name}`} onCheckedChange={setEnabled} />
      </span>

      <ConfirmDialog
        open={deleting}
        title={`删除「${PLATFORM_LABEL[a.platform]} · ${name}${a.identity ? `（${a.identity}）` : ''}」？`}
        description={
          <>
            会同时清除这个节点在荔枝Pro里的登录数据（cookie、缓存），之后需要重新添加并登录。网页 AI 平台上的账号本身不受影响，历史消息保留。
            {a.status === 'busy' && <span className="mt-1 block text-status-attention-ink">它正在生成回复，删除会中断这次回复。</span>}
          </>
        }
        confirmText="删除"
        danger
        onCancel={() => setDeleting(false)}
        onConfirm={() => void doDelete()}
      />
    </li>
  )
}

/* ------------------------------------------------------------------ 添加账号（组内＋） */

function AddAccountDialog({
  platform,
  current,
  onPickMode,
  onClose
}: {
  platform: Platform | null
  /** 本组当前回答方式（组里已有账号时标「当前」） */
  current: GroupMode | null
  onPickMode: (p: Platform, m: GroupMode) => void
  onClose: () => void
}) {
  const [label, setLabel] = useState('')
  const [mode, setMode] = useState<GroupMode | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // 网络（选填）：每次打开都留空——同一代理复用到多个账号会让平台把它们关联起来
  const [net, setNet] = useState<NetValue>(EMPTY_NET)
  const [netOpen, setNetOpen] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [netMsg, setNetMsg] = useState<string | null>(null)
  useOverlayLock(!!platform)
  if (!platform) return null
  const cn_ = regionOf(platform) === 'cn'
  const netBad = netError(net)
  const close = () => {
    setLabel('')
    setMode(null)
    setErr(null)
    setNet(EMPTY_NET)
    setNetOpen(false)
    setNetMsg(null)
    onClose()
  }
  const detect = async () => {
    const api = lz()
    if (!api || detecting) return
    setDetecting(true)
    setNetMsg(null)
    setErr(null)
    try {
      const g = await api.accounts.detectExitFor(net.proxy.trim() || null)
      setNet((v) => ({ ...v, timezone: g.timezone, locale: g.locale }))
      setNetMsg(`出口在 ${g.country}${g.city ? ` · ${g.city}` : ''}：已填入时区 ${g.timezone}、语言 ${g.locale}`)
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setDetecting(false)
    }
  }
  const add = async () => {
    const api = lz()
    if (!api || busy) return
    if (!mode) {
      setErr('请先选择轮询回答或同时回答')
      return
    }
    if (netBad) {
      setNetOpen(true)
      setErr(netBad)
      return
    }
    setBusy(true)
    setErr(null)
    try {
      const v = clampLabel(label)
      const n = netPayload(net)
      // 账号创建成功才改组的回答方式（代理不通等失败时不留副作用）
      const a = await api.accounts.add(platform, v || undefined, n.proxy || n.timezone || n.locale ? n : undefined)
      onPickMode(platform, mode)
      await useAccounts.getState().load()
      useUi.getState().closeSettings()
      useChat.getState().setRoute({ kind: 'account', accountId: a.id })
      // 打开原网页去登录
      useUi.getState().showNative(a.id)
      close()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const used = Math.ceil(labelUnits(label) / 3)
  return (
    <div className="no-drag fixed inset-0 z-[100] grid place-items-center bg-black/25 animate-scrim-in" onMouseDown={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`添加 ${PLATFORM_LABEL[platform]} 账号`}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close()
          // 焦点在按钮上时回车交给按钮本身（单选 / 展开网络），不提交
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && !(e.target instanceof HTMLButtonElement)) void add()
        }}
        className="flex max-h-[calc(100vh-32px)] w-[min(380px,calc(100vw-32px))] flex-col rounded-2xl border-[0.5px] border-line-strong bg-main shadow-dialog animate-dialog-rise"
      >
        <h2 className="flex shrink-0 items-center gap-2 px-5 pt-5 text-[15px] font-semibold text-ink">
          <BrandLogo brand={platform} px={22} /> 添加 {PLATFORM_LABEL[platform]} 账号
        </h2>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-1">
        <label className="mt-4 flex items-baseline text-[12.5px] font-medium text-ink-secondary" htmlFor="lz-acc-label">
          <span className="flex-1">标签名（选填）</span>
          <span className="text-[12px] font-normal text-ink-secondary tabular-nums">{used}/8</span>
        </label>
        <input
          id="lz-acc-label"
          autoFocus
          value={label}
          placeholder="不填就用登录邮箱的前缀"
          onChange={(e) => setLabel((e.nativeEvent as InputEvent).isComposing ? e.target.value : clampLabel(e.target.value, LABEL_UNITS))}
          onCompositionEnd={(e) => setLabel(clampLabel(e.currentTarget.value))}
          className="mt-1.5 h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px] text-ink outline-none placeholder:text-ink-secondary focus:border-status-online"
        />
        <p className="mt-1.5 text-[12px] leading-4 text-ink-secondary">最多 8 个英文字符或 6 个汉字。确认后会打开 {PLATFORM_LABEL[platform]} 原网页，在里面登录。</p>
        <div className="mt-4 text-[12.5px] font-medium text-ink-secondary" id="lz-acc-mode">
          回答方式<span className="ml-1 text-status-error-ink">*</span>
          <span className="ml-1 font-normal text-ink-secondary">（必选）</span>
        </div>
        <div role="radiogroup" aria-labelledby="lz-acc-mode" className="mt-1.5 flex flex-col gap-1.5">
          {MODE_OPTIONS.map((o) => {
            const on = mode === o.value
            return (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setMode(o.value)
                  setErr(null)
                }}
                className={cn(
                  'flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors',
                  on ? 'border-status-online bg-status-online/8' : 'border-line-strong hover:bg-hover'
                )}
              >
                <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border', on ? 'border-status-online bg-status-online' : 'border-line-strong')}>
                  {on && <span className="size-1.5 rounded-full bg-white" />}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                    {GROUP_MODE_LABEL[o.value]}
                    {current === o.value && <span className="rounded bg-hover px-1 text-[12px] font-normal text-ink-secondary">当前</span>}
                  </span>
                  <span className="mt-0.5 block text-[12px] leading-4 text-ink-secondary">{o.desc}</span>
                </span>
              </button>
            )
          })}
        </div>
        <p className="mt-1.5 text-[12px] leading-4 text-ink-secondary">这是整个 {PLATFORM_LABEL[platform]} 组的设置，之后随时可以在组标题右键里更改。</p>

        {/* 网络（选填）：默认收起成一行摘要 */}
        <div className="mt-4 rounded-lg border border-line-strong">
          <button
            type="button"
            aria-expanded={netOpen}
            aria-controls="lz-acc-net"
            onClick={() => setNetOpen((v) => !v)}
            className="press flex w-full min-w-0 items-center gap-1.5 rounded-lg px-3 py-2 text-left hover:bg-hover"
          >
            <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-ink-secondary transition-transform duration-150', netOpen && 'rotate-90')} />
            <span className="shrink-0 text-[12.5px] font-medium text-ink-secondary">网络（选填）</span>
            <span title={netSummary(net)} className={cn('ml-auto min-w-0 truncate pl-2 text-[12px]', netBad ? 'text-status-error-ink' : 'text-ink-secondary')}>
              {netSummary(net)}
            </span>
          </button>
          {cn_ && !netOpen && <p className="-mt-1 px-3 pb-2 pl-8 text-[12px] leading-4 text-ink-secondary">国内平台一般直连即可</p>}
          {netOpen && (
            <div id="lz-acc-net" className="flex flex-col gap-2 border-t border-line px-3 pt-2.5 pb-3">
              {cn_ && <p className="text-[12px] leading-4 text-ink-secondary">国内平台一般直连即可，留空就好。</p>}
              <NetFields value={net} onChange={(v) => { setNet(v); setNetMsg(null) }} layout="stack" disabled={busy} />
              <div className="flex flex-wrap items-center gap-2">
                <DetectExitButton busy={detecting} disabled={busy || Boolean(validateProxy(net.proxy))} onClick={() => void detect()} />
                <span className="min-w-0 flex-1 text-[12px] leading-4 text-ink-secondary">留空 = 直连、时区和语言跟随系统。每个账号建议用不同出口。</span>
              </div>
              {netMsg && <p className="text-[12px] leading-4 text-status-online-ink">{netMsg}</p>}
            </div>
          )}
        </div>
        </div>
        {err && <p className="shrink-0 px-5 pt-2 text-[12px] text-status-error-ink">{err}</p>}
        <div className="flex shrink-0 justify-end gap-2 px-5 pt-4 pb-5">
          <Button size="sm" variant="secondary" onClick={close}>
            取消
          </Button>
          <Button size="sm" variant="primary" disabled={busy || detecting || !mode} title={mode ? undefined : '请先选择回答方式'} onClick={() => void add()}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : null}
            {busy && net.proxy.trim() ? '检测代理…' : '添加并登录'}
          </Button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ 平台组 */

function GroupBlock({
  group,
  groups,
  accounts,
  names,
  route,
  onAdd
}: {
  group: AccountGroup
  groups: AccountGroup[]
  accounts: AccountInfo[]
  names: Record<string, string>
  route: RouteTarget
  onAdd: (p: Platform) => void
}) {
  const platform = group.id as Platform
  const members = groupAccounts(group, accounts)
  const ready = members.filter((a) => !accountBlockedReason(a)).length
  const selected = route.kind === 'group' && route.groupId === group.id
  const update = (patch: Partial<AccountGroup>) => saveGroups(groups.map((g) => (g.id === group.id ? { ...g, ...patch } : g)))
  const empty = members.length === 0
  const [menuOpen, setMenuOpen] = useState(false)
  const open = !group.collapsed && !empty
  return (
    <li className="rounded-[10px]">
      <div
        onContextMenu={(e) => {
          e.preventDefault()
          setMenuOpen(true)
        }}
        className={cn('group/ghead relative flex h-[34px] items-center rounded-[10px] pr-1.5 pl-0.5', selected ? 'bg-active' : 'hover:bg-hover')}
      >
        <button
          type="button"
          disabled={empty}
          aria-expanded={empty ? undefined : open}
          aria-label={`${group.collapsed ? '展开' : '折叠'} ${group.name} 组`}
          title={`${group.collapsed ? '展开' : '折叠'} ${group.name} 组`}
          onClick={() => update({ collapsed: !group.collapsed })}
          className="press-icon mr-1 grid h-[34px] w-4 shrink-0 place-items-center rounded-md text-ink-muted hover:text-ink disabled:invisible"
        >
          <ChevronRight aria-hidden className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} />
        </button>
        <button
          type="button"
          disabled={empty}
          title={empty ? `${group.name}：还没有账号` : `发给 ${group.name} 组（${GROUP_MODE_LABEL[group.mode]}）\n${members.length} 个账号，${ready} 个可用\n\n${MODE_TIP}`}
          onClick={() => {
            useUi.getState().closeSettings()
            useChat.getState().setRoute({ kind: 'group', groupId: group.id })
          }}
          className="press flex h-full min-w-0 flex-1 items-center text-left disabled:cursor-default"
        >
          <BrandLogo brand={platform} px={20} className="mr-2" />
          <span className="shrink-0 text-[14px] leading-5 font-medium text-ink">{group.name}</span>
          {!empty && (
            <span className="ml-2 min-w-0 truncate text-[12px] text-ink-secondary tabular-nums">
              {ready}/{members.length} · {GROUP_MODE_LABEL[group.mode]}
            </span>
          )}
        </button>
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger asChild>
            <button type="button" aria-label={`${group.name} 组更多操作`} tabIndex={-1} className="pointer-events-none -ml-1 h-6 w-0 shrink-0 overflow-hidden opacity-0" />
          </MenuTrigger>
          <MenuContent align="end" className="w-52">
            {MODE_OPTIONS.map((o) => (
              <MenuItem key={o.value} onSelect={() => group.mode !== o.value && update({ mode: o.value })}>
                <span className="grid size-4 place-items-center">{group.mode === o.value && <Check />}</span> {GROUP_MODE_LABEL[o.value]}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
        {empty ? (
          <button
            type="button"
            title={`添加 ${group.name} 账号`}
            onClick={() => onAdd(platform)}
            className="press ml-2 inline-flex h-7 shrink-0 items-center rounded-full bg-sunken px-3 text-[12px] font-medium text-ink-secondary hover:bg-active hover:text-ink"
          >
            添加账号
          </button>
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-1 pl-2">
            {group.collapsed && (
              <span role="img" aria-label={`${ready} 个账号可用`} className="flex gap-[3px]">
                {members.map((m) => (
                  <StatusDot key={m.id} status={accountConn(m)} className="size-[7px]" />
                ))}
              </span>
            )}
            <button
              type="button"
              title={`添加 ${group.name} 账号`}
              aria-label={`添加 ${group.name} 账号`}
              onClick={() => onAdd(platform)}
              className="press-icon grid size-7 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-active hover:text-ink"
            >
              <Plus className="size-3.5" />
            </button>
          </span>
        )}
      </div>
      {open && (
        <ul className="flex flex-col gap-px pb-0.5" aria-label={`${group.name} 账号`}>
          {members.map((a) => (
            <AccountRow
              key={a.id}
              a={a}
              name={names[a.id] ?? '未登录'}
              selected={route.kind === 'account' && route.accountId === a.id}
              onDropBefore={(id, before) => saveGroups(reorderMember(groups, accounts, id, before))}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/* ------------------------------------------------------------------ 整个列表 */

export function WebAiList({ accounts, route }: { accounts: AccountInfo[]; route: RouteTarget }) {
  const groups = useGroups()
  const [adding, setAdding] = useState<Platform | null>(null)
  const names = useMemo(() => displayLabels(accounts), [accounts])
  return (
    <div className="flex min-h-0 flex-col" aria-label="账号列表">
      <ul className="flex min-h-0 flex-col gap-px">
        {groups.map((g) => (
          <GroupBlock key={g.id} group={g} groups={groups} accounts={accounts} names={names} route={route} onAdd={setAdding} />
        ))}
      </ul>
      <AddAccountDialog
        platform={adding}
        current={(() => {
          const g = adding ? groups.find((x) => x.id === adding) : undefined
          return g && groupAccounts(g, accounts).length ? g.mode : null
        })()}
        onPickMode={(p, m) => saveGroups(groups.map((g) => (g.id === p ? { ...g, mode: m } : g)))}
        onClose={() => setAdding(null)}
      />
    </div>
  )
}
