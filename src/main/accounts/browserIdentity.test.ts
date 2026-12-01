import { describe, expect, it } from 'vitest'
import { brandHeader, chromeBrands, greaseBrand, hasChromeBrand } from '../../shared/chromeIdentity'
import { acceptLanguageFor, chromeAcceptLanguageHeader, chromeDefaultLanguages, languageList, pagePermissionAllowed, buildChromeClientHints, buildUaOverride, isGoogleFamilyUrl, normalizeSystemVersion, rewriteIdentityHeaders } from './browserIdentity'
import { sanitizeGoogleRequestHeaders } from './googleOAuthUaGuard'

describe('Chrome 品牌 GREASE（与真实 Chrome 逐字一致）', () => {
  it('已知版本', () => {
    // Chrome 120 / 124 / 131 / 114 真实的 Sec-CH-UA
    expect(brandHeader(chromeBrands('120.0.6099.71'))).toBe('"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"')
    expect(brandHeader(chromeBrands('124.0.6367.60'))).toBe('"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"')
    expect(brandHeader(chromeBrands('131.0.6778.86'))).toBe('"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"')
    expect(greaseBrand(114)).toEqual({ brand: 'Not.A/Brand', version: '8' })
  })
  it('完整版本列表：Chrome / Chromium 用完整版本，GREASE 补 .0.0.0', () => {
    const l = chromeBrands('156.0.7000.12', true)
    expect(l).toHaveLength(3)
    expect(l.find((b) => b.brand === 'Google Chrome')?.version).toBe('156.0.7000.12')
    expect(l.find((b) => b.brand === 'Chromium')?.version).toBe('156.0.7000.12')
    expect(l.find((b) => /^Not/.test(b.brand))?.version).toMatch(/^(8|99|24)\.0\.0\.0$/)
  })
  it('hasChromeBrand', () => {
    expect(hasChromeBrand([{ brand: 'Chromium' }, { brand: 'Not:A-Brand' }])).toBe(false)
    expect(hasChromeBrand(chromeBrands('156.0.0.0'))).toBe(true)
  })
})

