import { describe, expect, it } from 'vitest'
import type { LzTask, TaskStatus } from '@shared/types'
import { failReason, matchesFilter, nextExpanded, revealView, rowView, scrollPlan } from './accordion'

const task = (id: string, status: TaskStatus, extra: Partial<LzTask> = {}): LzTask =>
  ({ id, status, conversationId: 'c1', summary: '', log: [], ...extra }) as unknown as LzTask

describe('任务中心手风琴：展开 / 折叠', () => {
  it('点未展开的行 → 展开它；再点同一行 → 折叠', () => {
    expect(nextExpanded(null, 'a')).toBe('a')
    expect(nextExpanded('a', 'a')).toBeNull()
  })

  it('同时只展开一条：点另一行自动收起旧的', () => {
    const after = nextExpanded('a', 'b')
    expect(after).toBe('b')
    expect(rowView(task('a', 'done'), after).expanded).toBe(false)
    expect(rowView(task('b', 'done'), after).expanded).toBe(true)
  })

  it('展开的行吸顶，折叠的不吸顶', () => {
    expect(rowView(task('a', 'running'), 'a').sticky).toBe(true)
    expect(rowView(task('a', 'running'), null).sticky).toBe(false)
  })
})

describe('失败 / 取消任务默认折叠', () => {
  const failed = task('f', 'failed', { summary: '命令退出码 1' })

  it('没选中时折叠，行上不显示失败原因，只有图标式重试', () => {
    const v = rowView(failed, null)
    expect(v.expanded).toBe(false)
    expect(v.reasonInRow).toBe(false)
    expect(v.detailReason).toBe('')
    expect(v.retryIcon).toBe(true)
    expect(v.cancelIcon).toBe(false)
  })

  it('展开后失败原因放在详情最上方', () => {
    expect(rowView(failed, 'f').detailReason).toBe('命令退出码 1')
  })

  it('没有总结时取最后一个出错步骤', () => {
    const t = task('g', 'failed', {
      log: [
        { id: '1', kind: 'tool', status: 'error', title: '第一步', text: '旧错误' },
        { id: '2', kind: 'tool', status: 'error', title: '第二步', text: '' }
      ] as LzTask['log']
    })
    expect(failReason(t)).toBe('第二步')
  })

  it('取消的任务也有重试、没有失败原因；运行中只有取消', () => {
    const c = rowView(task('c', 'cancelled'), 'c')
    expect(c.retryIcon).toBe(true)
    expect(c.detailReason).toBe('')
    const r = rowView(task('r', 'running'), null)
    expect(r.retryIcon).toBe(false)
    expect(r.cancelIcon).toBe(true)
  })
})

describe('外部选中（对话里点任务卡）后展开并滚到可见', () => {
  it('已在列表里：范围 / 筛选不变，滚到顶部', () => {
    expect(revealView(task('a', 'done'), { scope: 'conversation', filter: 'all' }, 'c1')).toEqual({ scope: 'conversation', filter: 'all' })
    expect(scrollPlan('a', false)).toBe('start')
    expect(rowView(task('a', 'done'), 'a').expanded).toBe(true)
  })

  it('不在当前会话 → 范围改「全部」；不符合筛选 → 筛选改「全部」', () => {
    expect(revealView(task('a', 'failed', { conversationId: 'c2' }), { scope: 'conversation', filter: 'done' }, 'c1')).toEqual({ scope: 'all', filter: 'all' })
    expect(revealView(task('a', 'running'), { scope: 'all', filter: 'live' }, 'c9')).toEqual({ scope: 'all', filter: 'live' })
  })

  it('列表里点的只滚 nearest；收起不滚', () => {
    expect(scrollPlan('a', true)).toBe('nearest')
    expect(scrollPlan(null, false)).toBeNull()
  })

  it('状态筛选', () => {
    expect(matchesFilter(task('a', 'waiting_approval'), 'live')).toBe(true)
    expect(matchesFilter(task('a', 'cancelled'), 'failed')).toBe(false)
    expect(matchesFilter(task('a', 'failed'), 'failed')).toBe(true)
  })
})
