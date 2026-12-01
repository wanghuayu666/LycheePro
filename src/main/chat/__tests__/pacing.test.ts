import { describe, expect, it } from 'vitest'
import { DEFAULT_PACING, SendPacer } from '../pacing'

/** 固定随机数：0 → 区间下限，接近 1 → 区间上限 */
const fixed = (v: number) => (): number => v

describe('SendPacer 发送节奏', () => {
  it('首次发送不等待', () => {
    const p = new SendPacer(DEFAULT_PACING, fixed(0.5))
    expect(p.reserve('claude', 'a1', 1000)).toEqual({ wait: 0, at: 1000 })
  })

  it('同账号间隔落在 0.8–2 秒（FIXPLAN #38 缩短，不造成可感知等待）', () => {
    for (const r of [0, 0.25, 0.5, 0.999]) {
      const p = new SendPacer(DEFAULT_PACING, fixed(r))
      p.reserve('claude', 'a1', 0)
      const s = p.reserve('claude', 'a1', 0)
      expect(s.wait).toBeGreaterThanOrEqual(800)
      expect(s.wait).toBeLessThanOrEqual(2000)
    }
  })

  it('同平台不同账号间隔落在 0.6–1.5 秒', () => {
    for (const r of [0, 0.5, 0.999]) {
      const p = new SendPacer(DEFAULT_PACING, fixed(r))
      p.reserve('gemini', 'g1', 0)
      const s = p.reserve('gemini', 'g2', 0)
      expect(s.wait).toBeGreaterThanOrEqual(600)
      expect(s.wait).toBeLessThanOrEqual(1500)
    }
  })

  it('不同平台只受全局 0.15–0.5 秒错开', () => {
    for (const r of [0, 0.5, 0.999]) {
      const p = new SendPacer(DEFAULT_PACING, fixed(r))
      p.reserve('claude', 'a1', 0)
      const s = p.reserve('gemini', 'g1', 0)
      expect(s.wait).toBeGreaterThanOrEqual(150)
      expect(s.wait).toBeLessThanOrEqual(500)
    }
  })

  it('间隔已过则不等待', () => {
    const p = new SendPacer(DEFAULT_PACING, fixed(0.999))
    p.reserve('claude', 'a1', 0)
    expect(p.reserve('claude', 'a1', 10_000).wait).toBe(0)
  })

  it('并发占槽串行排队：时间槽严格递增，且同账号相邻槽间隔 ≥ 0.8 秒', () => {
    const p = new SendPacer(DEFAULT_PACING, Math.random)
    const slots = Array.from({ length: 6 }, () => p.reserve('claude', 'a1', 0))
    for (let i = 1; i < slots.length; i++) {
      expect(slots[i]!.at).toBeGreaterThan(slots[i - 1]!.at)
      const gap = slots[i]!.at - slots[i - 1]!.at
      expect(gap).toBeGreaterThanOrEqual(800)
      expect(gap).toBeLessThanOrEqual(2000)
    }
    expect(slots[0]!.wait).toBe(0)
    expect(slots[5]!.wait).toBe(slots[5]!.at)
  })

  it('广播多平台多账号：所有槽两两相隔 ≥ 0.15 秒（不同时发）', () => {
    const p = new SendPacer(DEFAULT_PACING, Math.random)
    const plan: [Parameters<SendPacer['reserve']>[0], string][] = [
      ['claude', 'a1'],
      ['gemini', 'g1'],
      ['chatgpt', 'c1'],
      ['claude', 'a2'],
      ['gemini', 'g2']
    ]
    const ats = plan.map(([pf, id]) => p.reserve(pf, id, 0).at).sort((a, b) => a - b)
    for (let i = 1; i < ats.length; i++) expect(ats[i]! - ats[i - 1]!).toBeGreaterThanOrEqual(150)
  })

  it('关闭时永不等待', () => {
    const p = new SendPacer(DEFAULT_PACING, Math.random, true)
    p.reserve('claude', 'a1', 0)
    expect(p.reserve('claude', 'a1', 0).wait).toBe(0)
  })
})
