/**
 * 右栏「任务中心」：
 *   - 展开：标题栏（标题 · 摘要 · 本会话/全部 · 停止全部 · 收起）→ 状态筛选（独占一行、四段等分）→ 任务列表（手风琴，唯一滚动区）→ 底部常驻栏（不滚动）：
 *     点任务行在行下展开详情（失败原因 / 目标 / 步骤 / 验收 / 执行过程 / 总结 / 回传原文 / 取消·重试），再点折叠；
 *     同时只展开一条（展开项 = useTasks.selectedTaskId），展开的行吸顶；失败 / 取消行默认折叠，行上只留徽标 + 图标式重试。
 *     底部栏：左边时间（选中任务的，或当前列表里最近结束的），右边「在对话中定位」（未选中时灰色禁用）。
 *   - 收起：窄栏（打开按钮 + 任务数、任务列表入口、执行 Agent 头像与在线状态）。
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, ChevronRight, Copy, List, Octagon, PanelRight, RotateCcw, Square } from 'lucide-react'
import type { LzMessage, LzTask } from '@shared/types'
import { lz } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { formatFullTime, formatRelative } from '@/lib/format'
import { agentConn, DRIVER_LABEL } from '@/chat/logic'
import { useAgents, useChat, useTasks, useUi } from '@/store/stores'
import { TASK_CENTER_WIDTH } from '@/layout/panelWidth'
import { ResizeHandle } from '@/layout/ResizeHandle'
import { usePanelLayout } from '@/layout/usePanelLayout'
import { BrandLogo, brandForAgent } from '@/ui/BrandLogo'
import { Button } from '@/ui/Button'
import { ConfirmDialog } from '@/ui/Dialog'
import { IconButton } from '@/ui/IconButton'
import { StatusDot } from '@/ui/Status'
import { relayInfo, TaskStatusBadge, TaskStatusIcon, TaskSteps, taskElapsed } from './taskParts'
import { EXPAND_MS, isLiveStatus, matchesFilter, nextExpanded, revealView, rowView, scrollPlan, type StatusFilter } from './accordion'
import { footerView, locateTitle } from './footer'

const EMPTY_MESSAGES: LzMessage[] = []

/** 运行中的任务每秒刷新一次耗时 */
function useTicker(active: boolean) {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setN((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [active])
}


/**
 * 胶囊分段（筛选用，选中项为中性填充；只有顶栏「对话|原网页」用绿色）。
 * stretch：占满整行、各段等分（flex-1，文字居中）；极窄时段内「名称 / 数字」换行而不是被裁切。
 */
function Seg<T extends string>({ value, onChange, options, label, stretch, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; n?: number }[]; label: string; stretch?: boolean; className?: string }) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        'overflow-hidden rounded-full shadow-[inset_0_0_0_1px_var(--color-line-strong)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-status-online has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-canvas',
        stretch ? 'flex min-h-7 w-full' : 'inline-flex h-7 shrink-0',
        className
      )}
    >
      {options.map((o, i) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cn(
              'press inline-flex items-center text-[12px] outline-none',
              stretch ? 'min-w-0 flex-1 basis-0 flex-wrap content-center justify-center gap-x-1 px-1 py-0.5 text-center leading-[1.25]' : 'h-full gap-1 px-2.5 whitespace-nowrap',
              i > 0 && 'shadow-[inset_1px_0_0_var(--color-line-strong)]',
              on ? 'bg-active font-semibold text-ink' : 'font-medium text-ink-secondary hover:bg-hover hover:text-ink'
            )}
          >
            <span className="whitespace-nowrap">{o.label}</span>
            {o.n != null && <span className="whitespace-nowrap text-ink-secondary tabular-nums">{o.n}</span>}
          </button>
        )
      })}
    </div>
  )
}

/**
 * 展开 / 收起动画：grid-template-rows 0fr ↔ 1fr（约 150ms）；收起动画结束后才卸载详情。
 * 返回 [是否挂载详情, 是否处于展开高度]。
 */
function useExpandAnim(expanded: boolean): [boolean, boolean] {
  const [mounted, setMounted] = useState(expanded)
  const [shown, setShown] = useState(expanded)
  useEffect(() => {
    if (expanded) {
      setMounted(true)
      const raf = requestAnimationFrame(() => setShown(true))
      return () => cancelAnimationFrame(raf)
    }
    setShown(false)
    const t = setTimeout(() => setMounted(false), EXPAND_MS + 30)
    return () => clearTimeout(t)
  }, [expanded])
  return [mounted, shown]
}

