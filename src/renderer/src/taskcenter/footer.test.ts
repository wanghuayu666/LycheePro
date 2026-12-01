import { describe, expect, it } from 'vitest'
import type { LzTask, TaskStatus } from '@shared/types'
import { formatFullTime, formatMsgTime } from '../lib/format'
import { footerView, latestCreated, latestEnded, locateTitle, taskTimeText } from './footer'
import { nextExpanded } from './accordion'

const NOW = new Date(2026, 11, 1, 19, 30, 0).getTime()
const MIN = 60_000
const task = (id: string, status: TaskStatus, extra: Partial<LzTask> = {}): LzTask =>
  ({ id, status, conversationId: 'c1', createdAt: NOW - 60 * MIN, summary: '', log: [], ...extra }) as unknown as LzTask
const hm = (ts: number) => formatMsgTime(ts, NOW)

describe('任务中心底部栏：未选中', () => {
  const list = [
    task('run', 'running', { createdAt: NOW - 5 * MIN, startedAt: NOW - 4 * MIN }),
    task('old', 'done', { createdAt: NOW - 50 * MIN, endedAt: NOW - 40 * MIN }),
    task('fail', 'failed', { createdAt: NOW - 30 * MIN, endedAt: NOW - 10 * MIN }),
    task('q', 'queued', { createdAt: NOW - 1 * MIN })
  ]

  it('挑当前列表里 endedAt 最新的任务（不是最近创建的）', () => {
    expect(latestEnded(list)?.id).toBe('fail')
    const v = footerView(list, null, NOW)
    expect(v.selected).toBe(false)
    expect(v.task?.id).toBe('fail')
    expect(v.text).toBe(`最近失败于 ${hm(NOW - 10 * MIN)}`)
    expect(v.title).toBe(`最近失败于 ${formatFullTime(NOW - 10 * MIN)}`)
  })

  it('最近结束的是完成 / 取消 / 跳过时文案对应', () => {
    expect(footerView([task('a', 'done', { endedAt: NOW - MIN })], null, NOW).text).toBe(`最近完成于 ${hm(NOW - MIN)}`)
    expect(footerView([task('a', 'cancelled', { endedAt: NOW - MIN })], null, NOW).text).toBe(`最近取消于 ${hm(NOW - MIN)}`)
    expect(footerView([task('a', 'skipped', { endedAt: NOW - MIN })], null, NOW).text).toBe(`最近跳过于 ${hm(NOW - MIN)}`)
  })

  it('选中项不在当前列表（被范围 / 筛选过滤掉）按未选中处理', () => {
    const v = footerView(list, 'not-in-list', NOW)
    expect(v.selected).toBe(false)
    expect(v.task?.id).toBe('fail')
  })

  it('列表里没有已结束任务 → 最近创建的', () => {
    const live = list.filter((t) => t.endedAt == null)
    expect(latestCreated(live)?.id).toBe('q')
    const v = footerView(live, null, NOW)
    expect(v.task?.id).toBe('q')
    expect(v.text).toBe(`最近创建于 ${hm(NOW - MIN)}`)
  })

  it('空列表 → 暂无任务，按钮禁用', () => {
    const v = footerView([], null, NOW)
    expect(v).toEqual({ selected: false, task: null, text: '暂无任务', title: '暂无任务' })
    expect(locateTitle(v)).toBe('先选择一个任务')
  })
})

describe('任务中心底部栏：选中 / 收起切换', () => {
  const list = [task('a', 'done', { endedAt: NOW - 2 * MIN }), task('b', 'running', { startedAt: NOW - 110_000 })]

  it('选中后立即换成选中任务，按钮可点；收起回到未选中', () => {
    const sel = nextExpanded(null, 'b')
    const v1 = footerView(list, sel, NOW)
    expect(v1.selected).toBe(true)
    expect(v1.task?.id).toBe('b')
    expect(locateTitle(v1)).not.toBe('先选择一个任务')
    const v2 = footerView(list, nextExpanded(sel, 'b'), NOW)
    expect(v2.selected).toBe(false)
    expect(v2.text).toBe(`最近完成于 ${hm(NOW - 2 * MIN)}`)
  })

  it('选中另一条直接换过去', () => {
    expect(footerView(list, nextExpanded('b', 'a'), NOW).text).toBe(`完成于 ${hm(NOW - 2 * MIN)}`)
  })
})

describe('选中任务的时间文案', () => {
  it('已结束：完成于 / 失败于 / 取消于 / 跳过于', () => {
    expect(taskTimeText(task('a', 'done', { endedAt: NOW - MIN }), NOW)[0]).toBe(`完成于 ${hm(NOW - MIN)}`)
    expect(taskTimeText(task('a', 'failed', { endedAt: NOW - MIN }), NOW)[0]).toBe(`失败于 ${hm(NOW - MIN)}`)
    expect(taskTimeText(task('a', 'cancelled', { endedAt: NOW - MIN }), NOW)[0]).toBe(`取消于 ${hm(NOW - MIN)}`)
    expect(taskTimeText(task('a', 'skipped', { endedAt: NOW - MIN }), NOW)[1]).toBe(`跳过于 ${formatFullTime(NOW - MIN)}`)
  })

  it('运行中：开始于 … · 实时耗时（随 now 变化）', () => {
    const t = task('r', 'running', { startedAt: NOW - 110_000 })
    expect(taskTimeText(t, NOW)[0]).toBe(`开始于 ${hm(NOW - 110_000)} · 1 分 50 秒`)
    expect(taskTimeText(t, NOW + 10_000)[0]).toBe(`开始于 ${formatMsgTime(NOW - 110_000, NOW + 10_000)} · 2 分`)
  })

  it('排队 / 待批准：创建于 …', () => {
    expect(taskTimeText(task('q', 'queued', { createdAt: NOW - MIN }), NOW)[0]).toBe(`创建于 ${hm(NOW - MIN)}`)
    expect(taskTimeText(task('w', 'waiting_approval', { createdAt: NOW - MIN }), NOW)[0]).toBe(`创建于 ${hm(NOW - MIN)}`)
  })

  it('状态变化后文案跟着变（排队 → 运行中 → 完成）', () => {
    const base = { createdAt: NOW - 3 * MIN }
    expect(footerView([task('x', 'queued', base)], 'x', NOW).text).toMatch(/^创建于 /)
    expect(footerView([task('x', 'running', { ...base, startedAt: NOW - MIN })], 'x', NOW).text).toMatch(/^开始于 .* · 1 分$/)
    expect(footerView([task('x', 'done', { ...base, startedAt: NOW - MIN, endedAt: NOW })], 'x', NOW).text).toBe(`完成于 ${hm(NOW)}`)
  })
})
