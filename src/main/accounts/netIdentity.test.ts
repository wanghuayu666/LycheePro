import { describe, expect, it } from 'vitest'
import { exitGeoFrom, localeForCountry, normalizeLocale, normalizeTimezone } from './netIdentity'

describe('账号网络身份', () => {
  it('时区：空 = 系统；合法 IANA 通过；无效抛错', () => {
    expect(normalizeTimezone('')).toBeUndefined()
    expect(normalizeTimezone(null)).toBeUndefined()
    expect(normalizeTimezone(' America/Los_Angeles ')).toBe('America/Los_Angeles')
    expect(() => normalizeTimezone('Mars/Base')).toThrow(/时区无效/)
  })

  it('语言：规范大小写；无效抛错', () => {
    expect(normalizeLocale('')).toBeUndefined()
    expect(normalizeLocale('en_us')).toBe('en-US')
    expect(normalizeLocale('ja-JP')).toBe('ja-JP')
    expect(() => normalizeLocale('not a locale')).toThrow(/语言无效/)
  })

  it('出口解析：国家 → 时区 / 语言，不带 IP', () => {
    expect(exitGeoFrom({ ip: '1.2.3.4', country: 'JP', timezone: 'Asia/Tokyo', city: 'Tokyo' })).toEqual({ country: 'JP', timezone: 'Asia/Tokyo', locale: 'ja-JP', city: 'Tokyo' })
    expect(exitGeoFrom({ countryCode: 'us', timezone: 'America/New_York' })).toMatchObject({ country: 'US', locale: 'en-US' })
    expect(exitGeoFrom({ country: 'JP' })).toBeNull()
    expect(exitGeoFrom(null)).toBeNull()
    expect(localeForCountry('ZZ')).toBe('en-US')
  })
})