function TaskRow({ task, expandedId, onToggle }: { task: LzTask; expandedId: string | null; onToggle: () => void }) {
  const agent = useAgents((s) => s.agents.find((a) => a.id === task.agentId))
  const [busy, setBusy] = useState(false)
  const elapsed = taskElapsed(task)
  const view = rowView(task, expandedId)
  const [mounted, shown] = useExpandAnim(view.expanded)
  const detailId = `lz-task-detail-${task.id}`
  const act = (fn: () => Promise<void> | undefined) => {
    setBusy(true)
    void Promise.resolve(fn()).finally(() => setBusy(false))
  }
  return (
    <li data-task-row={task.id} className="relative">
      {/* 行头：展开时吸顶（不透明底 + 选中色叠在上面） */}
      <div className={cn('rounded-xl', view.sticky && 'sticky top-0 z-[2] bg-surface shadow-[0_1px_0_var(--color-line)]')}>
        <div className={cn('relative flex items-start gap-2.5 rounded-xl px-2 py-[7px]', view.expanded ? 'bg-active' : 'hover:bg-hover')}>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={view.expanded}
            aria-controls={detailId}
            className="press flex min-w-0 flex-1 items-start gap-2.5 rounded-lg text-left before:absolute before:inset-0 before:rounded-xl"
          >
            <TaskStatusIcon status={task.status} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate text-[14px] font-semibold text-ink" title={task.title}>
                  {task.title}
                </span>
                {task.code && <span className="shrink-0 rounded-md bg-sunken px-1.5 py-1 font-mono text-[12px] leading-none tracking-[0.02em] text-ink-secondary tabular-nums">{task.code}</span>}
              </span>
              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] leading-[1.4] text-ink-secondary tabular-nums">
                <BrandLogo brand={brandForAgent(agent)} px={14} />
                <span className="truncate">
                  {agent?.name ?? '未知 Agent'}
                  {task.log.length ? ` · ${task.log.length} 步` : ''}
                  {elapsed ? ` · ${elapsed}` : ` · ${formatRelative(task.createdAt)}`}
                </span>
              </span>
            </span>
          </button>
          <span className="relative z-[1] flex shrink-0 items-center gap-1">
            <TaskStatusBadge status={task.status} className="h-6 px-2.5 text-[12px] font-semibold" />
            {view.cancelIcon && (
              <IconButton size="sm" label={`取消任务：${task.title}`} disabled={busy} onClick={() => act(() => lz()?.tasks.cancel(task.id))}>
                <Square />
              </IconButton>
            )}
            {view.retryIcon && (
              <IconButton size="sm" label={`重试任务：${task.title}`} disabled={busy} onClick={() => act(() => lz()?.tasks.retry(task.id))}>
                <RotateCcw />
              </IconButton>
            )}
          </span>
        </div>
      </div>
      <div
        id={detailId}
        aria-hidden={!view.expanded || undefined}
        className="grid transition-[grid-template-rows] ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: shown ? '1fr' : '0fr', transitionDuration: `${EXPAND_MS}ms` }}
      >
        <div className="min-h-0 overflow-hidden">{mounted && <TaskDetail task={task} reason={view.detailReason} />}</div>
      </div>
    </li>
  )
}

