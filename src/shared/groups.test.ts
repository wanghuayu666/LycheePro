import { describe, expect, it } from 'vitest'
import { allAccountsOrdered, groupAccounts, pickRound, reorderMember, sanitizeGroups } from './groups'

const acc = (id: string, platform: 'chatgpt' | 'claude' | 'grok', createdAt = 0) => ({ id, platform, createdAt })

describe('平台分组', () => {
  it('永远 5 个平台组，旧自定义分组丢弃，保留回答方式与顺序', () => {
    const out = sanitizeGroups([{ id: 'g-x', name: '主力', mode: 'all', members: ['a'] }, { id: 'claude', mode: 'all', collapsed: true, members: ['c', 'c'] }, null])
    expect(out.map((g) => g.id)).toEqual(['chatgpt', 'claude', 'gemini', 'grok', 'deepseek'])
    expect(out[0]).toEqual({ id: 'chatgpt', name: 'ChatGPT', mode: 'round', collapsed: false, members: [] })
    expect(out[1]).toEqual({ id: 'claude', name: 'Claude', mode: 'all', collapsed: true, members: ['c'] })
    expect(sanitizeGroups('nope')).toHaveLength(5)
  })
  it('组内按设置顺序，其余按创建时间；全部账号按平台顺序', () => {
    const accounts = [acc('c1', 'claude'), acc('g1', 'chatgpt', 1), acc('g2', 'chatgpt', 2), acc('k', 'grok')]
    const gs = sanitizeGroups([{ id: 'chatgpt', members: ['g2'] }])
    expect(groupAccounts(gs[0], accounts).map((a) => a.id)).toEqual(['g2', 'g1'])
    expect(allAccountsOrdered(gs, accounts).map((a) => a.id)).toEqual(['g2', 'g1', 'c1', 'k'])
    const re = reorderMember(gs, accounts, 'g1', 'g2')
    expect(re[0]!.members).toEqual(['g1', 'g2'])
  })
  it('pickRound 从上次之后轮，跳过不可用', () => {
    const m = ['a', 'b', 'c']
    expect(pickRound(m, undefined, () => true)).toBe('a')
    expect(pickRound(m, 'c', () => true)).toBe('a')
    expect(pickRound(m, 'a', (id) => id !== 'b')).toBe('c')
    expect(pickRound(m, 'a', () => false)).toBeUndefined()
  })
})
