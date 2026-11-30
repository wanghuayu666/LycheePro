import { describe, expect, it } from 'vitest'
import { computeStatus, nextDefaultLabel, normalizeAccountsFile, partitionFor, type StatusInput } from './status'

const base: StatusInput = { enabled: true, resident: true, crashed: false, loading: false, login: 'logged_in', now: 1000 }

describe('computeStatus', () => {
  it('停用 / 休眠 / 崩溃', () => {
    expect(computeStatus({ ...base, enabled: false }).status).toBe('disabled')
    expect(computeStatus({ ...base, resident: false }).status).toBe('sleeping')
    expect(computeStatus({ ...base, crashed: true }).status).toBe('error')
  })
  it('加载中与登录检测', () => {
    expect(computeStatus({ ...base, loading: true }).status).toBe('loading')
    expect(computeStatus({ ...base, login: null }).status).toBe('loading')
    expect(computeStatus({ ...base, login: 'logged_out' }).status).toBe('needs_login')
    expect(computeStatus({ ...base, login: 'unknown' }).status).toBe('needs_login')
  })
  it('忙碌优先于加载中', () => {
    expect(computeStatus({ ...base, loading: true, run: { status: 'busy' } }).status).toBe('busy')
  })
  it('capture 设置的状态', () => {
    expect(computeStatus({ ...base, run: { status: 'needs_login' } }).status).toBe('needs_login')
    expect(computeStatus({ ...base, run: { status: 'error', text: 'x' } })).toEqual({ status: 'error', statusText: 'x' })
    expect(computeStatus({ ...base, run: { status: 'cooldown', cooldownUntil: 5000 } })).toMatchObject({ status: 'cooldown', cooldownUntil: 5000 })
  })
  it('冷却到期自动回到 ready', () => {
    expect(computeStatus({ ...base, now: 6000, run: { status: 'cooldown', cooldownUntil: 5000 } }).status).toBe('ready')
  })
  it('就绪与重复账号提示', () => {
    expect(computeStatus(base).status).toBe('ready')
    expect(computeStatus({ ...base, duplicateOf: 'ChatGPT' }).statusText).toContain('ChatGPT')
  })
})

describe('持久化与名额', () => {
  it('规范化文件：去重、丢弃非法记录、补默认名', () => {
    const f = normalizeAccountsFile(
      {
        accounts: [
          { id: 'a1', platform: 'claude', enabled: false, createdAt: 1 },
          { id: 'a1', platform: 'claude' },
          { id: 'bad id!', platform: 'claude' },
          { id: 'b2', platform: 'nope' },
          { id: 'c3', platform: 'grok', label: '  我的 Grok ', identity: ' x ', proxy: '' }
        ]
      },
      (p) => p.toUpperCase()
    )
    expect(f.accounts).toEqual([
      { id: 'a1', platform: 'claude', label: 'CLAUDE', enabled: false, createdAt: 1 },
      expect.objectContaining({ id: 'c3', label: '我的 Grok', identity: 'x', enabled: true })
    ])
    expect(f.accounts[1].proxy).toBeUndefined()
    expect(normalizeAccountsFile(null, () => '').accounts).toEqual([])
  })
  it('分区名', () => {
    expect(partitionFor('123e4567-e89b-12d3-a456-426614174000')).toBe('persist:lz-123e4567-e89b-12d3-a456-426614174000')
    expect(() => partitionFor('../x')).toThrow()
  })
  it('默认名递增', () => {
    expect(nextDefaultLabel('ChatGPT', [])).toBe('ChatGPT')
    expect(nextDefaultLabel('ChatGPT', ['ChatGPT', 'ChatGPT 2'])).toBe('ChatGPT 3')
  })
})

describe('冷账号与唤醒（#34）', () => {
  const cold: StatusInput = { ...base, resident: false, login: null }
  it('冷账号默认休眠，排队唤醒时文案变「唤醒中」', () => {
    expect(computeStatus(cold).status).toBe('sleeping')
    expect(computeStatus({ ...cold, waking: true })).toMatchObject({ status: 'sleeping', statusText: expect.stringContaining('唤醒中') })
  })
  it('冷账号保留额度冷却与已确认的未登录', () => {
    expect(computeStatus({ ...cold, run: { status: 'cooldown', cooldownUntil: 5000 } }).status).toBe('cooldown')
    expect(computeStatus({ ...cold, now: 6000, run: { status: 'cooldown', cooldownUntil: 5000 } }).status).toBe('sleeping')
    expect(computeStatus({ ...cold, lastLogin: 'logged_out' }).status).toBe('needs_login')
    expect(computeStatus({ ...cold, lastLogin: 'unknown' }).status).toBe('sleeping')
    expect(computeStatus({ ...cold, run: { status: 'error', text: 'x' } }).status).toBe('sleeping')
  })
  it('首次加载中显示唤醒中', () => {
    expect(computeStatus({ ...base, loading: true, waking: true })).toEqual({ status: 'loading', statusText: '唤醒中…' })
    expect(computeStatus({ ...base, login: null, waking: true }).statusText).toBe('唤醒中…')
  })
})
