/**
 * 任务中心手风琴列表的纯逻辑（不依赖 React / 状态库，便于单测）：
 *   - 同时只展开一条：展开项就是 useTasks.selectedTaskId；点同一行折叠，点另一行自动收起旧的；
 *   - 失败 / 取消的任务默认折叠，行上只留徽标 + 图标式「重试」，失败原因放进展开详情最上方；
 *   - 从对话里点任务卡（外部设置 selectedTaskId）→ 必要时放宽范围 / 筛选，让该行出现在列表里并滚到可见。
 */
import type { LzTask, TaskStatus } from '@shared/types'

export type StatusFilter = 'all' | 'live' | 'done' | 'failed'
export type TaskScope = 'conversation' | 'all'

export const isLiveStatus = (s: TaskStatus): boolean => s === 'running' || s === 'queued' || s === 'waiting_approval'

/** 点击任务行后的展开项：点已展开的行 → 折叠（null）；点别的行 → 只展开它 */
export function nextExpanded(current: string | null, clicked: string): string | null {
  return current === clicked ? null : clicked
}

/** 任务是否符合状态筛选 */
export function matchesFilter(t: Pick<LzTask, 'status'>, filter: StatusFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'live') return isLiveStatus(t.status)
  return t.status === filter
}

/** 失败原因：任务总结，或最后一个出错步骤（只对失败任务） */
export function failReason(t: Pick<LzTask, 'status' | 'summary' | 'log'>): string {
  if (t.status !== 'failed') return ''
  if (t.summary) return t.summary
  const step = [...t.log].reverse().find((s) => s.status === 'error')
  return step ? step.text || step.title || '' : ''
}

/** 一行任务的显示方式 */
export interface RowView {
  /** 是否展开详情 */
  expanded: boolean
  /** 展开时行吸顶，滚到详情下面也能点它收起 */
  sticky: boolean
  /** 徽标旁的图标式「重试」（失败 / 取消） */
  retryIcon: boolean
  /** 徽标旁的「取消」（排队 / 运行中 / 等待审批） */
  cancelIcon: boolean
  /** 行上是否显示失败原因（始终 false：失败原因只在展开详情里） */
  reasonInRow: boolean
  /** 展开详情最上方的红色失败原因（折叠时为空） */
  detailReason: string
}

export function rowView(t: Pick<LzTask, 'id' | 'status' | 'summary' | 'log'>, expandedId: string | null): RowView {
  const expanded = t.id === expandedId
  return {
    expanded,
    sticky: expanded,
    retryIcon: t.status === 'failed' || t.status === 'cancelled',
    cancelIcon: isLiveStatus(t.status),
    reasonInRow: false,
    detailReason: expanded ? failReason(t) : ''
  }
}

/**
 * 外部选中某任务（对话里点任务卡）时，要让它出现在列表里：
 * 不在当前会话 → 范围改「全部」；不符合状态筛选 → 筛选改「全部」。已可见则原样返回。
 */
export function revealView(
  t: Pick<LzTask, 'conversationId' | 'status'>,
  view: { scope: TaskScope; filter: StatusFilter },
  activeConversationId: string | null
): { scope: TaskScope; filter: StatusFilter } {
  const scope: TaskScope = view.scope === 'conversation' && t.conversationId !== activeConversationId ? 'all' : view.scope
  const filter: StatusFilter = matchesFilter(t, view.filter) ? view.filter : 'all'
  return { scope, filter }
}

/**
 * 选中项变化后要不要滚动、怎么滚：
 *   - 收起（null）不滚；
 *   - 列表里点的 → 'nearest'（旧的收起后行位置会变，保证仍在可见区）；
 *   - 外部选中（对话里点任务卡、面板刚打开） → 'start'（把该行滚到顶部，详情在下方）。
 */
export function scrollPlan(next: string | null, fromList: boolean): ScrollLogicalPosition | null {
  if (!next) return null
  return fromList ? 'nearest' : 'start'
}

/** 展开 / 收起动画时长（ms） */
export const EXPAND_MS = 150