/** 回传原文：任务结果回传给网页 AI 的那条消息（只在该会话消息已加载时可见） */
function RelaySection({ task }: { task: LzTask }) {
  // 选择器只取稳定引用（消息数组），派生对象用 useMemo 计算：选择器每次返回新对象会让 zustand 无限重渲染（React #185）
  const list = useChat((s) => s.messages[task.conversationId])
  const info = useMemo(() => relayInfo(list ?? EMPTY_MESSAGES, task.id), [list, task.id])
  const [open, setOpen] = useState(true)
  const [copied, setCopied] = useState(false)
  if (!info) return null
  const lines = info.text ? info.text.split('\n').length : 0
  const copy = () => {
    void navigator.clipboard.writeText(info.text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    })
  }
  return (
    <section aria-label="回传原文" className="overflow-hidden rounded-xl border border-line bg-surface shadow-soft">
      <div className="flex items-center gap-2 py-2 pr-2 pl-3 text-[12px] text-ink-secondary tabular-nums">
        <button type="button" aria-expanded={open} aria-controls={`lz-relay-${task.id}`} onClick={() => setOpen((v) => !v)} className="press flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-[10px] px-1 text-left hover:bg-hover">
          <ChevronRight aria-hidden className={cn('size-3.5 text-ink-muted transition-transform duration-150', open && 'rotate-90')} />
          <span className="text-[13px] font-semibold whitespace-nowrap text-ink">回传原文</span>
          {info.text && <span>{info.text.length.toLocaleString()} 字</span>}
        </button>
        {info.text && (
          <Button size="sm" variant="secondary" aria-label="复制回传原文" onClick={copy} className="border-[0.5px] border-line-strong bg-surface shadow-soft">
            {copied ? <Check /> : <Copy />} {copied ? '已复制' : '复制'}
          </Button>
        )}
      </div>
      <div className="flex items-start gap-1.5 px-3 pb-2 text-[12px] text-ink-secondary tabular-nums">
        {info.failed ? <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0 text-status-error" /> : <Check aria-hidden className="mt-0.5 size-3 shrink-0 text-status-online" />}
        <span className={cn('min-w-0 [overflow-wrap:anywhere]', info.failed && 'text-status-error-ink')}>
          执行结果回传 · {info.line} · {formatFullTime(info.sentAt)} 发出
        </span>
      </div>
      {open &&
        (info.text ? (
          <div className="relative">
            <pre
              id={`lz-relay-${task.id}`}
              tabIndex={0}
              aria-label={`回传给网页 AI 的原文，共 ${lines} 行，可滚动`}
              className="max-h-[140px] overflow-auto overscroll-contain bg-sunken px-3 pt-2.5 pb-6 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]"
            >
              {info.text}
            </pre>
            {lines > 7 && (
              <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-end bg-gradient-to-b from-transparent to-[color-mix(in_srgb,var(--color-surface)_96%,var(--color-ink)_4%)] px-3 pb-1.5 text-[12px] text-ink-secondary tabular-nums">
                共 {lines} 行 · 滚动查看
              </span>
            )}
          </div>
        ) : (
          <p id={`lz-relay-${task.id}`} className="bg-sunken px-3 py-2 text-[12px] text-ink-secondary">这次回传没有文字内容。</p>
        ))}
    </section>
  )
}

