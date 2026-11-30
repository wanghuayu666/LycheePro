import { describe, expect, it } from 'vitest'
import type { AccountInfo } from '@shared/types'
import { pickAccount, wantsImage } from '../route'

const acc = (id: string, platform: AccountInfo['platform'], over: Partial<AccountInfo> = {}): AccountInfo => ({ id, platform, label: id, enabled: true, status: 'ready', visible: false, createdAt: 0, ...over })

describe('路由', () => {
  const base = { threads: {}, load: {}, lastUsed: {}, now: 1_000_000 }

  it('生图优先 ChatGPT / Gemini / Grok', () => {
    const r = pickAccount({ ...base, accounts: [acc('d', 'deepseek'), acc('g', 'gemini')], req: { text: '画一只猫', route: { kind: 'auto' } } })
    expect(r.account.id).toBe('g')
    expect(wantsImage({ text: 'Draw a cat' })).toBe(true)
    expect(wantsImage({ text: '解释一下画图算法的复杂度' })).toBe(false)
  })

  it('续聊优先已有原生会话的账号；忙的靠后', () => {
    const accounts = [acc('a', 'claude'), acc('b', 'chatgpt')]
    expect(pickAccount({ ...base, accounts, threads: { b: 'https://chatgpt.com/c/x' }, recent: ['b'], req: { text: 'hi', route: { kind: 'auto' } } }).account.id).toBe('b')
    expect(pickAccount({ ...base, accounts, load: { a: 2 }, req: { text: 'hi', route: { kind: 'auto' } } }).account.id).toBe('b')
  })

  it('冷却 / 未登录不可用；冷却过期恢复', () => {
    const accounts = [acc('a', 'claude', { status: 'cooldown', cooldownUntil: 2_000_000 }), acc('b', 'grok', { status: 'needs_login' })]
    expect(() => pickAccount({ ...base, accounts, req: { text: 'hi', route: { kind: 'auto' } } })).toThrow(/没有可用/)
    expect(pickAccount({ ...base, now: 3_000_000, accounts, req: { text: 'hi', route: { kind: 'auto' } } }).account.id).toBe('a')
  })

  it('strict：指定账号不可用直接报错；非 strict 切换并标记', () => {
    const accounts = [acc('a', 'claude', { status: 'needs_login' }), acc('b', 'claude')]
    expect(() => pickAccount({ ...base, accounts, req: { text: 'hi', route: { kind: 'account', accountId: 'a' }, strict: true } })).toThrow(/指定账号不可用/)
    const r = pickAccount({ ...base, accounts, req: { text: 'hi', route: { kind: 'account', accountId: 'a' } } })
    expect(r.account.id).toBe('b')
    expect(r.switched).toBe('a')
  })
})

describe('pickAccount · 平台组轮询（按会话）', () => {
  const mk = (id: string, over: Partial<AccountInfo> = {}): AccountInfo => ({ id, platform: 'chatgpt', label: id, enabled: true, status: 'ready', visible: false, createdAt: 0, ...over })
  const groups = [{ id: 'chatgpt', name: 'ChatGPT', mode: 'round' as const, collapsed: false, members: ['a', 'b', 'c'] }]
  const base = { threads: {}, load: {}, lastUsed: {}, groups }
  const req = { text: 'hi', route: { kind: 'group' as const, groupId: 'chatgpt' } }
  it('新会话轮到下一个可用成员，跳过不可用', () => {
    const accounts = [mk('a'), mk('b', { status: 'needs_login' }), mk('c'), mk('x', { platform: 'claude' })]
    const r = pickAccount({ ...base, accounts, req, groupLast: {} })
    expect(r.account.id).toBe('a')
    expect(r.rotateKey).toBe('chatgpt')
    expect(pickAccount({ ...base, accounts, req, groupLast: { chatgpt: 'a' } }).account.id).toBe('c')
    expect(pickAccount({ ...base, accounts, req, groupLast: { chatgpt: 'c' } }).account.id).toBe('a')
  })
  it('同一会话沿用已回复过的成员（不轮换）', () => {
    const accounts = [mk('a'), mk('b'), mk('c')]
    const r = pickAccount({ ...base, accounts, req, groupLast: { chatgpt: 'b' }, threads: { b: 'u' }, recent: ['b'] })
    expect(r.account.id).toBe('b')
    expect(r.rotateKey).toBeUndefined()
    // 沿用的成员不可用时轮到下一个
    expect(pickAccount({ ...base, accounts: [mk('a'), mk('b', { enabled: false }), mk('c')], req, groupLast: { chatgpt: 'b' }, threads: { b: 'u' }, recent: ['b'] }).account.id).toBe('c')
  })
  it('优先空闲，都忙时排队，没有可用就报错', () => {
    const accounts = [mk('a', { status: 'busy' }), mk('b', { status: 'busy' }), mk('c')]
    expect(pickAccount({ ...base, accounts, req, groupLast: {} }).account.id).toBe('c')
    expect(pickAccount({ ...base, accounts, req, groupLast: {}, exclude: new Set(['c']) }).account.id).toBe('a')
    const two = [mk('a'), mk('b', { status: 'busy' }), mk('c', { enabled: false })]
    expect(pickAccount({ ...base, accounts: two, req, groupLast: { chatgpt: 'a' } }).account.id).toBe('b')
    expect(() => pickAccount({ ...base, accounts: [mk('a', { enabled: false })], req, groupLast: {} })).toThrow('ChatGPT 组')
  })
})

