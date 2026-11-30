import { describe, expect, it } from 'vitest'
import { formatFullTime, formatMsgTime } from './format'

const at = (y: number, mo: number, d: number, h = 13, mi = 52, s = 7) => new Date(y, mo - 1, d, h, mi, s).getTime()

describe('formatMsgTime', () => {
  const now = at(2026, 11, 29, 14, 0)
  it('今天只显示时分秒', () => expect(formatMsgTime(at(2026, 11, 29), now)).toBe('13:52:07'))
  it('今年其他日子带月日', () => expect(formatMsgTime(at(2026, 11, 28), now)).toBe('11-28 13:52:07'))
  it('跨年带年份', () => expect(formatMsgTime(at(2025, 11, 29), now)).toBe('2025-11-29 13:52:07'))
  it('完整时间带秒', () => expect(formatFullTime(at(2026, 1, 5, 9, 3, 4))).toBe('2026-01-05 09:03:04'))
})
