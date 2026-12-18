/**
 * 账号页面的浏览器身份一致性（FIXPLAN #36 ①⑤）：所有账号会话、所有域名的 UA / Client Hints / navigator.userAgentData
 * 与「同版本 macOS 上的 Google Chrome」一致。
 *
 *  - 请求头：每个账号会话只挂一个 onBeforeSendHeaders（Electron 每个会话只保留一个），
 *    Google 登录相关域名走原有的 Google 规则（缺的低熵头会补上），其它域名只改写已存在的 UA / Sec-CH-UA* 头（不凭空添加）。
 *  - 页面内：用 DevTools 协议 Emulation.setUserAgentOverride（userAgentMetadata）由浏览器原生提供
 *    navigator.userAgentData / getHighEntropyValues 与高熵请求头，不在页面里挂任何 JS 钩子；
 *    跨进程 iframe（验证码等）经 Target.setAutoAttach 同样设置后再放行。
 *  - 语言 / 时区：只在账号配了代理且设置了 locale / timezone 时才覆盖，否则保持系统值。
 *
 * 纯函数（构造 Client Hints、改写请求头、CDP 参数）可单测；安装函数只做接线。
 */
import { release as osRelease } from 'node:os'
import type { Session, WebContents } from 'electron'
import { brandHeader, chromeBrands, chromeMajor, type BrandVersion } from '../../shared/chromeIdentity'

export const DEFAULT_CHROME_VERSION = '140.0.0.0'

export interface PlatformHint {
  header: '"Windows"' | '"macOS"' | '"Linux"'
  uaDataPlatform: 'Windows' | 'macOS' | 'Linux'
  uaOsSegment: string
  platformVersion: string
  architecture: 'x86' | 'arm'
  bitness: '32' | '64'
  oscpu: string
}

function resolvePlatformVersion(platform: NodeJS.Platform, releaseStr?: string): string {
  const effectiveRelease = releaseStr ?? (platform === process.platform ? osRelease() : '')
  if (platform === 'win32') {
    const match = /^10\.0\.(\d+)/.exec(effectiveRelease)
    if (match) return Number(match[1]) >= 22000 ? '15.0.0' : '10.0.0'
    return '15.0.0'
  }
  if (platform === 'darwin') {
    const major = Number(effectiveRelease.split('.')[0])
    if (Number.isFinite(major) && major >= 20) return `${Math.max(14, major - 9)}.0.0`
    return '15.0.0'
  }
  return '6.8.0'
}

/** 真实系统版本（Electron 主进程 process.getSystemVersion，形如 15.1.1）→ Chrome 的 platformVersion（补齐三段） */
export function normalizeSystemVersion(v: string | undefined | null): string | null {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v ?? '').trim())
  if (!m) return null
  return `${m[1]}.${m[2] ?? '0'}.${m[3] ?? '0'}`
}

export function resolvePlatformHint(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  releaseStr?: string,
  systemVersion?: string | null
): PlatformHint {
  const architecture: 'x86' | 'arm' = arch === 'arm64' || arch === 'arm' ? 'arm' : 'x86'
  const bitness: '32' | '64' = arch === 'ia32' || arch === 'arm' ? '32' : '64'
  const platformVersion = (platform === 'darwin' && normalizeSystemVersion(systemVersion)) || resolvePlatformVersion(platform, releaseStr)
  if (platform === 'win32') {
    return { header: '"Windows"', uaDataPlatform: 'Windows', uaOsSegment: 'Windows NT 10.0; Win64; x64', platformVersion, architecture, bitness, oscpu: 'Windows NT 10.0; Win64; x64' }
  }
  if (platform === 'darwin') {
    return { header: '"macOS"', uaDataPlatform: 'macOS', uaOsSegment: 'Macintosh; Intel Mac OS X 10_15_7', platformVersion, architecture, bitness, oscpu: 'Intel Mac OS X 10.15' }
  }
  return { header: '"Linux"', uaDataPlatform: 'Linux', uaOsSegment: 'X11; Linux x86_64', platformVersion, architecture, bitness, oscpu: 'Linux x86_64' }
}

