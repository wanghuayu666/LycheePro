import { describe, expect, it } from 'vitest'
import { EMPTY_NET, netError, netPayload, netSummary, proxyHostLabel, validateLocale, validateProxy, validateTimezone } from './netIdentityForm'

describe('账号网络身份表单（共用校验）', () => {
  it('代理：空 = 直连；协议、主机、端口都要有', () => {
    expect(validateProxy('')).toBeNull()
    expect(validateProxy('  ')).toBeNull()
    expect(validateProxy('socks5://127.0.0.1:7890')).toBeNull()
    expect(validateProxy('http://u:p@1.2.3.4:8080')).toBeNull()
    expect(validateProxy('ftp://1.2.3.4:21')).toMatch(/只支持/)
    expect(validateProxy('http://1.2.3.4')).toMatch(/主机和端口/)
    expect(validateProxy('不是地址')).toMatch(/格式不正确/)
  })
  it('时区 / 语言：空 = 系统；无效报错', () => {
    expect(validateTimezone('')).toBeNull()
    expect(validateTimezone('Asia/Tokyo')).toBeNull()
    expect(validateTimezone('Mars/Base')).toMatch(/时区无效/)
    expect(validateLocale('')).toBeNull()
    expect(validateLocale('ja_JP')).toBeNull()
    expect(validateLocale('???')).toMatch(/语言无效/)
  })
  it('netError 取第一个错误；netPayload 去空白、空项为 null', () => {
    expect(netError(EMPTY_NET)).toBeNull()
    expect(netError({ proxy: 'http://1.2.3.4', timezone: 'Mars/Base', locale: '' })).toMatch(/主机和端口/)
    expect(netError({ proxy: '', timezone: 'Mars/Base', locale: '' })).toMatch(/时区无效/)
    expect(netPayload({ proxy: ' socks5://127.0.0.1:7890 ', timezone: '', locale: ' en-US ' })).toEqual({ proxy: 'socks5://127.0.0.1:7890', timezone: null, locale: 'en-US' })
  })
  it('收起摘要：默认「直连 · 时区和语言跟随系统」；不显示代理用户名密码', () => {
    expect(netSummary(EMPTY_NET)).toBe('直连 · 时区和语言跟随系统')
    expect(netSummary({ proxy: 'socks5://127.0.0.1:7890', timezone: '', locale: '' })).toBe('socks5://127.0.0.1:7890 · 时区和语言跟随系统')
    expect(netSummary({ proxy: 'http://user:secret@1.2.3.4:8080', timezone: 'Asia/Tokyo', locale: '' })).toBe('http://1.2.3.4:8080 · Asia/Tokyo · 语言跟随系统')
    expect(netSummary({ proxy: '', timezone: '', locale: 'ja-JP' })).toBe('直连 · 时区跟随系统 · ja-JP')
    expect(proxyHostLabel('user:pw@bad host')).not.toContain('pw')
  })
})
