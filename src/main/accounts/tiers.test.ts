import { describe, expect, it } from 'vitest'
import { DEFAULT_WARM_LIMIT, egressKey, INTENT_TTL_MS, pickColdCheck, planTiers, WARM_IDLE_MS, warmCapFor, type TierAccount, type TierInput } from './tiers'

const NOW = 10_000_000
const A = (id: string, platform = id, over: Partial<TierAccount> = {}): TierAccount => ({ id, platform, enabled: true, createdAt: Number(id.replace(/\D/g, '')) || 0, ...over })
const base = (accounts: TierAccount[], over: Partial<TierInput> = {}): TierInput => ({ accounts, now: NOW, resident: new Set(), pressure: 'normal', ...over })
const recent = (ids: string[], ago = 1000): Map<string, number> => new Map(ids.map((id) => [id, NOW - ago]))

describe('planTiers · 热', () => {
  it('显示中 / 忙碌永远热，没网页时立即创建（不受预热并发限制）', () => {
    const accs = [A('a1'), A('b2'), A('c3'), A('d4')]
    const p = planTiers(base(accs, { shownId: 'a1', busy: new Set(['b2', 'c3', 'd4']), warming: new Set(['x', 'y']) }))
    expect([...p.tier.values()].every((t) => t === 'hot')).toBe(true)
    expect(p.create.sort()).toEqual(['a1', 'b2', 'c3', 'd4'])
  })
  it('热账号不受压力 critical / 手动上限影响，也绝不销毁', () => {
    const accs = [A('a1'), A('b2')]
    const p = planTiers(base(accs, { busy: new Set(['a1']), resident: new Set(['a1', 'b2']), lastActive: recent(['b2']), pressure: 'critical', maxResident: 1 }))
    expect(p.tier.get('a1')).toBe('hot')
    expect(p.tier.get('b2')).toBe('cold')
    expect(p.destroy).toEqual(['b2'])
  })
})

describe('planTiers · 暖与冷', () => {
  it('有网页且 10 分钟内活动 → 暖；闲置满 10 分钟 → 冷并销毁', () => {
    const accs = [A('a1'), A('b2')]
    const last = new Map([
      ['a1', NOW - WARM_IDLE_MS + 1000],
      ['b2', NOW - WARM_IDLE_MS]
    ])
    const p = planTiers(base(accs, { resident: new Set(['a1', 'b2']), lastActive: last }))
    expect(p.tier.get('a1')).toBe('warm')
    expect(p.tier.get('b2')).toBe('cold')
    expect(p.destroy).toEqual(['b2'])
  })
  it('没网页、没有意图的冷账号不会自动回暖（即使最近有活动）', () => {
    const p = planTiers(base([A('a1')], { lastActive: recent(['a1']) }))
    expect(p.tier.get('a1')).toBe('cold')
    expect(p.create).toEqual([])
  })
  it('暖上限默认 4，按最近活动保留', () => {
    const accs = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6'].map((id) => A(id))
    const last = new Map(accs.map((a, i) => [a.id, NOW - (i + 1) * 1000]))
    const p = planTiers(base(accs, { resident: new Set(accs.map((a) => a.id)), lastActive: last }))
    expect(p.warmCap).toBe(DEFAULT_WARM_LIMIT)
    expect(accs.filter((a) => p.tier.get(a.id) === 'warm').map((a) => a.id)).toEqual(['a1', 'b2', 'c3', 'd4'])
    expect(p.destroy.sort()).toEqual(['e5', 'f6'])
  })
  it('压力 warn 暖上限 2，critical 0', () => {
    const accs = ['a1', 'b2', 'c3'].map((id) => A(id))
    const input = base(accs, { resident: new Set(['a1', 'b2', 'c3']), lastActive: new Map([['a1', NOW - 1], ['b2', NOW - 2], ['c3', NOW - 3]]) })
    const w = planTiers({ ...input, pressure: 'warn' })
    expect(w.warmCap).toBe(2)
    expect(w.destroy).toEqual(['c3'])
    const c = planTiers({ ...input, pressure: 'critical' })
    expect(c.warmCap).toBe(0)
    expect(c.destroy.sort()).toEqual(['a1', 'b2', 'c3'])
  })
  it('设置的暖上限与手动常驻上限（扣掉热账号数）', () => {
    expect(warmCapFor('normal', undefined, 0, 3)).toBe(4)
    expect(warmCapFor('normal', 6, 0, 3)).toBe(6)
    expect(warmCapFor('warn', 6, 0, 0)).toBe(2)
    expect(warmCapFor('warn', 1, 0, 0)).toBe(1)
    expect(warmCapFor('normal', 4, 3, 2)).toBe(1)
    expect(warmCapFor('normal', 4, 2, 3)).toBe(0)
    expect(warmCapFor('normal', 0, 0, 0)).toBe(0)
  })
  it('停用账号是冷，有网页就销毁', () => {
    const p = planTiers(base([A('a1', 'a', { enabled: false })], { resident: new Set(['a1']), shownId: 'a1' }))
    expect(p.tier.get('a1')).toBe('cold')
    expect(p.destroy).toEqual(['a1'])
  })
})

