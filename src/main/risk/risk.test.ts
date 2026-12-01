import { describe, expect, it } from 'vitest'
import type { AccountInfo } from '@shared/types'
import { expiredFiles, localDay } from './dayFiles'
import { pickAccount, availability } from '../chat/route'
import { computeStatus, normalizeAccount, holdActive } from '../accounts/status'
import { devAccountsAllowed } from '../dev/devServer'

const acc = (id: string, extra: Partial<AccountInfo> = {}): AccountInfo => ({ id, platform: 'claude', label: id, enabled: true, status: 'ready', visible: false, createdAt: 0, ...extra })
const base = { threads: {}, load: {}, lastUsed: {} }

describe('退出自动使用（FIXPLAN #37 P1-7，配置驱动，不分平台）', () => {
  const ds = acc('D', { platform: 'deepseek', autoOff: 'level' })
  const risky = acc('R', { autoOff: 'risk' })
  const ok = acc('C')
  it('自动轮询不选 autoOff 的账号', () => {
    for (let i = 0; i < 5; i++) expect(pickAccount({ ...base, accounts: [ds, risky, ok], req: { text: 'x', route: { kind: 'auto' } } }).account.id).toBe('C')
  })
  it('用户明确指定：可以用（手动使用不受影响）', () => {
    expect(pickAccount({ ...base, accounts: [ds, ok], req: { text: 'x', route: { kind: 'account', accountId: 'D' }, strict: true } }).account.id).toBe('D')
  })
  it('自动来源（回传 / 追发 / 开发端口）指定它：拒绝并说明', () => {
    expect(() => pickAccount({ ...base, accounts: [risky, ok], autoSource: true, req: { text: 'x', route: { kind: 'account', accountId: 'R' }, strict: true } })).toThrow(/恢复自动使用/)
    // 非严格：替补也不会选 autoOff 的
    expect(pickAccount({ ...base, accounts: [risky, ds, ok], autoSource: true, req: { text: 'x', route: { kind: 'account', accountId: 'R' } } }).account.id).toBe('C')
  })
  it('只剩 autoOff 账号时自动路由报清楚原因', () => {
    expect(() => pickAccount({ ...base, accounts: [ds, risky], req: { text: 'x', route: { kind: 'auto' } } })).toThrow(/没有可自动使用/)
  })
})

describe('风控锁状态', () => {
  const now = Date.parse('2026-12-01T14:00:00+08:00')
  it('ban：停用并显示原因与到期（到期也不自动恢复）', () => {
    const risk = { level: 'ban' as const, kind: 'muted' as const, reason: '账号被禁言', at: now, until: now + 3600_000 }
    const s = computeStatus({ enabled: false, resident: false, crashed: false, loading: false, login: null, now: now + 7200_000, risk })
    expect(s.status).toBe('disabled')
    expect(s.statusText).toContain('账号被禁言')
    expect(s.statusText).toContain('不会自动恢复')
  })
  it('hold：24 小时内为冷却（不可用），过期后恢复计算', () => {
    const risk = { level: 'hold' as const, kind: 'challenge' as const, reason: '风控挑战', at: now, holdUntil: now + 86400_000 }
    const s = computeStatus({ enabled: true, resident: true, crashed: false, loading: false, login: 'logged_in', now, risk })
    expect(s.status).toBe('cooldown')
    expect(availability({ ...acc('x'), status: s.status, cooldownUntil: s.cooldownUntil! }, now).ok).toBe(false)
    expect(holdActive(risk, now + 86400_001)).toBe(false)
  })
  it('accounts.json 规范化保留风控字段，丢弃非法值', () => {
    const a = normalizeAccount({ id: 'a1', platform: 'claude', riskLock: { level: 'ban', kind: 'muted', reason: 'x', at: 1, until: 2 }, autoPaused: true, region: 'cn' }, () => 'C')!
    expect(a.riskLock?.level).toBe('ban')
    expect(a.autoPaused).toBe(true)
    expect(a.region).toBe('cn')
    const b = normalizeAccount({ id: 'a2', platform: 'claude', riskLock: { level: 'x', kind: 'muted', at: 1 }, region: 'mars' }, () => 'C')!
    expect(b.riskLock).toBeUndefined()
    expect(b.region).toBeUndefined()
  })
})

describe('按天文件保留 30 天', () => {
  it('只删早于保留期的同前缀文件', () => {
    const now = Date.parse('2026-12-31T12:00:00+08:00')
    const names = ['send-2026-11-30.jsonl', 'send-2026-12-01.jsonl', 'send-2026-12-31.jsonl', 'other-2020-01-01.jsonl', 'send-bad.jsonl', 'lizhi-2026-10-01.log']
    expect(expiredFiles(names, 'send-', '.jsonl', now, 30)).toEqual(['send-2026-11-30.jsonl'])
    expect(expiredFiles(names, 'lizhi-', '.log', now, 30)).toEqual(['lizhi-2026-10-01.log'])
    expect(localDay(now)).toBe('2026-12-31')
  })
})

describe('开发开关默认关', () => {
  it('设置或环境变量显式打开才允许', () => {
    expect(devAccountsAllowed({}, {})).toBe(false)
    expect(devAccountsAllowed({ devAccountAccess: false }, { LIZHI_DEV_ACCOUNTS: '0' })).toBe(false)
    expect(devAccountsAllowed({ devAccountAccess: true }, {})).toBe(true)
    expect(devAccountsAllowed({}, { LIZHI_DEV_ACCOUNTS: '1' })).toBe(true)
  })
})
