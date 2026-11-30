/**
 * 任务的通用小部件：状态胶囊、状态图标、步骤流、消息里的紧凑任务卡。
 */
import { useState } from 'react'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Clock3,
  FileDiff,
  Info,
  ListChecks,
  Loader2,
  MessageSquareText,
  Pause,
  ShieldQuestion,
  Terminal,
  Wrench,
  XCircle
} from 'lucide-react'
import type { DispatchCardChoice, LzBlock, LzMessage, LzTask, TaskStatus, TaskStep } from '@shared/types'
import { codeFromPlaceholderNotice, isAutoPlaceholderNotice } from '@shared/taskcode'
import { lz } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { formatDuration } from '@/lib/format'
import { useAgents, useChat, useTasks, useUi } from '@/store/stores'
import { BrandLogo, brandForAgent } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { StatusBadge, type ConnectionStatus } from '@/ui/Status'

export const TASK_STATUS_TEXT: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '等待审批',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过'
}

export function taskConn(s: TaskStatus): ConnectionStatus {
  switch (s) {
    case 'done':
      return 'online'
    case 'running':
    case 'queued':
      return 'busy'
    case 'waiting_approval':
      return 'attention'
    case 'failed':
      return 'error'
    default:
      return 'offline'
  }
}

export function TaskStatusBadge({ status, className }: { status: TaskStatus; className?: string }) {
  return <StatusBadge status={taskConn(status)} label={TASK_STATUS_TEXT[status]} className={className} />
}

/** 圆形状态图标（任务列表左侧） */
export function TaskStatusIcon({ status, className }: { status: TaskStatus; className?: string }) {
  const base = cn('grid size-7 shrink-0 place-items-center rounded-full', className)
  switch (status) {
    case 'done':
      return (
        <span className={cn(base, 'bg-status-online/10 text-status-online')}>
          <CheckCircle2 className="size-4" />
        </span>
      )
    case 'failed':
      return (
        <span className={cn(base, 'bg-status-error/10 text-status-error')}>
          <XCircle className="size-4" />
        </span>
      )
    case 'running':
      return (
        <span className={cn(base, 'bg-status-busy/10 text-status-busy')}>
          <Loader2 className="size-4 animate-spin" />
        </span>
      )
    case 'waiting_approval':
      return (
        <span className={cn(base, 'bg-status-attention/12 text-status-attention')}>
          <ShieldQuestion className="size-4" />
        </span>
      )
    case 'queued':
      return (
        <span className={cn(base, 'bg-sunken text-ink-muted')}>
          <Clock3 className="size-4" />
        </span>
      )
    default:
      return (
        <span className={cn(base, 'bg-sunken text-ink-muted')}>
          <CircleDashed className="size-4" />
        </span>
      )
  }
}

