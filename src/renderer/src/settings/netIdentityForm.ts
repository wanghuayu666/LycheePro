/**
 * 账号网络身份（代理 / 时区 / 语言）的校验与摘要（纯函数，可单测）。
 * 设置页「代理 / 时区 / 语言」与添加账号弹窗共用（表单组件见 NetFields.tsx）。
 */

export interface NetValue {
  proxy: string
  timezone: string
  locale: string
}

export const EMPTY_NET: NetValue = { proxy: '', timezone: '', locale: '' }

/** 代理地址的格式示例（输入框 placeholder 与错误提示共用） */
export const PROXY_EXAMPLE = 'socks5://127.0.0.1:7890'

/** 校验代理 URL；空串表示不使用代理 */
export function validateProxy(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  try {
    const u = new URL(v)
    if (!['http:', 'https:', 'socks:', 'socks4:', 'socks5:'].includes(u.protocol)) return '只支持 http / https / socks4 / socks5 代理'
    if (!u.hostname || !u.port) return `需要包含主机和端口，例如 ${PROXY_EXAMPLE}`
    return null
  } catch {
    return '代理地址格式不正确，例如 http://127.0.0.1:7890'
  }
}

/** 校验 IANA 时区；空 = 系统 */
export function validateTimezone(raw: string): string | null {
  const v = raw.trim()
  if (!v) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v })
    return null
  } catch {
    return '时区无效，例如 America/Los_Angeles、Asia/Tokyo'
  }
}

/** 校验语言（BCP 47）；空 = 系统 */
export function validateLocale(raw: string): string | null {
  const v = raw.trim().replace('_', '-')
  if (!v) return null
  try {
    const [c] = Intl.getCanonicalLocales(v)
    return c && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(c) ? null : '语言无效，例如 en-US、ja-JP'
  } catch {
    return '语言无效，例如 en-US、ja-JP'
  }
}

/** 三项里第一个错误；全部有效返回 null */
export function netError(v: NetValue): string | null {
  return validateProxy(v.proxy) || validateTimezone(v.timezone) || validateLocale(v.locale)
}

/** 去掉首尾空白；空项变 null（给主进程） */
export function netPayload(v: NetValue): { proxy: string | null; timezone: string | null; locale: string | null } {
  return { proxy: v.proxy.trim() || null, timezone: v.timezone.trim() || null, locale: v.locale.trim() || null }
}

/** 显示用代理：只留 协议://主机:端口（不显示用户名密码） */
export function proxyHostLabel(raw: string): string {
  const v = raw.trim()
  if (!v) return ''
  try {
    const u = new URL(v)
    return `${u.protocol.replace(/:$/, '')}://${u.host}`
  } catch {
    return v.replace(/^[^@]*@/, '')
  }
}

/** 收起时的一行摘要：「直连 · 时区和语言跟随系统」「socks5://127.0.0.1:7890 · Asia/Tokyo · ja-JP」 */
export function netSummary(v: NetValue): string {
  const proxy = v.proxy.trim()
  const tz = v.timezone.trim()
  const loc = v.locale.trim()
  const head = proxy ? proxyHostLabel(proxy) : '直连'
  if (!tz && !loc) return `${head} · 时区和语言跟随系统`
  return [head, tz || '时区跟随系统', loc || '语言跟随系统'].join(' · ')
}

export const COMMON_TZ = ['America/Los_Angeles', 'America/New_York', 'America/Chicago', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Asia/Tokyo', 'Asia/Singapore', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Seoul', 'Asia/Shanghai', 'Australia/Sydney']
export const COMMON_LOCALE = ['en-US', 'en-GB', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-HK', 'zh-TW', 'de-DE', 'fr-FR', 'en-SG']