/** 在对话中定位：切到任务所在会话并滚到它的任务卡 */
function locateInChat(task: LzTask) {
  const ui = useUi.getState()
  ui.closeSettings()
  ui.showNative(null)
  const go = () => document.querySelector(`[data-task-card="${CSS.escape(task.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  if (useChat.getState().activeId !== task.conversationId) void useChat.getState().select(task.conversationId).then(() => setTimeout(go, 120))
  else go()
}

/** 展开详情（在任务行正下方）：失败原因 → 轮次 / 目录 → 目标 / 步骤 / 验收 → 执行过程 / 总结 → 回传原文 → 取消 / 重试（时间与「在对话中定位」在底部常驻栏） */
function TaskDetail({ task, reason }: { task: LzTask; reason: string }) {
  const elapsed = taskElapsed(task)
  const live = isLiveStatus(task.status)
  const retryable = task.status === 'failed' || task.status === 'cancelled'
  return (
    <section aria-label={`任务详情：${task.title}`} className="flex flex-col gap-3 px-3 pt-2.5 pb-1">
      {reason && (
        <p className="flex items-start gap-1.5 rounded-xl bg-status-error/10 px-3 py-2 text-[13px] leading-[1.5] text-status-error-ink [overflow-wrap:anywhere]">
          <AlertTriangle aria-hidden className="mt-[3px] size-3.5 shrink-0" />
          <span className="min-w-0 whitespace-pre-wrap">{reason}</span>
        </p>
      )}
      <p className="text-[12px] text-ink-secondary tabular-nums [overflow-wrap:anywhere]" title={task.cwd}>
        第 {task.round} 轮{elapsed ? ` · ${elapsed}` : ''}
        {task.cwd ? ` · ${task.cwd}` : ''}
      </p>
      <section>
        <h4 className="mb-1 text-[12px] font-semibold text-ink-secondary">目标</h4>
        <p className="text-[13px] leading-[1.5] whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{task.goal}</p>
        {task.steps && task.steps.length > 0 && (
          <ol className="mt-1 list-decimal pl-[18px] text-[13px] leading-[1.5] text-ink-secondary">
            {task.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        )}
        {task.acceptance && <p className="mt-1 text-[12px] text-ink-secondary">验收：{task.acceptance}</p>}
      </section>
      <section>
        <h4 className="mb-1.5 text-[12px] font-semibold text-ink-secondary">
          执行过程{task.log.length ? <span className="font-medium tabular-nums"> · {task.log.length} 步</span> : null}
        </h4>
        <TaskSteps task={task} />
        {task.summary && task.summary !== reason && (
          <div className={cn('mt-2 rounded-xl px-3 py-1.5 text-[13px] leading-[1.5] whitespace-pre-wrap [overflow-wrap:anywhere]', task.status === 'failed' ? 'bg-status-error/10 text-status-error-ink' : 'bg-status-online/10 text-status-online-ink')}>{task.summary}</div>
        )}
      </section>
      <RelaySection task={task} />
      {(live || retryable) && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-2.5 pb-1.5">
          {live && <CancelButton task={task} />}
          {retryable && <RetryButton task={task} />}
        </div>
      )}
    </section>
  )
}

/** 底部常驻栏（不随列表滚动）：左边时间，右边「在对话中定位」；未选中任务时按钮灰色禁用，时间显示当前列表里最近结束的任务 */
function TaskFooter({ list, selectedId }: { list: LzTask[]; selectedId: string | null }) {
  const v = footerView(list, selectedId)
  const tip = locateTitle(v)
  const sel = v.selected ? v.task : null
  return (
    <footer aria-label="任务时间与定位" className="flex h-12 shrink-0 items-center gap-2 border-t border-line bg-canvas px-4">
      <span className="min-w-0 flex-1 truncate text-[12px] text-ink-secondary tabular-nums" title={v.title} aria-live="polite">
        {v.text}
      </span>
      {/* 禁用按钮不接收鼠标事件，提示挂在外层 */}
      <span title={tip} className="shrink-0">
        <Button
          size="sm"
          variant={sel ? 'primary' : 'secondary'}
          disabled={!sel}
          aria-label={sel ? '在对话中定位' : '在对话中定位（先选择一个任务）'}
          onClick={() => sel && locateInChat(sel)}
          className={cn('h-8 px-3.5 text-[13px]', !sel && 'text-ink-secondary disabled:opacity-100')}
        >
          在对话中定位
        </Button>
      </span>
    </footer>
  )
}

function CancelButton({ task }: { task: LzTask }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button size="sm" variant="danger" disabled={busy} onClick={() => (setBusy(true), void Promise.resolve(lz()?.tasks.cancel(task.id)).finally(() => setBusy(false)))}>
      <Square /> 取消任务
    </Button>
  )
}

function RetryButton({ task }: { task: LzTask }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button size="sm" variant="secondary" disabled={busy} onClick={() => (setBusy(true), void Promise.resolve(lz()?.tasks.retry(task.id)).finally(() => setBusy(false)))} className="border-[0.5px] border-line-strong bg-surface shadow-soft">
      <RotateCcw /> 重试
    </Button>
  )
}

function useScopedTasks(scope: 'conversation' | 'all') {
  const tasksMap = useTasks((s) => s.tasks)
  const activeId = useChat((s) => s.activeId)
  return useMemo(
    () =>
      Object.values(tasksMap)
        .filter((t) => scope === 'all' || t.conversationId === activeId)
        .sort((a, b) => b.createdAt - a.createdAt),
    [tasksMap, scope, activeId]
  )
}

/** 任务中心外壳：宽度可拖动调节（拖动条在左边缘）；内容在 TaskCenterBody，拖动时不重渲染 */
export function TaskCenter() {
  const layout = usePanelLayout()
  return (
    <aside style={{ width: layout.taskCenter }} className="relative flex h-full shrink-0 flex-col border-l border-line bg-canvas" aria-label="任务中心">
      <TaskCenterBody />
      <ResizeHandle
        side="left"
        label="调整任务中心宽度"
        value={layout.taskCenter}
        range={layout.taskCenterRange}
        defaultValue={TASK_CENTER_WIDTH.default}
        onChange={(w) => useUi.getState().setPanelWidth('taskCenter', w)}
        onCommit={() => useUi.getState().persistWidths()}
      />
    </aside>
  )
}

const TaskCenterBody = memo(function TaskCenterBody() {
  const tasksMap = useTasks((s) => s.tasks)
  const selectedId = useTasks((s) => s.selectedTaskId)
  const select = useTasks((s) => s.select)
  const [scope, setScope] = useState<'conversation' | 'all'>('conversation')
  const [filter, setFilter] = useState<StatusFilter>('all')
  const [confirmStop, setConfirmStop] = useState(false)

  const tasks = useScopedTasks(scope)
  const counts = {
    all: tasks.length,
    live: tasks.filter((t) => isLiveStatus(t.status)).length,
    running: tasks.filter((t) => t.status === 'running').length,
    queued: tasks.filter((t) => t.status === 'queued').length,
    done: tasks.filter((t) => t.status === 'done').length,
    failed: tasks.filter((t) => t.status === 'failed').length
  }
  const shown = tasks.filter((t) => matchesFilter(t, filter))
  const anyLive = counts.live > 0
  useTicker(anyLive)
  useEffect(() => {
    if (scope === 'all') void useTasks.getState().load()
  }, [scope])

  // 展开项 = selectedTaskId。列表里点的滚 nearest；外部选中（对话里点任务卡 / 面板刚打开）先让该行出现在列表里，再滚到顶部
  const scrollRef = useRef<HTMLDivElement>(null)
  const fromList = useRef(false)
  const activeId = useChat((s) => s.activeId)
  const selectedTask = selectedId ? tasksMap[selectedId] : undefined
  useLayoutEffect(() => {
    if (!selectedTask || fromList.current) return
    const v = revealView(selectedTask, { scope, filter }, activeId)
    if (v.scope !== scope) setScope(v.scope)
    if (v.filter !== filter) setFilter(v.filter)
    // 只在选中项变化时调整一次；之后用户再切范围 / 筛选不被拉回
  }, [selectedId, selectedTask ? 1 : 0])
  useEffect(() => {
    const how = scrollPlan(selectedId, fromList.current)
    fromList.current = false
    if (!how || !selectedId) return
    // 等旧的收起 / 新的展开动画走完再滚，位置才准
    const t = setTimeout(() => {
      const el = scrollRef.current?.querySelector(`[data-task-row="${CSS.escape(selectedId)}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: how })
    }, how === 'nearest' ? EXPAND_MS + 40 : 40)
    return () => clearTimeout(t)
  }, [selectedId, shown.length > 0 && selectedTask && shown.includes(selectedTask) ? 1 : 0])
  const toggle = (id: string) => {
    fromList.current = true
    select(nextExpanded(selectedId, id))
  }

  return (
    <>
      <header className="drag-region flex h-[52px] shrink-0 items-center gap-2 border-b border-line pr-3 pl-5">
        <h2 className="min-w-0 shrink truncate text-[14px] font-semibold whitespace-nowrap text-ink" title="任务中心">
          任务中心
        </h2>
        <span
          className="min-w-0 flex-[1_1_0] truncate text-[12px] text-ink-secondary tabular-nums"
          title={`${counts.all} 个任务${counts.running > 0 ? ` · ${counts.running} 运行中` : ''}${counts.queued > 0 ? ` · ${counts.queued} 排队` : ''}`}
        >
          {counts.all} 个任务
          {counts.running > 0 && <span className="font-medium text-status-busy-ink"> · {counts.running} 运行中</span>}
          {counts.queued > 0 && ` · ${counts.queued} 排队`}
        </span>
        <span className="no-drag ml-auto flex shrink-0 items-center gap-1">
          <Seg
            label="任务范围"
            value={scope}
            onChange={setScope}
            className="mr-1"
            options={[
              { value: 'conversation', label: '本会话' },
              { value: 'all', label: '全部' }
            ]}
          />
          {anyLive && (
            <IconButton size="sm" label="停止全部任务" onClick={() => setConfirmStop(true)}>
              <Octagon />
            </IconButton>
          )}
          <IconButton size="sm" label="收起任务中心" shortcut="⌘I" aria-expanded onClick={() => useUi.getState().toggleTaskCenter(false)}>
            <PanelRight />
          </IconButton>
        </span>
      </header>

      <div className="flex shrink-0 px-4 pt-2.5 pb-2">
        <Seg
          label="任务状态"
          value={filter}
          onChange={setFilter}
          stretch
          options={[
            { value: 'all', label: '全部', n: counts.all },
            { value: 'live', label: '运行中', n: counts.live },
            { value: 'done', label: '已完成', n: counts.done },
            { value: 'failed', label: '失败', n: counts.failed }
          ]}
        />
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface px-4 py-6 text-center text-[13px] leading-5 text-ink-secondary">
          {tasks.length === 0 ? (
            <>
              暂无任务。
              <br />
              选择「执行 Agent」后，网页 AI 规划的任务单会在这里执行。
            </>
          ) : (
            '没有符合筛选的任务'
          )}
        </p>
      ) : (
        <ul aria-label="任务列表" className="flex flex-col rounded-2xl border border-line bg-surface p-1 shadow-soft [&>li+li]:shadow-[inset_0_1px_0_var(--color-line)]">
          {shown.map((t) => (
            <TaskRow key={t.id} task={t} expandedId={selectedId} onToggle={() => toggle(t.id)} />
          ))}
        </ul>
      )}
      </div>
      <TaskFooter list={shown} selectedId={selectedId} />
      <ConfirmDialog
        open={confirmStop}
        title="停止全部任务？"
        description="所有排队和运行中的任务都会被取消。"
        confirmText="全部停止"
        danger
        onCancel={() => setConfirmStop(false)}
        onConfirm={() => {
          setConfirmStop(false)
          void lz()?.tasks.stopAll()
        }}
      />
    </>
  )
})

