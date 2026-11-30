/**
 * 消息行：用户黑色气泡靠右；居中灰字调度提示；AI 消息 = 头像 + 消息头 + blocks 正文 + 悬停操作。
 */
import { memo, useState } from 'react'
import { AlertTriangle, Camera, Check, Copy, ExternalLink, Layers, RefreshCw, Repeat2, ShieldCheck } from 'lucide-react'
import { PLATFORMS, PLATFORM_LABEL, type LzBlock, type LzMessage } from '@shared/types'
import { cn } from '@/lib/cn'
import { formatDuration, formatFullTime } from '@/lib/format'
import { MsgTime } from './MsgTime'
import { isLive, useAccounts, useChat, useUi } from '@/store/stores'
import { BrandLogo } from '@/ui/BrandLogo'
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from '@/ui/Menu'
import { StatusDot } from '@/ui/Status'
import { AssistantBody, UserBody, useDisplayBlocks } from './blocksBridge'
import { accountConn, accountName, accountTitle } from './logic'

/* ------------------------------------------------------------------ 还原度 */

export interface FidelityInfo {
  level: 'structured' | 'snapshot' | 'screenshot'
  label: string
  detail: string
}

export function fidelityOf(blocks: LzBlock[]): FidelityInfo | null {
  if (blocks.length === 0) return null
  let snapshot = 0
  let shot = 0
  let assets = 0
  for (const b of blocks) {
    if (b.kind === 'snapshot' || (b.kind === 'markdown' && b.fidelity === 'snapshot')) snapshot++
    else if (b.kind === 'screenshot' || (b.kind === 'markdown' && b.fidelity === 'screenshot')) shot++
    else if (b.kind === 'image' || b.kind === 'gallery' || b.kind === 'file' || b.kind === 'video' || b.kind === 'audio') assets++
  }
  const parts = [`${blocks.length} 个块`]
  if (assets) parts.push(`${assets} 个资源已缓存到本地`)
  if (snapshot) parts.push(`${snapshot} 个 DOM 快照（L2）`)
  if (shot) parts.push(`${shot} 个截图兜底（L4）`)
  const detail = parts.join(' · ')
  if (shot) return { level: 'screenshot', label: '含截图兜底', detail }
  if (snapshot) return { level: 'snapshot', label: '含页面快照', detail }
  return { level: 'structured', label: '原生结构化', detail }
}

function FidelityMark({ info }: { info: FidelityInfo }) {
  const Icon = info.level === 'structured' ? ShieldCheck : info.level === 'snapshot' ? Layers : Camera
  return (
    <span
      title={`还原度：${info.label}\n${info.detail}\nL1 网络流结构化 → L2 DOM 快照 → L3 本地资源 → L4 截图兜底`}
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full px-2 text-[12px] font-medium',
        info.level === 'structured' ? 'bg-status-online/10 text-status-online-ink' : info.level === 'snapshot' ? 'bg-info-50 text-info-700' : 'bg-status-attention/12 text-status-attention-ink'
      )}
    >
      <Icon className="size-3" aria-hidden />
      {info.label}
    </span>
  )
}

/* ------------------------------------------------------------------ 复制 */

export function messagePlainText(m: LzMessage): string {
  return m.blocks
    .map((b) => {
      switch (b.kind) {
        case 'markdown':
          return b.text
        case 'code':
          return `\`\`\`${b.lang}\n${b.code}\n\`\`\``
        case 'artifact':
          return `\`\`\`${b.lang ?? b.type}\n${b.source}\n\`\`\``
        case 'diagram':
          return `\`\`\`${b.engine}\n${b.source}\n\`\`\``
        case 'citations':
          return b.items.map((c, i) => `[${c.index ?? i + 1}] ${c.title} ${c.url}`).join('\n')
        case 'error':
          return b.message
        default:
          return ''
      }
    })
    .filter(Boolean)
    .join('\n\n')
}

function ActionButton({ label, onClick, children }: { label: string; onClick?: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="press-icon grid size-7 place-items-center rounded-full text-ink-muted hover:bg-hover hover:text-ink [&_svg]:size-3.5"
    >
      {children}
    </button>
  )
}

/* ------------------------------------------------------------------ 行 */

function TypingDots() {
  return (
    <div className="inline-flex h-9 items-center gap-1 rounded-2xl rounded-tl-md bg-bubble px-3.5">
      {[0, 150, 300].map((d) => (
        <span key={d} className="size-1.5 animate-typing rounded-full bg-ink-muted" style={{ animationDelay: `${d}ms` }} />
      ))}
    </div>
  )
}

