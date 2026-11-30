import { describe, expect, it } from 'vitest'
import { readyBadge, unavailableReason, type ReadyAccount } from './readyBadge'

const acc = (id: string, p: Partial<ReadyAccount> = {}): ReadyAccount => ({ id, enabled: true, status: 'ready', ...p })
const NOW = 1_000_000

describe('readyBadge', () => {
  it('没有账号：未添加网页 AI', () => {
    expect(readyBadge([], NOW)).toMatchObject({ kind: 'none', label: '未添加网页 AI' })
  })
  it('热 / 暖 / 冷 / 唤醒中都算就绪，且不加后缀', () => {
    for (const status of ['ready', 'busy', 'sleeping', 'loading'] as const) {
      const r = readyBadge([acc('a', { status })], NOW)
      expect(r.kind).toBe('ready')
      expect(r.label).toBe('荔枝已就绪')
    }
  })
  it('全部休眠（冷）也显示就绪', () => {
    const r = readyBadge([acc('a', { status: 'sleeping' }), acc('b', { status: 'sleeping' })], NOW)
    expect(r).toMatchObject({ kind: 'ready', label: '荔枝已就绪', usable: 2 })
  })
  it('只要一个可用就就绪', () => {
    const r = readyBadge([acc('a', { status: 'needs_login' }), acc('b', { status: 'error' }), acc('c', { status: 'sleeping' })], NOW)
    expect(r.kind).toBe('ready')
    expect(r.usable).toBe(1)
  })
  it('全部不可用：未就绪并列出原因', () => {
    const r = readyBadge(
      [
        acc('a', { status: 'needs_login' }),
        acc('b', { status: 'error', statusText: '页面崩溃' }),
        acc('c', { status: 'cooldown', cooldownUntil: NOW + 60_000 }),
        acc('d', { enabled: false })
      ],
      NOW
    )
    expect(r.kind).toBe('unready')
    expect(r.label).toBe('网页 AI 未就绪')
    expect(r.reasons).toEqual([
      { id: 'a', reason: '需要登录' },
      { id: 'b', reason: '页面崩溃' },
      { id: 'c', reason: '额度冷却中' },
      { id: 'd', reason: '已停用' }
    ])
  })
  it('冷却已过算可用；停用的账号即使状态正常也不算', () => {
    expect(unavailableReason(acc('a', { status: 'cooldown', cooldownUntil: NOW - 1 }), NOW)).toBeNull()
    expect(unavailableReason(acc('a', { status: 'cooldown' }), NOW)).toBe('额度冷却中')
    expect(readyBadge([acc('a', { enabled: false })], NOW).kind).toBe('unready')
    expect(readyBadge([acc('a', { status: 'disabled' })], NOW).kind).toBe('unready')
  })
})