describe('pickAccount · 自动轮询（按会话，全部账号）', () => {
  const base = { threads: {}, load: {}, lastUsed: {}, now: 1_000_000, groups: [] }
  const req = { text: 'hi', route: { kind: 'auto' as const } }
  const accounts = [acc('c1', 'claude'), acc('g1', 'chatgpt'), acc('g2', 'chatgpt', { createdAt: 5 }), acc('d1', 'deepseek')]
  it('按平台顺序轮流：ChatGPT 组 → Claude 组 → … → DeepSeek 组', () => {
    const order: string[] = []
    let last: string | undefined
    for (let i = 0; i < 5; i++) {
      const r = pickAccount({ ...base, accounts, req, groupLast: last ? { __all: last } : {} })
      expect(r.rotateKey).toBe('__all')
      last = r.account.id
      order.push(last)
    }
    expect(order).toEqual(['g1', 'g2', 'c1', 'd1', 'g1'])
  })
  it('同一会话沿用；画图只在能生图的平台里轮', () => {
    expect(pickAccount({ ...base, accounts, req, groupLast: { __all: 'c1' }, threads: { c1: 'u' }, recent: ['c1'] }).account.id).toBe('c1')
    expect(pickAccount({ ...base, accounts, req: { text: '画一只猫', route: { kind: 'auto' } }, groupLast: { __all: 'g2' } }).account.id).toBe('g1')
  })
})

describe('pickAccount · 档位（热 > 暖 > 冷）', () => {
  const mk = (id: string, platform: AccountInfo['platform'], tier: AccountInfo['tier'], over: Partial<AccountInfo> = {}): AccountInfo => ({ id, platform, label: id, enabled: true, status: tier === 'cold' ? 'sleeping' : 'ready', visible: false, createdAt: 0, tier, ...over })
  const base = { threads: {}, load: {}, lastUsed: {}, now: 1_000_000 }
  const auto = { text: 'hi', route: { kind: 'auto' as const } }

  it('轮询优先暖账号，跳过排在前面的冷账号', () => {
    const accounts = [mk('a', 'chatgpt', 'cold'), mk('b', 'claude', 'cold'), mk('c', 'gemini', 'warm')]
    expect(pickAccount({ ...base, accounts, req: auto }).account.id).toBe('c')
  })
  it('热 > 暖', () => {
    const accounts = [mk('a', 'chatgpt', 'warm'), mk('b', 'claude', 'hot')]
    expect(pickAccount({ ...base, accounts, req: auto }).account.id).toBe('b')
  })
  it('同档内按原轮询顺序：暖账号之间轮换', () => {
    const accounts = [mk('a', 'chatgpt', 'warm'), mk('b', 'claude', 'cold'), mk('c', 'gemini', 'warm'), mk('d', 'grok', 'warm')]
    expect(pickAccount({ ...base, accounts, req: auto, groupLast: { __all: 'a' } }).account.id).toBe('c')
    expect(pickAccount({ ...base, accounts, req: auto, groupLast: { __all: 'c' } }).account.id).toBe('d')
    expect(pickAccount({ ...base, accounts, req: auto, groupLast: { __all: 'd' } }).account.id).toBe('a')
  })
  it('只剩上一次那个醒着时继续用它，不去唤醒冷账号', () => {
    const accounts = [mk('a', 'chatgpt', 'warm'), mk('b', 'claude', 'cold')]
    expect(pickAccount({ ...base, accounts, req: auto, groupLast: { __all: 'a' } }).account.id).toBe('a')
  })
  it('全是冷账号时按原轮询顺序', () => {
    const accounts = [mk('a', 'chatgpt', 'cold'), mk('b', 'claude', 'cold'), mk('c', 'gemini', 'cold')]
    expect(pickAccount({ ...base, accounts, req: auto, groupLast: { __all: 'a' } }).account.id).toBe('b')
  })
  it('忙的暖账号让位给空闲的冷账号', () => {
    const accounts = [mk('a', 'chatgpt', 'hot', { status: 'busy' }), mk('b', 'claude', 'cold')]
    expect(pickAccount({ ...base, accounts, req: auto }).account.id).toBe('b')
  })
  it('没有档位信息（旧数据）按暖算', () => {
    const accounts = [mk('a', 'chatgpt', 'cold'), mk('b', 'claude', undefined)]
    expect(pickAccount({ ...base, accounts, req: auto }).account.id).toBe('b')
  })
  it('指定账号不可用时的替补也优先醒着的', () => {
    const accounts = [mk('x', 'claude', 'warm', { status: 'needs_login' }), mk('a', 'chatgpt', 'cold'), mk('b', 'chatgpt', 'warm')]
    expect(pickAccount({ ...base, accounts, req: { text: 'hi', route: { kind: 'account', accountId: 'x' } } }).account.id).toBe('b')
  })
})
