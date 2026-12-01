import { describe, expect, it } from 'vitest'
import { RiskConfirmer, riskChannel } from './confirm'

const T0 = Date.parse('Tue 2026-12-01 3:59 PM CST (UTC+08:00)')

describe('RiskConfirmer（永久停用二次确认，FIXPLAN #38）', () => {
  it('单一信号不确认；同通道重复不确认；另一通道确认', () => {
    const c = new RiskConfirmer()
    expect(c.observe('A', { kind: 'banned', channel: 'net:/backend-api/me', at: T0, reason: 'x', evidence: 'is_deactivated=true' }).confirmed).toBe(false)
    expect(c.observe('A', { kind: 'banned', channel: 'net:/backend-api/me', at: T0 + 30_000, reason: 'x' }).confirmed).toBe(false)
    const r = c.observe('A', { kind: 'banned', channel: 'page', at: T0 + 60_000, reason: '账号已被封禁 / 停用' })
    expect(r.confirmed).toBe(true)
    if (r.confirmed) {
      expect(r.kind).toBe('banned')
      expect(r.evidence).toContain('@net:/backend-api/me')
      expect(r.evidence).toContain('@page')
    }
    // 确认后清空：下一条又是单一信号
    expect(c.observe('A', { kind: 'banned', channel: 'page', at: T0 + 61_000, reason: 'x' }).confirmed).toBe(false)
  })
  it('按账号分开；窗口 10 分钟', () => {
    const c = new RiskConfirmer()
    c.observe('A', { kind: 'muted', channel: 'net:/a', at: T0, reason: 'x' })
    expect(c.observe('B', { kind: 'muted', channel: 'net:/b', at: T0 + 1000, reason: 'x' }).confirmed).toBe(false)
    expect(c.observe('A', { kind: 'muted', channel: 'net:/b', at: T0 + 10 * 60_000 + 1, reason: 'x' }).confirmed).toBe(false)
  })
  it('banned + muted：取更重的 banned，到期时间沿用有的那条', () => {
    const c = new RiskConfirmer()
    const until = T0 + 7 * 86400_000
    c.observe('A', { kind: 'muted', channel: 'net:/api/v0/chat/status', at: T0, reason: '账号被禁言', until })
    const r = c.observe('A', { kind: 'banned', channel: 'net:/api/v0/users/current', at: T0 + 5000, reason: '账号已被封禁' })
    expect(r).toMatchObject({ confirmed: true, kind: 'banned', until })
  })
  it('riskChannel', () => {
    expect(riskChannel('/backend-api/me', 'net')).toBe('net:/backend-api/me')
    expect(riskChannel(undefined, 'page')).toBe('page')
    expect(riskChannel(undefined, undefined)).toBe('page')
    expect(riskChannel(undefined, 'net')).toBe('net:?')
  })
})