export function normalizeChromeVersion(chromeVersion: string | undefined = process.versions?.chrome): string {
  return chromeMajor(chromeVersion) !== null ? String(chromeVersion) : DEFAULT_CHROME_VERSION
}

export interface ChromeClientHints {
  major: string
  full: string
  secChUa: string
  secChUaFullVersion: string
  secChUaFullVersionList: string
  secChUaPlatform: '"Windows"' | '"macOS"' | '"Linux"'
  secChUaPlatformVersion: string
  secChUaArch: '"x86"' | '"arm"'
  secChUaBitness: '"32"' | '"64"'
  secChUaModel: '""'
  secChUaWow64: '?0'
  secChUaFormFactors: '"Desktop"'
  uaDataPlatform: 'Windows' | 'macOS' | 'Linux'
  platformVersion: string
  architecture: 'x86' | 'arm'
  bitness: '32' | '64'
  oscpu: string
  brands: BrandVersion[]
  fullVersionList: BrandVersion[]
}

/** 与 UA 同版本的 Google Chrome Client Hints（品牌含 Google Chrome / Chromium / GREASE） */
export function buildChromeClientHints(
  chromeVersion: string | undefined = process.versions?.chrome,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  systemVersion?: string | null
): ChromeClientHints {
  const full = normalizeChromeVersion(chromeVersion)
  const major = String(chromeMajor(full) ?? 140)
  const { header, uaDataPlatform, platformVersion, architecture, bitness, oscpu } = resolvePlatformHint(platform, arch, undefined, systemVersion)
  const brands = chromeBrands(full, false)
  const fullVersionList = chromeBrands(full, true)
  return {
    major,
    full,
    secChUa: brandHeader(brands),
    secChUaFullVersion: `"${full}"`,
    secChUaFullVersionList: brandHeader(fullVersionList),
    secChUaPlatform: header,
    secChUaPlatformVersion: `"${platformVersion}"`,
    secChUaArch: `"${architecture}"`,
    secChUaBitness: `"${bitness}"`,
    secChUaModel: '""',
    secChUaWow64: '?0',
    secChUaFormFactors: '"Desktop"',
    uaDataPlatform,
    platformVersion,
    architecture,
    bitness,
    oscpu,
    brands,
    fullVersionList
  }
}

/** 已存在的 Client Hints 头 → 一致的值（小写头名） */
function hintValue(lower: string, hints: ChromeClientHints): string | undefined {
  switch (lower) {
    case 'sec-ch-ua':
      return hints.secChUa
    case 'sec-ch-ua-full-version':
      return hints.secChUaFullVersion
    case 'sec-ch-ua-full-version-list':
      return hints.secChUaFullVersionList
    case 'sec-ch-ua-platform':
      return hints.secChUaPlatform
    case 'sec-ch-ua-platform-version':
      return hints.secChUaPlatformVersion
    case 'sec-ch-ua-mobile':
      return '?0'
    case 'sec-ch-ua-arch':
      return hints.secChUaArch
    case 'sec-ch-ua-bitness':
      return hints.secChUaBitness
    case 'sec-ch-ua-model':
      return hints.secChUaModel
    case 'sec-ch-ua-wow64':
      return hints.secChUaWow64
    case 'sec-ch-ua-form-factors':
      return hints.secChUaFormFactors
    default:
      return undefined
  }
}

export interface RewriteOptions {
  /** 干净 UA（缺省不改 User-Agent） */
  userAgent?: string
  /** 补上缺失的低熵头（Sec-CH-UA / -Mobile / -Platform）；只对 https 请求有意义 */
  addMissing?: boolean
  /** Accept-Language（只在账号配置了语言时传） */
  acceptLanguage?: string
}

/**
 * 改写请求头：UA 与 Sec-CH-UA* 与 hints 一致。默认只改写已存在的头（与浏览器自己决定发哪些头一致），
 * addMissing 时补齐三个低熵头。返回新对象，不改入参。
 */
