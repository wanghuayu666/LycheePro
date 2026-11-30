import { describe, expect, it } from 'vitest'
import { maskProxyUrl, normalizeProxyUrl, requireValidProxyUrl, restoreMaskedPassword, toElectronProxy } from './proxy'

describe('proxy', () => {
  it('规范化', () => {
    expect(normalizeProxyUrl('127.0.0.1:7890')).toBe('http://127.0.0.1:7890')
    expect(normalizeProxyUrl('socks5h://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080')
    expect(normalizeProxyUrl('https://p.example.com')).toBe('https://p.example.com:443')
    expect(normalizeProxyUrl('http://u:p@h:8080')).toBe('http://u:p@h:8080')
    expect(normalizeProxyUrl('ftp://h:21')).toBe(null)
    expect(normalizeProxyUrl('h')).toBe(null)
    expect(normalizeProxyUrl('')).toBe(null)
  })
  it('保存校验', () => {
    expect(requireValidProxyUrl('  ')).toBeUndefined()
    expect(() => requireValidProxyUrl('nope://x')).toThrow()
  })
  it('转换为 Electron 配置', () => {
    expect(toElectronProxy(undefined).config).toEqual({ mode: 'direct' })
    expect(toElectronProxy('socks5://127.0.0.1:1080').config).toEqual({ mode: 'fixed_servers', proxyRules: 'socks5://127.0.0.1:1080', proxyBypassRules: '<local>' })
    const p = toElectronProxy('http://us%40er:p%3Ass@h:8080')
    expect(p.config).toMatchObject({ proxyRules: 'http://h:8080' })
    expect(p.credentials).toEqual({ username: 'us@er', password: 'p:ss' })
    expect(toElectronProxy('https://h:443').config).toMatchObject({ proxyRules: 'https://h:443' })
    expect(() => toElectronProxy('socks5://u:p@h:1080')).toThrow()
  })
  it('密码遮蔽与还原', () => {
    expect(maskProxyUrl('http://u:secret@h:8080')).toBe('http://u:***@h:8080')
    expect(maskProxyUrl('http://h:8080')).toBe('http://h:8080')
    expect(restoreMaskedPassword('http://u:***@h:8080', 'http://u:secret@h:8080')).toBe('http://u:secret@h:8080')
    expect(restoreMaskedPassword('http://v:***@h:8080', 'http://u:secret@h:8080')).toBe('http://v:***@h:8080')
    expect(restoreMaskedPassword(null, 'http://u:secret@h:8080')).toBe(null)
  })
})
