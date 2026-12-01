/**
 * 任务中心底部常驻栏的纯逻辑（不依赖 React / 状态库，便于单测）：
 *   - 未选中任务（selectedTaskId 为空或不在当前列表）：「在对话中定位」灰色禁用；时间显示当前列表里最近结束（endedAt 最新）的任务，
 *     如「最近完成于 …」；列表里没有已结束的任务就显示最近创建的「最近创建于 …」；列表为空显示「暂无任务」。
 *   - 选中任务：按钮可点；时间换成选中任务的：完成于 / 失败于 / 取消于 / 跳过于（endedAt），运行中「开始于 … · 实时耗时」，排队 / 待批准「创建于 …」。
 */
import type { LzTask, TaskStatus } from '@shared/types'
import { formatDuration, formatFullTime, formatMsgTime } from '../lib/format'

/** 已结束任务的时间前缀 */
export const TASK_END: Partial<Record<TaskStatus, string>> = { done: '完成于', failed: '失败于', cancelled: '取消于', skipped: '跳过于' }

type FooterTask = Pick<LzTask, 'id' | 'status' | 'createdAt' | 'startedAt' | 'endedAt'>

export interface FooterView<T extends FooterTask = FooterTask> {
  /** 是否有选中且在当前列表里的任务（决定按钮可点） */
  selected: boolean
  /** 时间文字对应的任务（选中项，或最近结束 / 最近创建的任务；空列表为 null） */
  task: T | null
  /** 显示文字（短时间格式） */
  text: string
  /** 悬停提示（完整时间） */
  title: string
}

/** 当前列表里 endedAt 最新的任务（没有已结束的返回 null） */
export function latestEnded<T extends FooterTask>(list: readonly T[]): T | null {
  let best: T | null = null
  for (const t of list) if (t.endedAt != null && (!best || t.endedAt > (best.endedAt as number))) best = t
  return best
}

/** 当前列表里最近创建的任务 */
export function latestCreated<T extends FooterTask>(list: readonly T[]): T | null {
  let best: T | null = null
  for (const t of list) if (!best || t.createdAt > best.createdAt) best = t
  return best
}

/** 选中任务的时间文案：[短文案, 完整文案] */
export function taskTimeText(t: FooterTask, now = Date.now()): [string, string] {
  if (t.endedAt != null) {
    const p = TASK_END[t.status] ?? '结束于'
    return [`${p} ${formatMsgTime(t.endedAt, now)}`, `${p} ${formatFullTime(t.endedAt)}`]
  }
  if (t.status === 'running' && t.startedAt != null) {
    const d = formatDuration(now - t.startedAt)
    const tail = d ? ` · ${d}` : ''
    return [`开始于 ${formatMsgTime(t.startedAt, now)}${tail}`, `开始于 ${formatFullTime(t.startedAt)}${tail}`]
  }
  return [`创建于 ${formatMsgTime(t.createdAt, now)}`, `创建于 ${formatFullTime(t.createdAt)}`]
}

/** 底部栏状态：list 是当前范围 + 筛选下的任务列表 */
export function footerView<T extends FooterTask>(list: readonly T[], selectedId: string | null, now = Date.now()): FooterView<T> {
  const sel = selectedId ? (list.find((t) => t.id === selectedId) ?? null) : null
  if (sel) {
    const [text, title] = taskTimeText(sel, now)
    return { selected: true, task: sel, text, title }
  }
  const ended = latestEnded(list)
  if (ended) {
    const [text, title] = taskTimeText(ended, now)
    return { selected: false, task: ended, text: `最近${text}`, title: `最近${title}` }
  }
  const created = latestCreated(list)
  if (created) {
    return { selected: false, task: created, text: `最近创建于 ${formatMsgTime(created.createdAt, now)}`, title: `最近创建于 ${formatFullTime(created.createdAt)}` }
  }
  return { selected: false, task: null, text: '暂无任务', title: '暂无任务' }
}

/** 「在对话中定位」按钮的悬停提示 */
export function locateTitle(v: Pick<FooterView, 'selected'>): string {
  return v.selected ? '切到任务所在会话并滚到它的任务卡' : '先选择一个任务'
}