export function rewriteIdentityHeaders(headers: Record<string, string>, hints: ChromeClientHints, opts: RewriteOptions = {}): Record<string, string> {
  const next: Record<string, string> = { ...headers }
  const seen = new Set<string>()
  for (const key of Object.keys(next)) {
    const lower = key.toLowerCase()
    seen.add(lower)
    if (lower === 'user-agent') {
      if (opts.userAgent) next[key] = opts.userAgent
      continue
    }
    if (lower === 'accept-language') {
      if (opts.acceptLanguage) next[key] = opts.acceptLanguage
      continue
    }
    const v = hintValue(lower, hints)
    if (v !== undefined) next[key] = v
  }
  if (opts.userAgent && !seen.has('user-agent') && opts.addMissing) next['User-Agent'] = opts.userAgent
  if (opts.addMissing) {
    if (!seen.has('sec-ch-ua')) next['Sec-CH-UA'] = hints.secChUa
    if (!seen.has('sec-ch-ua-mobile')) next['Sec-CH-UA-Mobile'] = '?0'
    if (!seen.has('sec-ch-ua-platform')) next['Sec-CH-UA-Platform'] = hints.secChUaPlatform
  }
  return next
}

/**
 * 真 Chrome 新装时的默认语言列表（navigator.languages / Accept-Language 的来源；FIXPLAN #37 P2-10）：
 * 界面语言带地区时为「zh-CN,zh」「en-US,en」，否则只有它自己。Electron 默认取 macOS 的偏好语言列表
 * （如 zh-CN,zh-Hans-CN,en-CN），与 Chrome 不一致，这里按 Chrome 的规则给。
 */
export function chromeDefaultLanguages(locale: string): string {
  const l = String(locale || '').trim().replace('_', '-')
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(l)) return 'en-US,en'
  const base = l.split('-')[0]!.toLowerCase()
  return base !== l.toLowerCase() ? `${l},${base}` : l
}

/**
 * 账号页默认拒绝的权限（FIXPLAN #37 P2-10）：Electron 默认全部授予，页面里 Notification.permission / permissions.query
 * 都是 granted，真 Chrome 新装是 default / prompt。拒绝后为 denied（真 Chrome 用户拒绝过时的合法状态），也更安全。
 * 不涉及的权限（剪贴板写入、全屏、指针锁定、媒体等）保持 Electron 默认。
 */
export const DENIED_PERMISSIONS: ReadonlySet<string> = new Set([
  'notifications',
  'geolocation',
  'clipboard-read',
  'midi',
  'midiSysex',
  'idle-detection',
  'window-management',
  'storage-access',
  'top-level-storage-access',
  'hid',
  'serial',
  'usb',
  'speaker-selection',
  'keyboardLock'
])

export function pagePermissionAllowed(permission: string): boolean {
  return !DENIED_PERMISSIONS.has(permission)
}

/**
 * 由 locale（zh-CN / en-US）生成与真 Chrome 一致的 Accept-Language 头值（FIXPLAN #38）：
 * 语言列表按 chromeDefaultLanguages（en-US → en-US,en），第 2 项起 q=0.9、0.8…（Chrome 自己就是这样加 q 值）。
 */
export function acceptLanguageFor(locale: string): string {
  const l = locale.trim()
  if (!l) return ''
  return chromeAcceptLanguageHeader(chromeDefaultLanguages(l))
}

/** 语言列表（逗号分隔）→ Chrome 的 Accept-Language 头（第 1 项无 q，之后每项 q 递减 0.1，最低 0.1） */
export function chromeAcceptLanguageHeader(list: string): string {
  const langs = languageList(list)
  return langs.map((x, i) => (i === 0 ? x : `${x};q=${Math.max(0.1, 1 - i / 10).toFixed(1)}`)).join(',')
}

/** 去掉 q 值、去重后的语言列表 */
export function languageList(v: string): string[] {
  const out: string[] = []
  for (const part of String(v || '').split(',')) {
    const x = part.split(';')[0]!.trim()
    if (x && !out.includes(x)) out.push(x)
  }
  return out
}

/* ------------------------------------------------------------------ CDP：页面内原生 userAgentData */

export interface UaMetadata {
  brands: BrandVersion[]
  fullVersionList: BrandVersion[]
  fullVersion: string
  platform: string
  platformVersion: string
  architecture: string
  model: string
  mobile: boolean
  bitness: string
  wow64: boolean
  formFactors?: string[]
}

