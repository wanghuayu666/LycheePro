import { describe, expect, it } from 'vitest'
import { dayLabel, groupByDay, msToMidnight } from './dayGroups'

const at = (s: string) => new Date(s).getTime()

describe('会话按日期收纳', () => {
  const now = at('2026-11-29T12:00:00')
  const list = [
    { id: 'p', updatedAt: at('2026-11-20T10:00:00') },
    { id: 't1', updatedAt: at('2026-11-29T09:00:00') },
    { id: 'y1', updatedAt: at('2026-11-28T23:59:00') },
    { id: 'y2', updatedAt: at('2026-11-28T08:00:00') },
    { id: 'o', updatedAt: at('2026-11-26T08:00:00') },
    { id: 'old', updatedAt: at('2025-12-30T08:00:00') }
  ]
  it('置顶最上、今天平铺、之前按天分组（新的在前）', () => {
    const r = groupByDay(list, (c) => c.id === 'p', now)
    expect(r.pinned.map((c) => c.id)).toEqual(['p'])
    expect(r.today.map((c) => c.id)).toEqual(['t1'])
    expect(r.days.map((d) => [d.label, d.items.map((c) => c.id)])).toEqual([
      ['昨天 · 11月28日', ['y1', 'y2']],
      ['11月26日', ['o']],
      ['2025年12月30日', ['old']]
    ])
  })
  it('过了零点，今天的会话收进「昨天」', () => {
    const r = groupByDay(list, () => false, at('2026-11-30T00:00:01'))
    expect(r.today).toEqual([])
    expect(r.days[0]!.label).toBe('昨天 · 11月29日')
    expect(dayLabel('2026-11-27', now)).toBe('11月27日')
    expect(msToMidnight(at('2026-11-29T23:59:59'))).toBeLessThan(2000)
  })
})