/** 收起时的窄栏：打开任务中心（带本会话任务数）、任务列表入口、执行 Agent 在线状态 */
export function TaskRail() {
  const tasks = useScopedTasks('conversation')
  const agents = useAgents((s) => s.agents)
  const status = useAgents((s) => s.status)
  const live = tasks.filter((t) => isLiveStatus(t.status)).length
  const open = (clear: boolean) => {
    if (clear) useTasks.getState().select(null)
    useUi.getState().toggleTaskCenter(true)
  }
  return (
    <aside aria-label="任务中心" className="flex h-full w-[52px] shrink-0 flex-col items-center gap-2 border-l border-line bg-canvas pt-3">
      <span className="relative">
        <IconButton label={`打开任务中心：本会话 ${tasks.length} 个任务${live ? `，${live} 个进行中` : ''}`} shortcut="⌘I" aria-expanded={false} onClick={() => open(false)}>
          <PanelRight />
        </IconButton>
        {tasks.length > 0 && (
          <span aria-hidden className={cn('pointer-events-none absolute -top-1 -right-1.5 grid h-4 min-w-4 place-items-center rounded-full px-1 text-[12px] leading-4 font-semibold tabular-nums shadow-soft ring-1 ring-line', live ? 'bg-status-busy text-white' : 'bg-surface text-ink-secondary')}>
            {tasks.length}
          </span>
        )}
      </span>
      <IconButton label="任务中心 · 任务列表" onClick={() => open(true)}>
        <List />
      </IconButton>
      {agents.length > 0 && <span aria-hidden className="my-1 h-px w-5 bg-line-strong" />}
      {agents.map((a) => {
        const conn = agentConn(a, status[a.id])
        const text = !a.enabled ? '已停用' : conn === 'online' ? '在线' : conn === 'offline' ? '未连接' : '离线'
        return (
          <button key={a.id} type="button" title={`${a.name} · ${text}\n${DRIVER_LABEL[a.driver]}\n点击打开执行 Agent 设置`} aria-label={`${a.name} ${text}`} onClick={() => useUi.getState().openSettings('agents')} className="press-icon relative grid size-8 place-items-center rounded-full hover:bg-hover">
            <BrandLogo brand={brandForAgent(a)} px={28} />
            <StatusDot status={conn} className="absolute right-0 bottom-0 size-2 ring-2 ring-canvas" />
          </button>
        )
      })}
    </aside>
  )
}