/** Emulation.setUserAgentOverride 的参数（userAgentMetadata 让 navigator.userAgentData 与高熵头由浏览器原生给出） */
export function buildUaOverride(userAgent: string, hints: ChromeClientHints, acceptLanguage?: string, withFormFactors = true): { userAgent: string; acceptLanguage?: string; userAgentMetadata: UaMetadata } {
  const meta: UaMetadata = {
    brands: hints.brands.map((b) => ({ ...b })),
    fullVersionList: hints.fullVersionList.map((b) => ({ ...b })),
    fullVersion: hints.full,
    platform: hints.uaDataPlatform,
    platformVersion: hints.platformVersion,
    architecture: hints.architecture,
    model: '',
    mobile: false,
    bitness: hints.bitness,
    wow64: false,
    ...(withFormFactors ? { formFactors: ['Desktop'] } : {})
  }
  return { userAgent, ...(acceptLanguage ? { acceptLanguage } : {}), userAgentMetadata: meta }
}

/* ------------------------------------------------------------------ 安装 */

export interface SessionIdentity {
  /** 干净 UA */
  userAgent: string
  hints: ChromeClientHints
  acceptLanguage?: string
  /**
   * 页面语言列表（navigator.languages 与该页请求的 Accept-Language，由浏览器按 Chrome 规则加 q 值）：
   * 没配代理语言时用真 Chrome 的默认（zh-CN,zh），只经 CDP 设置，不改写请求头（FIXPLAN #37 P2-10）
   */
  pageLanguages?: string
}

/** Google 登录相关域名（缺失的低熵头补齐，沿用原 Google 守卫行为） */
const GOOGLE_HOST_RE = /(?:^|\.)(?:google\.com|youtube\.com|gstatic\.com|googleapis\.com|googleusercontent\.com)$/i

export function isGoogleFamilyUrl(url: string): boolean {
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && GOOGLE_HOST_RE.test(u.hostname)
  } catch {
    return false
  }
}

const identities = new WeakMap<object, SessionIdentity>()

/** 账号会话：一个 onBeforeSendHeaders 覆盖所有域名（再次调用只更新身份，不重复挂） */
export function installSessionIdentity(ses: Session, ident: SessionIdentity): void {
  const had = identities.has(ses)
  identities.set(ses, ident)
  if (had) return
  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const cur = identities.get(ses)
    if (!cur) return callback({ requestHeaders: details.requestHeaders })
    let https = false
    try {
      https = new URL(details.url).protocol === 'https:'
    } catch {
      /* ignore */
    }
    const google = isGoogleFamilyUrl(details.url)
    callback({
      requestHeaders: rewriteIdentityHeaders(details.requestHeaders, cur.hints, {
        userAgent: cur.userAgent,
        addMissing: google && https,
        ...(cur.acceptLanguage ? { acceptLanguage: cur.acceptLanguage } : {})
      })
    })
  })
}

export function sessionIdentityOf(ses: Session): SessionIdentity | undefined {
  return identities.get(ses)
}

export interface PageIdentityOptions {
  /** IANA 时区（仅账号配了代理时传） */
  timezone?: string
  /** 语言（zh-CN 等，仅账号配了代理时传） */
  locale?: string
  log?: (text: string) => void
}

const attachedPages = new WeakSet<object>()
/** 每个页面当前的身份与时区 / 语言（可在运行中更新，跨进程 iframe 附加时读最新值） */
const pageState = new WeakMap<object, { ident: SessionIdentity; opts: PageIdentityOptions }>()

type CdpSend = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>

async function sendUa(send: CdpSend, ident: SessionIdentity, sessionId?: string): Promise<void> {
  // CDP 要的是语言列表（navigator.languages 由它得出，Chrome 自己给请求头加 q 值）
  const acceptLanguage = ident.pageLanguages ?? (ident.acceptLanguage ? languageList(ident.acceptLanguage).join(',') : undefined)
  try {
    await send('Emulation.setUserAgentOverride', buildUaOverride(ident.userAgent, ident.hints, acceptLanguage, true), sessionId)
  } catch {
    // 旧协议不认 formFactors：去掉再试
    await send('Emulation.setUserAgentOverride', buildUaOverride(ident.userAgent, ident.hints, acceptLanguage, false), sessionId)
  }
}