function AssistantActions({ m }: { m: LzMessage }) {
  const accounts = useAccounts((s) => s.accounts)
  const [copied, setCopied] = useState(false)
  const others = accounts.filter((a) => a.enabled && a.id !== m.accountId)
  const fid = fidelityOf(m.blocks)
  const shown = useDisplayBlocks(m)
  const copy = () => {
    void navigator.clipboard.writeText(messagePlainText({ ...m, blocks: shown })).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    })
  }
  return (
    <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
      <ActionButton label={copied ? '已复制' : '复制'} onClick={copy}>
        {copied ? <Check className="text-status-online" /> : <Copy />}
      </ActionButton>
      <ActionButton label="重新生成" onClick={() => void useChat.getState().regenerate(m.id)}>
        <RefreshCw />
      </ActionButton>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            aria-label="换个 AI 再问"
            title="换个 AI 再问"
            disabled={others.length === 0}
            className="press-icon grid size-7 place-items-center rounded-full text-ink-muted hover:bg-hover hover:text-ink disabled:opacity-35 data-[state=open]:bg-hover [&_svg]:size-3.5"
          >
            <Repeat2 />
          </button>
        </MenuTrigger>
        <MenuContent align="start" className="w-72">
          <MenuLabel>换个 AI 再问</MenuLabel>
          {others.map((a) => (
            <MenuItem key={a.id} onSelect={() => void useChat.getState().askOther(m.id, a.id)}>
              <BrandLogo brand={a.platform} px={20} />
              <span className="min-w-0 flex-1 truncate">{accountTitle(a, accounts)}</span>
              <StatusDot status={accountConn(a)} className="size-1.5" />
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {m.accountId && (
        <ActionButton label="查看原网页" onClick={() => useUi.getState().showNative(m.accountId!, m.nativeUrl)}>
          <ExternalLink />
        </ActionButton>
      )}
      {fid && !isLive(m) && (
        <span className="ml-1">
          <FidelityMark info={fid} />
        </span>
      )}
    </div>
  )
}

/** AI 消息显示的时间：AI 开始生成（首字）的时间；旧消息按调度时间 + 首字延迟近似 */
function aiTime(m: LzMessage): number {
  if (m.firstTokenAt) return m.firstTokenAt
  if (m.firstTokenMs != null) return (m.sentAt ?? m.createdAt) + m.firstTokenMs
  return m.sentAt ?? m.createdAt
}

function aiTimeTitle(m: LzMessage): string {
  const parts = [`调度 ${formatFullTime(m.createdAt)}`]
  if (m.sentAt) parts.push(`发送 ${formatFullTime(m.sentAt)}`)
  if (m.firstTokenAt) parts.push(`开始生成 ${formatFullTime(m.firstTokenAt)}`)
  else if (m.firstTokenMs != null) parts.push(`开始生成 约 ${formatFullTime(aiTime(m))}`)
  return parts.join('\n')
}

function AssistantRow({ m }: { m: LzMessage }) {
  const allAccounts = useAccounts((s) => s.accounts)
  const account = allAccounts.find((a) => a.id === m.accountId)
  const live = isLive(m)
  const platformLabel = m.direct ? '荔枝Pro' : m.platform ? PLATFORM_LABEL[m.platform] : '网页 AI'
  const who = account ? accountName(account, allAccounts) : m.accountId ? '已删除账号' : ''
  const hasThinkingOnly = m.blocks.length > 0 && m.blocks.every((b) => b.kind === 'thinking')
  const timing = [m.firstTokenMs != null ? `首字 ${formatDuration(m.firstTokenMs)}` : '', !live && m.durationMs != null ? `耗时 ${formatDuration(m.durationMs)}` : '']
    .filter(Boolean)
    .join(' · ')

  return (
    <article className={cn('group/msg mx-auto flex w-full max-w-[720px] items-start gap-3 animate-veil-in', !live && 'lz-msg-ended')}>
      <div className="pt-0.5">
        <BrandLogo brand={m.platform ?? 'app'} px={28} className={cn(live && 'ring-2 ring-status-online/40 animate-pulse')} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <div className="mb-1.5 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
          <span className="text-[14px] font-semibold text-ink">
            {platformLabel}
            {who ? ` · ${who}` : ''}
          </span>
          <MsgTime ts={aiTime(m)} title={aiTimeTitle(m)} />
          <span className="rounded-full bg-sunken px-2 py-1 text-[12px] leading-none font-medium text-ink-secondary">{m.direct ? '直接派单' : '网页 AI'}</span>
          {m.model && (
            <span className="rounded-full bg-info-50 px-2 py-1 text-[12px] leading-none font-medium text-info-700" title="正文来自网页原生回复">
              原生 · {m.model}
            </span>
          )}
          {timing && <span className="text-[12px] text-ink-secondary tabular-nums">{timing}</span>}
          {live && <span className="shimmer-text text-[12px]">{m.blocks.length === 0 ? '等待回复…' : hasThinkingOnly ? '思考中…' : '生成中…'}</span>}
          {m.status === 'stopped' && <span className="text-[12px] text-ink-secondary">已停止</span>}
        </div>

        {m.blocks.length > 0 ? (
          <div className={cn('w-full min-w-0', live && 'lz-streaming')}>
            <AssistantBody message={m} streaming={live} />
          </div>
        ) : (
          live && <TypingDots />
        )}

        {m.status === 'error' && (
          <div role="alert" className="mt-1.5 flex max-w-[78%] items-start gap-2 rounded-xl border border-status-error/30 bg-status-error/8 px-3 py-1.5 text-[12px] leading-[18px] text-status-error-ink">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{m.error || '回复失败。点下方「重新生成」，或用「换个 AI 再问」。'}</span>
          </div>
        )}

        {!live && <AssistantActions m={m} />}
      </div>
    </article>
  )
}

function UserRow({ m }: { m: LzMessage }) {
  const g = m.group
  return (
    <div className={cn('group/msg mx-auto flex w-full max-w-[720px] flex-col items-end gap-1.5 animate-veil-in', !isLive(m) && 'lz-msg-row')}>
      <div className="max-w-[min(78%,560px)] rounded-[18px] bg-bubble px-3.5 py-[9px] text-[15px] leading-[1.6] text-ink [overflow-wrap:anywhere] [text-wrap:pretty]">
        <UserBody message={m} />
      </div>
      <div className="flex max-w-[78%] min-w-0 items-center gap-1.5 pr-1 text-[12px] text-ink-secondary">
        {g && (
          <span className="min-w-0 truncate" title={g.skipped?.length ? `跳过：${g.skipped.join('、')}` : undefined}>
            {g.groupId === '__all' ? '同时对话 · 发给全部账号' : (PLATFORMS as readonly string[]).includes(g.groupId) ? `发给 ${g.name} 组 · ${g.mode === 'all' ? '同时回答' : '轮询回答'}` : `发给分组「${g.name}」 · ${g.mode === 'all' ? '同时回答' : '轮询回答'}`}
            {g.skipped?.length ? <span className="text-status-attention-ink"> · 跳过 {g.skipped.length} 个：{g.skipped.join('、')}</span> : null}
          </span>
        )}
        <MsgTime ts={m.createdAt} className="shrink-0" />
      </div>
    </div>
  )
}

export const MessageRow = memo(function MessageRow({ m }: { m: LzMessage }) {
  // 执行结果回传、派单提醒是荔枝Pro与 AI 之间的沟通：对话框里不单独显示（回传状态并进任务卡片，提醒由派单卡说明）
  if (m.role === 'user') return m.relay || m.lizhiNote ? null : <UserRow m={m} />
  if (m.role === 'system') {
    return <p className="lz-msg-row mx-auto max-w-[680px] text-center text-[12px] text-ink-secondary">{messagePlainText(m) || m.dispatchNote}</p>
  }
  return (
    // 已结束的消息：屏幕外的整行跳过渲染（content-visibility），其中的动画也随之停止
    <div className={cn('flex flex-col gap-4', !isLive(m) && 'lz-msg-row')}>
      {m.dispatchNote && (
        <p className="mx-auto flex max-w-[680px] items-center gap-2 text-center text-[12px] text-ink-secondary before:h-px before:w-10 before:shrink-0 before:bg-line-strong after:h-px after:w-10 after:shrink-0 after:bg-line-strong">
          <span className="min-w-0">
            {m.dispatchNote} <MsgTime ts={m.createdAt} className="ml-1" />
          </span>
        </p>
      )}
      <AssistantRow m={m} />
    </div>
  )
})