describe('Client Hints 与请求头', () => {
  const hints = buildChromeClientHints('156.0.7000.12', 'darwin', 'arm64', '15.1.1')
  it('版本 / 平台 / 架构', () => {
    expect(hints.major).toBe('156')
    expect(hints.secChUa).toContain('"Google Chrome";v="156"')
    expect(hints.secChUa).toContain('"Chromium";v="156"')
    expect(hints.secChUaPlatform).toBe('"macOS"')
    expect(hints.secChUaPlatformVersion).toBe('"15.1.1"')
    expect(hints.secChUaArch).toBe('"arm"')
    expect(hints.secChUaFullVersionList).toContain('"Google Chrome";v="156.0.7000.12"')
  })
  it('normalizeSystemVersion', () => {
    expect(normalizeSystemVersion('15.1')).toBe('15.1.0')
    expect(normalizeSystemVersion('14.7.2')).toBe('14.7.2')
    expect(normalizeSystemVersion('')).toBeNull()
  })
  it('非 Google 域名：只改写已有的头，不凭空添加', () => {
    const out = rewriteIdentityHeaders(
      { 'User-Agent': 'Mozilla/5.0 ... Electron/45 ...', 'sec-ch-ua': '"Chromium";v="156", "Not:A-Brand";v="8"', 'sec-ch-ua-platform': '"macOS"', Accept: '*/*' },
      hints,
      { userAgent: 'CLEAN' }
    )
    expect(out['User-Agent']).toBe('CLEAN')
    expect(out['sec-ch-ua']).toBe(hints.secChUa)
    expect(out['Accept']).toBe('*/*')
    expect(Object.keys(out).some((k) => k.toLowerCase() === 'sec-ch-ua-mobile')).toBe(false)
  })
  it('高熵头存在时也一致', () => {
    const out = rewriteIdentityHeaders({ 'Sec-CH-UA-Full-Version-List': 'x', 'Sec-CH-UA-Arch': '"x86"', 'Sec-CH-UA-Mobile': '?1' }, hints)
    expect(out['Sec-CH-UA-Full-Version-List']).toBe(hints.secChUaFullVersionList)
    expect(out['Sec-CH-UA-Arch']).toBe('"arm"')
    expect(out['Sec-CH-UA-Mobile']).toBe('?0')
  })
  it('addMissing 补齐低熵头；Accept-Language 只在给定时改', () => {
    const out = rewriteIdentityHeaders({ 'Accept-Language': 'zh-CN' }, hints, { addMissing: true })
    expect(out['Sec-CH-UA']).toBe(hints.secChUa)
    expect(out['Sec-CH-UA-Mobile']).toBe('?0')
    expect(out['Sec-CH-UA-Platform']).toBe('"macOS"')
    expect(out['Accept-Language']).toBe('zh-CN')
    expect(rewriteIdentityHeaders({ 'Accept-Language': 'zh-CN' }, hints, { acceptLanguage: 'en-US,en;q=0.8' })['Accept-Language']).toBe('en-US,en;q=0.8')
  })
  it('Google 守卫复用通用改写，品牌含 Google Chrome', () => {
    const out = sanitizeGoogleRequestHeaders({ 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Electron/45.0.0 Safari/537.36' }, '156.0.7000.12', 'darwin')
    expect(out['User-Agent']).not.toMatch(/Electron/)
    expect(out['Sec-CH-UA']).toContain('"Google Chrome";v="156"')
  })
  it('isGoogleFamilyUrl / acceptLanguageFor', () => {
    expect(isGoogleFamilyUrl('https://accounts.google.com/x')).toBe(true)
    expect(isGoogleFamilyUrl('https://chat.deepseek.com/')).toBe(false)
    // 与真 Chrome 一致：语言列表 en-US,en，第 2 项起 q=0.9 递减；不再重复 en（FIXPLAN #38）
    expect(acceptLanguageFor('en-US')).toBe('en-US,en;q=0.9')
    expect(acceptLanguageFor('ja')).toBe('ja')
    expect(acceptLanguageFor('zh-CN')).toBe('zh-CN,zh;q=0.9')
    expect(chromeAcceptLanguageHeader('en-US,en,ja')).toBe('en-US,en;q=0.9,ja;q=0.8')
    expect(languageList('en-US,en;q=0.9,en;q=0.8')).toEqual(['en-US', 'en'])
  })
  it('CDP userAgentMetadata', () => {
    const p = buildUaOverride('UA', hints)
    expect(p.userAgent).toBe('UA')
    expect(p.acceptLanguage).toBeUndefined()
    expect(p.userAgentMetadata.brands).toEqual(hints.brands)
    expect(p.userAgentMetadata.platform).toBe('macOS')
    expect(p.userAgentMetadata.mobile).toBe(false)
    expect(p.userAgentMetadata.formFactors).toEqual(['Desktop'])
    expect(buildUaOverride('UA', hints, 'en-US', false).userAgentMetadata.formFactors).toBeUndefined()
  })
})

describe('与真 Chrome 一致的默认语言与权限（FIXPLAN #37 P2-10）', () => {
  it('chromeDefaultLanguages', () => {
    expect(chromeDefaultLanguages('zh-CN')).toBe('zh-CN,zh')
    expect(chromeDefaultLanguages('en-US')).toBe('en-US,en')
    expect(chromeDefaultLanguages('ja')).toBe('ja')
    expect(chromeDefaultLanguages('zh_CN')).toBe('zh-CN,zh')
    expect(chromeDefaultLanguages('')).toBe('en-US,en')
  })
  it('通知 / 定位 / 读剪贴板默认拒绝，写剪贴板 / 全屏 / 媒体不变', () => {
    for (const p of ['notifications', 'geolocation', 'clipboard-read', 'midiSysex']) expect(pagePermissionAllowed(p)).toBe(false)
    for (const p of ['clipboard-sanitized-write', 'fullscreen', 'media', 'pointerLock']) expect(pagePermissionAllowed(p)).toBe(true)
  })
})