/** 时区 / 语言覆盖；reset=true 时没设置的项清除覆盖（回到系统值） */
async function sendLocale(send: CdpSend, opts: PageIdentityOptions, reset: boolean, sessionId?: string): Promise<void> {
  if (opts.timezone || reset) await send('Emulation.setTimezoneOverride', { timezoneId: opts.timezone ?? '' }, sessionId).catch(() => undefined)
  if (opts.locale || reset) await send('Emulation.setLocaleOverride', opts.locale ? { locale: opts.locale } : {}, sessionId).catch(() => undefined)
}

/**
 * 运行中更新页面的语言 / 时区（账号设置里改了代理 / 时区 / 语言）：主页面立即生效，跨进程 iframe 下次附加时用新值
 * （调用方随后重载页面，所有 frame 都会重新附加）。
 */
export async function updatePageIdentity(wc: WebContents, ident: SessionIdentity, opts: PageIdentityOptions): Promise<void> {
  const prev = pageState.get(wc)
  pageState.set(wc, { ident, opts: { ...opts, ...(prev?.opts.log ? { log: prev.opts.log } : {}) } })
  const dbg = wc.debugger
  if (!attachedPages.has(wc) || !dbg.isAttached()) return
  const send: CdpSend = (method, params = {}, sessionId) => (sessionId ? dbg.sendCommand(method, params, sessionId) : dbg.sendCommand(method, params))
  await sendUa(send, ident).catch(() => undefined)
  await sendLocale(send, opts, true)
}

/**
 * 页面身份（CDP）：在 loadURL 之前发起。原生提供 navigator.userAgentData（brands / getHighEntropyValues），
 * 跨进程 iframe 自动附加后同样设置再放行。失败只记日志（请求头仍由会话层改写）。
 * 注意：调用方不要 await 它 —— 新建的 WebContents 尚无 renderer 时 sendCommand 的 Promise 可能一直不返回
 * （Electron 45 / Windows），等它会把 loadURL 卡死。
 */
export async function applyPageIdentity(wc: WebContents, ident: SessionIdentity, opts: PageIdentityOptions = {}): Promise<boolean> {
  if (attachedPages.has(wc)) return true
  pageState.set(wc, { ident, opts })
  const dbg = wc.debugger
  try {
    if (!dbg.isAttached()) dbg.attach('1.3')
  } catch (e) {
    opts.log?.(`页面身份：无法附加调试协议（${String((e as Error)?.message || e)}），只改写请求头`)
    return false
  }
  attachedPages.add(wc)
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> =>
    sessionId ? dbg.sendCommand(method, params, sessionId) : dbg.sendCommand(method, params)
  const cur = (): { ident: SessionIdentity; opts: PageIdentityOptions } => pageState.get(wc) ?? { ident, opts }
  const setUa = (sessionId?: string): Promise<void> => sendUa(send, cur().ident, sessionId)
  const setLocale = (sessionId?: string): Promise<void> => sendLocale(send, cur().opts, false, sessionId)
  const autoAttach = (sessionId?: string): Promise<unknown> =>
    send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => undefined)

  dbg.on('message', (_event, method, params, sessionId) => {
    if (method !== 'Target.attachedToTarget') return
    const p = params as { sessionId?: string; targetInfo?: { type?: string }; waitingForDebugger?: boolean }
    const sid = p.sessionId
    if (!sid) return
    const type = p.targetInfo?.type || ''
    void (async () => {
      try {
        if (type === 'iframe' || type === 'page' || type === 'worker') {
          await setUa(sid).catch(() => undefined)
          if (type !== 'worker') await setLocale(sid)
          if (type !== 'worker') await autoAttach(sid)
        }
      } finally {
        // 无论成败都放行，绝不让子 frame 卡在等待调试器
        if (p.waitingForDebugger !== false) await send('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => undefined)
      }
    })()
    void sessionId
  })
  dbg.on('detach', (_e, reason) => {
    attachedPages.delete(wc)
    opts.log?.(`页面身份：调试协议已断开（${reason}）`)
  })
  try {
    await setUa()
    await setLocale()
    await autoAttach()
    return true
  } catch (e) {
    opts.log?.(`页面身份设置失败：${String((e as Error)?.message || e)}`)
    return false
  }
}