function formatClock(ts: number): string {
  const d = new Date(ts)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

/** 任务耗时（运行中按当前时间计） */
export function taskElapsed(t: LzTask, now = Date.now()): string {
  if (!t.startedAt) return ''
  return formatDuration((t.endedAt ?? now) - t.startedAt)
}

/* ------------------------------------------------------------------ 步骤流 */

const STEP_ICON: Record<TaskStep['kind'], typeof Info> = {
  plan: ListChecks,
  message: MessageSquareText,
  tool: Wrench,
  log: Terminal,
  permission: ShieldQuestion,
  diff: FileDiff,
  result: CheckCircle2
}

function DiffText({ text }: { text: string }) {
  return (
    <pre className="max-h-72 overflow-auto rounded-lg bg-sunken/60 px-2.5 py-2 font-mono text-[12px] leading-[17px]">
      {text.split('\n').map((line, i) => (
        <div
          key={i}
          className={cn(
            'whitespace-pre',
            line.startsWith('+') && !line.startsWith('+++') && 'bg-status-online/10 text-status-online-ink',
            line.startsWith('-') && !line.startsWith('---') && 'bg-status-error/8 text-status-error-ink',
            line.startsWith('@@') && 'text-info-700'
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

function StepBody({ step }: { step: TaskStep }) {
  const text = step.text ?? ''
  if (!text) return null
  switch (step.kind) {
    case 'plan':
      return (
        <ul className="flex flex-col gap-0.5 text-[12px] leading-[18px] text-ink-secondary">
          {text
            .split('\n')
            .filter(Boolean)
            .map((l, i) => {
              const done = /^\s*(\[x\]|✓|✔)/i.test(l)
              return (
                <li key={i} className="flex items-start gap-1.5">
                  <span className={cn('mt-[5px] size-2 shrink-0 rounded-full border', done ? 'border-status-online bg-status-online' : 'border-line-strong')} />
                  <span className={cn(done && 'text-ink-muted line-through')}>{l.replace(/^\s*(\[[ x]\]|[-*✓✔]|\d+\.)\s*/i, '')}</span>
                </li>
              )
            })}
        </ul>
      )
    case 'diff':
      return <DiffText text={text} />
    case 'log':
    case 'tool':
      return <pre className="max-h-56 overflow-auto rounded-lg bg-sunken/60 px-2.5 py-2 font-mono text-[12px] leading-[17px] whitespace-pre-wrap text-ink-secondary">{text}</pre>
    default:
      return <p className="text-[12.5px] leading-[19px] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{text}</p>
  }
}

function StepRow({ task, step, last }: { task: LzTask; step: TaskStep; last: boolean }) {
  const collapsible = step.kind === 'tool' || step.kind === 'log' || step.kind === 'diff'
  const [open, setOpen] = useState(!collapsible || step.status === 'running')
  const [busy, setBusy] = useState(false)
  const Icon = STEP_ICON[step.kind]
  const awaiting = step.kind === 'permission' && task.status === 'waiting_approval' && step.status !== 'done' && step.status !== 'error'
  const approve = (allow: boolean) => {
    setBusy(true)
    void lz()
      ?.tasks.approve(task.id, step.id, allow)
      .finally(() => setBusy(false))
  }
  return (
    <li className="relative flex gap-2.5 pb-1.5 last:pb-0">
      {!last && <span className="absolute top-[22px] bottom-0 left-[9.5px] w-px bg-line-strong" aria-hidden />}
      <span
        className={cn(
          'relative z-[1] grid size-5 shrink-0 place-items-center rounded-full',
          step.status === 'error' ? 'bg-status-error/10 text-status-error-ink' : step.status === 'running' ? 'bg-status-busy/12 text-status-busy-ink' : step.kind === 'permission' ? 'bg-status-attention/12 text-status-attention-ink' : step.status === 'done' || step.kind === 'result' ? 'bg-status-online/10 text-status-online-ink' : 'bg-sunken text-ink-secondary'
        )}
      >
        {step.status === 'running' ? <Loader2 className="size-3 animate-spin" /> : <Icon className="size-3" />}
      </span>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          disabled={!collapsible || !step.text}
          aria-expanded={collapsible && step.text ? open : undefined}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-5 w-full min-w-0 items-center gap-2 rounded-md text-left text-[13px] enabled:hover:bg-hover disabled:cursor-default"
        >
          <span className={cn('shrink-0 font-medium whitespace-nowrap', step.kind === 'result' ? 'text-status-online-ink' : 'text-ink')}>{step.title || STEP_TITLE[step.kind]}</span>
          {collapsible && step.text && !open && (
            <code className="min-w-0 truncate rounded-[5px] bg-sunken px-1.5 py-0.5 font-mono text-[12px] text-ink">{step.text.split('\n')[0]}</code>
          )}
          {step.status === 'error' && <span className="shrink-0 text-[12px] text-status-error-ink">失败</span>}
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[12px] text-ink-secondary tabular-nums">
            {step.at ? formatClock(step.at) : null}
            {collapsible && step.text && <ChevronDown aria-hidden className={cn('size-3 text-ink-muted transition-transform', open && 'rotate-180')} />}
          </span>
        </button>
        {open && (
          <div className="mt-1">
            <StepBody step={step} />
          </div>
        )}
        {awaiting && (
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => approve(true)}>
              允许
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => approve(false)}>
              拒绝
            </Button>
          </div>
        )}
      </div>
    </li>
  )
}

const STEP_TITLE: Record<TaskStep['kind'], string> = {
  plan: '执行计划',
  message: '消息',
  tool: '工具调用',
  log: '日志',
  permission: '权限请求',
  diff: '文件改动',
  result: '结果'
}

export function TaskSteps({ task, limit }: { task: LzTask; limit?: number }) {
  const steps = limit ? task.log.slice(-limit) : task.log
  if (steps.length === 0) {
    return <p className="text-[12px] text-ink-muted">{task.status === 'queued' ? '排队中，尚未开始执行…' : '暂无步骤'}</p>
  }
  return (
    <ol className="flex flex-col">
      {limit && task.log.length > limit && <li className="pb-2 text-[12px] text-ink-secondary">…前面还有 {task.log.length - limit} 步</li>}
      {steps.map((s, i) => (
        <StepRow key={s.id} task={task} step={s} last={i === steps.length - 1} />
      ))}
    </ol>
  )
}

/* ------------------------------------------------------------------ 消息里的紧凑任务卡（TaskBlockSlot 的渲染） */

/**
 * 这一批任务的「执行结果回传」状态（并进任务卡片显示，对话里不再单独出现回传消息）。
 * 只在这一批的最后一张卡片上显示；返回一行文字，没有回传时返回空串。
 */
/** 回传信息：本任务所在那一批回传的摘要、原文与发出时间（原文 = 荔枝Pro发给网页 AI 的那条回传消息） */
export interface RelayInfo {
  line: string
  /** 只有这一批最后一张卡片显示回传行 */
  lastOfBatch: boolean
  text: string
  sentAt: number
  failed: boolean
}

export function relayInfo(list: LzMessage[], taskId: string): RelayInfo | null {
  const i = list.findIndex((m) => m.role === 'user' && !!m.relay?.taskIds.includes(taskId))
  if (i < 0) return null
  const msg = list[i]!
  const r = msg.relay!
  const reply = list.slice(i + 1).find((m) => m.role === 'assistant')
  const state = !reply
    ? '已回传 AI'
    : reply.status === 'pending' || reply.status === 'streaming'
      ? 'AI 分析中…'
      : reply.status === 'done'
        ? 'AI 已汇报'
        : reply.status === 'stopped'
          ? 'AI 分析已停止'
          : `AI 分析失败${reply.error ? `：${reply.error}` : ''}`
  const line = [`第 ${r.round}/${r.maxRounds} 轮`, `完成 ${r.done}`, r.failed ? `失败 ${r.failed}` : '', state].filter(Boolean).join(' · ')
  const text = msg.blocks
    .map((b) => (b.kind === 'markdown' ? b.text : ''))
    .filter(Boolean)
    .join('\n\n')
  return { line, lastOfBatch: r.taskIds[r.taskIds.length - 1] === taskId, text, sentAt: msg.createdAt, failed: Boolean(reply && reply.status === 'error') }
}

function useRelayLineForCard(task: LzTask | undefined): string {
  return useChat((s) => {
    if (!task) return ''
    const info = relayInfo(s.messages[task.conversationId] ?? [], task.id)
    return info && info.lastOfBatch ? info.line : ''
  })
}

/** 占位符提示对应的消息：按本轮任务码找到它（id + 是否已经派出任务卡） */
function usePlaceholderTarget(code: string | null): { id: string; dispatched: boolean } {
  const id = useChat((s) => {
    if (!code) return ''
    for (const list of Object.values(s.messages)) {
      for (const m of list) if (m.role === 'assistant' && m.taskCode === code) return m.id
    }
    return ''
  })
  const dispatched = useChat((s) => {
    if (!id) return false
    for (const list of Object.values(s.messages)) {
      const m = list.find((x) => x.id === id)
      if (m) return m.blocks.some((b) => b.kind === 'task')
    }
    return false
  })
  return { id, dispatched }
}

/**
 * 派单提示卡，与任务卡同样的白色卡片：
 * - 未派单的原因（任务码不符、格式不对、当前停止派单…）；占位符任务单不满足自动派单条件时另带「确认派单」；
 * - 信息提示：任务码写成了占位符、已按本轮码自动派单（不显示按钮）。
 */
export function DispatchNoticeCard({ message }: { message: string }) {
  if (isAutoPlaceholderNotice(message)) {
    return (
      <div className="my-1.5 flex w-full max-w-[520px] items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5 shadow-soft">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sunken text-status-online" aria-hidden>
          <Check className="size-3.5" strokeWidth={3} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">已自动派单</span>
          <span className="block text-[13px] leading-[1.45] text-ink-secondary [overflow-wrap:anywhere]">{message}</span>
        </span>
      </div>
    )
  }
  return <PendingNoticeCard message={message} />
}

/** 未派单提示（含占位符任务单的「确认派单」） */
function PendingNoticeCard({ message }: { message: string }) {
  const code = codeFromPlaceholderNotice(message)
  const target = usePlaceholderTarget(code)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const sent = done || target.dispatched
  const confirm = () => {
    const api = lz()
    if (!api || !target.id || busy || sent) return
    setBusy(true)
    setError('')
    api.tasks
      .forceDispatch(target.id)
      .then((r) => {
        if (r.ok) setDone(true)
        else setError(r.error ?? '派单失败')
      })
      .catch((e: unknown) => setError((e as Error)?.message ?? '派单失败'))
      .finally(() => setBusy(false))
  }
  return (
    <div className="my-1.5 flex w-full max-w-[520px] items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5 shadow-soft">
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sunken text-ink-secondary" aria-hidden>
        <Pause className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold text-ink">未派单</span>
        <span className="block text-[13px] leading-[1.45] text-ink-secondary [overflow-wrap:anywhere]">{message}</span>
        {error && <span className="mt-0.5 block text-[12px] leading-[1.45] text-status-error-ink [overflow-wrap:anywhere]">{error}</span>}
      </span>
      {code && (
        <Button
          variant="primary"
          size="sm"
          disabled={!target.id || busy || sent || !!error}
          title={sent ? '已按本轮任务码派单' : !target.id ? '找不到这条回复' : '把占位符当作本轮任务码，派发这条回复里的任务单'}
          onClick={confirm}
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : sent ? <Check aria-hidden /> : null}
          {sent ? '已派单' : '确认派单'}
        </Button>
      )}
    </div>
  )
}

type CardBlock = Extract<LzBlock, { kind: 'error' }>

/** 消息里的某个派单卡块（随 chat:message 更新） */
function useCardBlock(conversationId: string, messageId: string, blockId: string): CardBlock | undefined {
  return useChat((s) => {
    const m = s.messages[conversationId]?.find((x) => x.id === messageId)
    const b = m?.blocks.find((x) => x.id === blockId)
    return b?.kind === 'error' ? b : undefined
  })
}

/** 卡片按钮文案（[主按钮, 次按钮]） */
const CARD_BUTTONS: Record<'ask' | 'must_failed', [{ choice: DispatchCardChoice; label: string; title: string }, { choice: DispatchCardChoice; label: string; title: string }]> = {
  ask: [
    { choice: 'confirm', label: '交给 Agent', title: '让这个 AI 直接输出任务单，派给执行 Agent' },
    { choice: 'dismiss', label: '不用', title: '不交给 Agent，收起这张卡片' }
  ],
  must_failed: [
    { choice: 'direct', label: '直接交给 Agent', title: '跳过网页 AI，把你的原话直接派给当前选择的执行 Agent（自动时用默认 Agent）' },
    { choice: 'other', label: '换个 AI 再问', title: '把你的原话发给另一个网页 AI（优先其他平台）' }
  ]
}

/**
 * 带按钮的派单卡（与未派单提示卡同样的白色卡片）：
 * - ask：AI 反问「要交给本地 Agent 执行吗」→「交给 Agent」/「不用」；
 * - must_failed：必须派单、自动提醒后仍没派 →「直接交给 Agent」/「换个 AI 再问」；
 * - nudged：信息提示，已自动提醒 AI 重新输出任务单。
 * 点后禁用防重复，结果（已派单 / 已发送 / 失败原因）写回消息并显示在卡片里。
 */
export function DispatchActionCard({ conversationId, messageId, blockId }: { conversationId: string; messageId: string; blockId: string }) {
  const block = useCardBlock(conversationId, messageId, blockId)
  const [busy, setBusy] = useState<DispatchCardChoice | null>(null)
  const [localError, setLocalError] = useState('')
  if (!block) return null
  const action = block.action
  if (action === 'nudged') {
    return (
      <div className="my-1.5 flex w-full max-w-[520px] items-center gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5 shadow-soft">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-sunken text-status-busy" aria-hidden>
          <Info className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">{block.title ?? '已提醒 AI 重新派单'}</span>
          <span className="block text-[13px] leading-[1.45] text-ink-secondary [overflow-wrap:anywhere]">{block.message}</span>
        </span>
      </div>
    )
  }
  if (action !== 'ask' && action !== 'must_failed') return <DispatchNoticeCard message={block.message} />
  if (block.dismissed) {
    return (
      <p className="my-1 text-[12px] text-ink-secondary" title={`${block.title ?? ''}\n${block.message}`}>
        已选择不交给 Agent
      </p>
    )
  }
  const result = block.result
  const settled = !!result?.ok
  const error = localError || (result && !result.ok ? result.text : '')
  const buttons = CARD_BUTTONS[action]
  const press = (choice: DispatchCardChoice) => {
    const api = lz()
    if (!api || busy || settled) return
    setBusy(choice)
    setLocalError('')
    api.tasks
      .cardAction(messageId, blockId, choice)
      .then((r) => {
        if (!r.ok) setLocalError(r.text || '操作失败')
      })
      .catch((e: unknown) => setLocalError((e as Error)?.message ?? '操作失败'))
      .finally(() => setBusy(null))
  }
  const Icon = action === 'ask' ? ShieldQuestion : Pause
  return (
    <div className="my-1.5 flex w-full max-w-[520px] flex-col gap-2 rounded-2xl border border-line bg-surface px-3 py-2.5 shadow-soft">
      <div className="flex items-center gap-3">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-full bg-sunken', settled ? 'text-status-online' : action === 'ask' ? 'text-status-attention' : 'text-ink-secondary')} aria-hidden>
          {settled ? <Check className="size-3.5" strokeWidth={3} /> : <Icon className="size-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold text-ink">{block.title ?? (action === 'ask' ? 'AI 在问：要交给本地 Agent 执行吗？' : '未派单')}</span>
          <span className="block text-[13px] leading-[1.45] text-ink-secondary [overflow-wrap:anywhere]">{block.message}</span>
          {settled && <span className="mt-0.5 block text-[12px] leading-[1.45] font-medium text-status-online-ink [overflow-wrap:anywhere]">{result!.text}</span>}
          {!settled && error && <span className="mt-0.5 block text-[12px] leading-[1.45] text-status-error-ink [overflow-wrap:anywhere]">{error}</span>}
        </span>
      </div>
      {!settled && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {[buttons[1], buttons[0]].map((b, i) => (
            <Button key={b.choice} variant={i === 1 ? 'primary' : 'secondary'} size="sm" disabled={!!busy} title={b.title} onClick={() => press(b.choice)}>
              {busy === b.choice ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {b.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

export function TaskInlineCard({ taskId }: { taskId: string }) {
  const task = useTasks((s) => s.tasks[taskId])
  const relayLine = useRelayLineForCard(task)
  const agent = useAgents((s) => s.agents.find((a) => a.id === task?.agentId))
  const selected = useTasks((s) => s.selectedTaskId === taskId)
  const [open, setOpen] = useState(false)
  if (!task) {
    return (
      <div className="my-1.5 inline-flex max-w-[520px] items-center gap-2 rounded-2xl border border-line bg-surface px-3 py-2.5 text-[13px] text-ink-secondary shadow-soft">
        <Loader2 className="size-3.5 animate-spin text-status-busy" /> 正在生成执行任务单…
      </div>
    )
  }
  const running = task.status === 'running' || task.status === 'queued'
  const openInCenter = () => {
    useTasks.getState().select(task.id)
    useUi.getState().toggleTaskCenter(true)
  }
  const relayFailed = relayLine.includes('失败')
  return (
    <div data-task-card={task.id} className={cn('my-1.5 w-full max-w-[520px] scroll-my-6 overflow-hidden rounded-2xl border bg-surface shadow-soft transition-shadow', selected ? 'border-status-online ring-2 ring-status-online/20' : 'border-line')}>
      <div className="flex items-center gap-3 p-3">
        <span className="relative shrink-0">
          <BrandLogo brand={brandForAgent(agent)} px={36} />
          {running && (
            <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full bg-surface ring-1 ring-line">
              <Loader2 className="size-3 animate-spin text-status-busy" aria-hidden />
            </span>
          )}
          {task.status === 'done' && (
            <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full bg-surface">
              <Check className="size-3 text-status-online" strokeWidth={3} aria-hidden />
            </span>
          )}
        </span>
        <button type="button" onClick={openInCenter} className="min-w-0 flex-1 rounded-lg text-left" title="在任务中心查看">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-[14px] font-semibold text-ink">{task.title}</span>
            {task.code && <span className="shrink-0 rounded-md bg-sunken px-1.5 py-1 font-mono text-[12px] leading-none tracking-[0.02em] text-ink-secondary tabular-nums">{task.code}</span>}
          </span>
          <span className="mt-0.5 block truncate text-[13px] text-ink-secondary tabular-nums">
            {agent?.name ?? '执行 Agent'}
            {task.log.length ? ` · ${task.log.length} 步` : ''}
            {taskElapsed(task) ? ` · ${taskElapsed(task)}` : ''}
          </span>
        </button>
        <TaskStatusBadge status={task.status} className="h-6 pr-2.5 pl-2 text-[12px] font-semibold" />
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? '收起步骤' : '展开步骤'}
          onClick={() => setOpen((v) => !v)}
          className="press-icon grid size-7 shrink-0 place-items-center rounded-full text-ink-secondary hover:bg-hover hover:text-ink"
        >
          <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {relayLine && (
        <div className="flex items-start gap-2 border-t border-line px-3 pt-[9px] pb-2.5 text-[12px] leading-[1.45] text-ink-secondary">
          {relayLine.includes('分析中') ? (
            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-status-busy" aria-hidden />
          ) : relayFailed ? (
            <XCircle className="mt-0.5 size-3.5 shrink-0 text-status-error" aria-hidden />
          ) : (
            <Check className="mt-0.5 size-3.5 shrink-0 text-status-online" aria-hidden />
          )}
          <span className={cn('min-w-0 flex-1 [overflow-wrap:anywhere]', relayFailed && 'text-status-error-ink')}>执行结果回传 · {relayLine}</span>
          <button type="button" onClick={openInCenter} className="press ml-auto inline-flex shrink-0 items-center gap-0.5 rounded-md px-0.5 font-medium whitespace-nowrap text-status-online-ink underline decoration-1 underline-offset-2 hover:decoration-2">
            在任务中心查看 <ChevronRight className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
      {open && (
        <div className="border-t border-line px-3.5 py-3">
          <TaskSteps task={task} limit={12} />
          {task.summary && <p className="mt-2 rounded-lg bg-status-online/8 px-2.5 py-1.5 text-[12px] leading-[18px] text-status-online-ink">{task.summary}</p>}
        </div>
      )}
    </div>
  )
}