describe('planTiers · 同出口只暖 1 个', () => {
  it('同平台未配代理视为同一出口：只留最近活动的', () => {
    const accs = [A('g1', 'chatgpt'), A('g2', 'chatgpt'), A('c3', 'claude')]
    const p = planTiers(base(accs, { resident: new Set(['g1', 'g2', 'c3']), lastActive: new Map([['g1', NOW - 5000], ['g2', NOW - 100], ['c3', NOW - 9000]]) }))
    expect(p.tier.get('g2')).toBe('warm')
    expect(p.tier.get('g1')).toBe('cold')
    expect(p.tier.get('c3')).toBe('warm')
    expect(p.destroy).toEqual(['g1'])
  })
  it('同平台不同代理可以各暖 1 个；相同代理仍只暖 1 个', () => {
    const accs = [A('g1', 'chatgpt', { proxy: 'http://p1:1' }), A('g2', 'chatgpt', { proxy: 'http://p2:1' }), A('g3', 'chatgpt', { proxy: 'http://p2:1' })]
    const p = planTiers(base(accs, { resident: new Set(['g1', 'g2', 'g3']), lastActive: recent(['g1', 'g2', 'g3']) }))
    expect(['g1', 'g2', 'g3'].map((id) => p.tier.get(id))).toEqual(['warm', 'warm', 'cold'])
    expect(egressKey(accs[1]!)).toBe(egressKey(accs[2]!))
    expect(egressKey(A('x', 'chatgpt'))).not.toBe(egressKey(A('y', 'claude')))
  })
  it('热账号不占同出口名额', () => {
    const accs = [A('g1', 'chatgpt'), A('g2', 'chatgpt')]
    const p = planTiers(base(accs, { busy: new Set(['g1']), resident: new Set(['g1', 'g2']), lastActive: recent(['g2']) }))
    expect(p.tier.get('g1')).toBe('hot')
    expect(p.tier.get('g2')).toBe('warm')
  })
  it('意图预热的新账号挤掉同出口的旧暖账号', () => {
    const accs = [A('g1', 'chatgpt'), A('g2', 'chatgpt')]
    const p = planTiers(base(accs, { resident: new Set(['g1']), lastActive: new Map([['g1', NOW - 60_000]]), intent: new Map([['g2', NOW - 10]]) }))
    expect(p.create).toEqual(['g2'])
    expect(p.destroy).toEqual(['g1'])
    expect(p.tier.get('g2')).toBe('warm')
  })
})

describe('planTiers · 意图预热与并发 2', () => {
  it('意图预热：冷 → 暖（创建）；过期的意图忽略', () => {
    const p = planTiers(base([A('a1'), A('b2')], { intent: new Map([['a1', NOW - 100], ['b2', NOW - INTENT_TTL_MS]]) }))
    expect(p.create).toEqual(['a1'])
    expect(p.tier.get('b2')).toBe('cold')
  })
  it('预热并发最多 2，多的排队（排队中仍记冷）', () => {
    const accs = ['a1', 'b2', 'c3', 'd4'].map((id) => A(id))
    const intent = new Map(accs.map((a, i) => [a.id, NOW - i]))
    const p = planTiers(base(accs, { intent }))
    expect(p.create).toEqual(['a1', 'b2'])
    expect(p.queued).toEqual(['c3', 'd4'])
    expect(p.tier.get('c3')).toBe('cold')
  })
  it('正在加载的唤醒占并发；加载完放行排队', () => {
    const accs = ['a1', 'b2', 'c3'].map((id) => A(id))
    const intent = new Map([['c3', NOW - 1]])
    const loading = planTiers(base(accs, { resident: new Set(['a1', 'b2']), warming: new Set(['a1', 'b2']), lastActive: recent(['a1', 'b2']), intent }))
    expect(loading.create).toEqual([])
    expect(loading.queued).toEqual(['c3'])
    const done = planTiers(base(accs, { resident: new Set(['a1', 'b2']), warming: new Set(['a1']), lastActive: recent(['a1', 'b2']), intent }))
    expect(done.create).toEqual(['c3'])
  })
  it('热账号的加载不占预热并发', () => {
    const p = planTiers(base([A('a1'), A('b2'), A('c3')], { resident: new Set(['a1', 'b2']), warming: new Set(['a1', 'b2']), busy: new Set(['a1', 'b2']), intent: new Map([['c3', NOW]]) }))
    expect(p.create).toEqual(['c3'])
  })
  it('压力 critical 时意图预热也不建网页', () => {
    const p = planTiers(base([A('a1')], { intent: new Map([['a1', NOW]]), pressure: 'critical' }))
    expect(p.create).toEqual([])
    expect(p.queued).toEqual([])
  })
})

describe('planTiers · 登录态检查', () => {
  it('检查中的冷账号临时有网页，不占暖名额也不受同出口限制', () => {
    const accs = [A('g1', 'chatgpt'), A('g2', 'chatgpt')]
    const p = planTiers(base(accs, { resident: new Set(['g1']), lastActive: recent(['g1']), checking: new Set(['g2']), warmLimit: 1 }))
    expect(p.create).toEqual(['g2'])
    expect(p.tier.get('g1')).toBe('warm')
    expect(p.destroy).toEqual([])
  })
  it('检查结束（不在 checking 里）且无活动 → 回冷销毁', () => {
    const p = planTiers(base([A('a1')], { resident: new Set(['a1']), lastActive: new Map([['a1', 0]]) }))
    expect(p.destroy).toEqual(['a1'])
  })
  it('轮换：挑最久没检查过的冷账号', () => {
    const accs = [A('a1'), A('b2'), A('c3')]
    const tier = (id: string) => (id === 'a1' ? ('warm' as const) : ('cold' as const))
    expect(pickColdCheck(accs, tier, new Map())).toBe('b2')
    expect(pickColdCheck(accs, tier, new Map([['b2', 5]]))).toBe('c3')
    expect(pickColdCheck(accs, () => 'warm', new Map())).toBeNull()
  })
})
