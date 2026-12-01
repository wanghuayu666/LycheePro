/**
 * 账号网络身份（FIXPLAN #38 隔离）：出口时区 / 语言的校验与「按出口填写」的解析（纯函数，可单测）。
 */

/** IANA 时区校验；空 = 系统值（返回 undefined）；无效抛错 */
export function normalizeTimezone(v: string | null | undefined): string | undefined {
  const t = String(v ?? '').trim()
  if (!t) return undefined
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: t }).resolvedOptions().timeZone
  } catch {
    throw new Error(`时区无效：${t}（需要 IANA 名称，如 America/Los_Angeles、Asia/Tokyo）`)
  }
}

/** 语言（BCP 47）校验并规范大小写；空 = 系统值；无效抛错 */
export function normalizeLocale(v: string | null | undefined): string | undefined {
  const t = String(v ?? '').trim().replace('_', '-')
  if (!t) return undefined
  try {
    const [c] = Intl.getCanonicalLocales(t)
    if (!c || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(c)) throw new Error('bad')
    return c
  } catch {
    throw new Error(`语言无效：${t}（如 en-US、ja-JP、zh-CN）`)
  }
}

/** 出口国家 → 当地浏览器常见的界面语言 */
const COUNTRY_LOCALE: Record<string, string> = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', NZ: 'en-NZ', IE: 'en-IE', IN: 'en-IN', SG: 'en-SG', MY: 'en-MY', PH: 'en-PH',
  JP: 'ja-JP', KR: 'ko-KR', CN: 'zh-CN', HK: 'zh-HK', MO: 'zh-HK', TW: 'zh-TW',
  DE: 'de-DE', AT: 'de-AT', CH: 'de-CH', FR: 'fr-FR', BE: 'fr-BE', NL: 'nl-NL', ES: 'es-ES', MX: 'es-MX', AR: 'es-AR', IT: 'it-IT',
  PT: 'pt-PT', BR: 'pt-BR', SE: 'sv-SE', NO: 'nb-NO', DK: 'da-DK', FI: 'fi-FI', PL: 'pl-PL', CZ: 'cs-CZ', RU: 'ru-RU', UA: 'uk-UA',
  TR: 'tr-TR', IL: 'he-IL', AE: 'ar-AE', SA: 'ar-SA', TH: 'th-TH', VN: 'vi-VN', ID: 'id-ID'
}

export function localeForCountry(country: string | undefined): string {
  return COUNTRY_LOCALE[String(country || '').toUpperCase()] ?? 'en-US'
}

export interface ExitGeo {
  country: string
  timezone: string
  locale: string
  /** 城市（只用于显示） */
  city?: string
}

/** 解析 IP 归属接口的 JSON（ipinfo.io 形状：country / timezone / city）；不含 IP 地址本身 */
export function exitGeoFrom(j: unknown): ExitGeo | null {
  if (!j || typeof j !== 'object') return null
  const o = j as Record<string, unknown>
  const country = typeof o['country'] === 'string' ? o['country'].toUpperCase() : typeof o['countryCode'] === 'string' ? (o['countryCode'] as string).toUpperCase() : ''
  const tzRaw = typeof o['timezone'] === 'string' ? o['timezone'] : ''
  let timezone: string | undefined
  try {
    timezone = normalizeTimezone(tzRaw)
  } catch {
    timezone = undefined
  }
  if (!/^[A-Z]{2}$/.test(country) || !timezone) return null
  return { country, timezone, locale: localeForCountry(country), ...(typeof o['city'] === 'string' && o['city'] ? { city: o['city'] as string } : {}) }
}
