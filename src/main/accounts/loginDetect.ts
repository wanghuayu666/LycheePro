/**
 * 网页 AI 登录检测（纯逻辑，不依赖 Electron，可单测）。移植自参考工程 webai/workers/loginDetect.ts。
 *
 * 判定依据（两路合议）：
 *  1. 分区 cookie（主进程 session.cookies，能读到 HttpOnly）：
 *     - ChatGPT  `__Secure-next-auth.session-token`（NextAuth，可能被拆成 `.0` `.1` 分片）
 *     - Claude   `sessionKey`
 *     - Gemini   Google 账号 cookie `__Secure-1PSID` / `SID`（.google.com）
 *     - Grok     `sso` / `sso-rw`（.grok.com；游客只有 x-anonuserid）
 *     - DeepSeek 不用 cookie，登录态在页面 localStorage `userToken`
 *  2. 页面探针（loginProbe.ts，同源 fetch / DOM / localStorage，在页面 MAIN world 执行）
 *  另外 URL 落在登录页（/auth/login、/login、/sign_in…）一律视为未登录。
 *
 * 只要有一路明确说「已登录」就算已登录；两路都给不出肯定结论时为 unknown（按未登录处理，不派单）。
 */
import type { Platform } from '@shared/types'

export type LoginState = 'logged_in' | 'logged_out' | 'unknown'

/** 页面探针的返回 */
export interface LoginProbeResult {
  /** true = 页面确认已登录；false = 页面确认未登录；null/undefined = 判断不了 */
  loggedIn?: boolean | null
  /** 账号标识（邮箱 / 用户名 / 手机号），只用于本地显示 */
  identity?: string
  reason?: string
}

export interface LoginVerdict {
  state: LoginState
  identity?: string
  /** 判定来源，便于诊断 */
  via: 'cookie' | 'probe' | 'url' | 'none'
}

/** 每个平台的登录 cookie：去哪些 URL 读、哪些名字算登录 */
export const AUTH_COOKIE_RULES: Record<Platform, { urls: string[]; names: RegExp[] } | null> = {
  chatgpt: { urls: ['https://chatgpt.com/'], names: [/^__Secure-next-auth\.session-token(\.\d+)?$/] },
  claude: { urls: ['https://claude.ai/'], names: [/^sessionKey$/] },
  gemini: { urls: ['https://gemini.google.com/', 'https://accounts.google.com/'], names: [/^__Secure-1PSID$/, /^SID$/] },
  grok: { urls: ['https://grok.com/'], names: [/^sso$/, /^sso-rw$/] },
  deepseek: null
}

/** 新账号添加后打开的登录页（登录完成后各平台会自己跳回首页） */
export const LOGIN_PAGE_URL: Record<Platform, string> = {
  chatgpt: 'https://chatgpt.com/auth/login',
  claude: 'https://claude.ai/login',
  gemini:
    'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp&followup=https%3A%2F%2Fgemini.google.com%2Fapp',
  grok: 'https://accounts.x.ai/sign-in?redirect=grok-com',
  deepseek: 'https://chat.deepseek.com/sign_in'
}

/** 根据 URL 判断平台 */
export function detectPlatform(url: string | null | undefined): Platform | null {
  if (!url) return null
  let h: string
  try {
    h = new URL(url).hostname
  } catch {
    return null
  }
  if (h === 'gemini.google.com') return 'gemini'
  if (h === 'chatgpt.com' || h === 'chat.openai.com') return 'chatgpt'
  if (h === 'claude.ai') return 'claude'
  if (h === 'grok.com') return 'grok'
  if (h === 'chat.deepseek.com') return 'deepseek'
  return null
}

/** 当前 URL 是否是平台的登录 / 注册页 */
export function isLoginPageUrl(url: string | null | undefined): boolean {
  if (!url) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  const h = u.hostname
  const p = u.pathname
  if (h === 'accounts.google.com' || h === 'accounts.x.ai' || h === 'auth.openai.com' || h === 'auth0.openai.com') return true
  if ((h === 'chatgpt.com' || h === 'chat.openai.com') && /^\/auth\//.test(p)) return true
  if (h === 'claude.ai' && /^\/(login|signup|magic-link)/.test(p)) return true
  if (h === 'grok.com' && /^\/(sign-in|sign-up|signin|login)/.test(p)) return true
  if (h === 'chat.deepseek.com' && /^\/(sign_in|sign_up|login)/.test(p)) return true
  return false
}

export function hasAuthCookie(platform: Platform, cookieNames: Iterable<string>): boolean {
  const rule = AUTH_COOKIE_RULES[platform]
  if (!rule) return false
  for (const name of cookieNames) if (rule.names.some((re) => re.test(name))) return true
  return false
}

/** cookie 名是否属于该平台的登录 cookie（用于 cookie 变化时决定要不要重新检测） */
export function isAuthCookieName(platform: Platform, name: string): boolean {
  const rule = AUTH_COOKIE_RULES[platform]
  return !!rule && rule.names.some((re) => re.test(name))
}

export function cleanIdentity(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.replace(/\s+/g, ' ').trim().slice(0, 120)
  return s || undefined
}

/**
 * 合议出最终登录状态。
 * @param cookieNames 分区里读到的 cookie 名；null = 读不了
 */
export function decideLogin(
  platform: Platform,
  input: { url?: string | null; cookieNames?: Iterable<string> | null; probe?: LoginProbeResult | null }
): LoginVerdict {
  const identity = input.probe?.loggedIn === true ? cleanIdentity(input.probe.identity) : undefined
  if (isLoginPageUrl(input.url)) return { state: 'logged_out', via: 'url' }
  const cookie = input.cookieNames ? hasAuthCookie(platform, input.cookieNames) : null
  if (cookie === true) return { state: 'logged_in', identity, via: 'cookie' }
  if (input.probe?.loggedIn === true) return { state: 'logged_in', identity, via: 'probe' }
  if (input.probe?.loggedIn === false) return { state: 'logged_out', via: 'probe' }
  // cookie 读得到但没有登录 cookie：用 cookie 判登录的平台就是未登录
  if (cookie === false && AUTH_COOKIE_RULES[platform]) return { state: 'logged_out', via: 'cookie' }
  return { state: 'unknown', via: 'none' }
}

/** 同平台其它账号里找出账号标识相同的那个（不区分大小写） */
export function findDuplicateAccount<T extends { id: string; platform: string; identity?: string }>(
  self: T,
  all: ReadonlyArray<T>
): T | undefined {
  const me = self.identity?.trim().toLowerCase()
  if (!me) return undefined
  return all.find((o) => o.id !== self.id && o.platform === self.platform && o.identity?.trim().toLowerCase() === me)
}
