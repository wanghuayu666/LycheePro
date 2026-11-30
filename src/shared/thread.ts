/**
 * 「是不是同一个对话页」的唯一判断（主进程与页面注入脚本共用）。
 *
 * 归一规则（threadPath）：只看 pathname；去掉 Google 多账号前缀 /u/N、末尾斜杠；ChatGPT 的 /g/xxx/c/id 归为 /c/id。
 * 同一线程（sameThread）= 同源 + 归一后的路径相同。Gemini /u/1/app/x 与 /app/x 视为同一线程。
 */
import type { Platform } from './types'

/** 线程地址归一；无效地址返回 ''。base 用于解析相对地址（页面内传 location.href） */
export function threadPath(url: string | undefined | null, base = 'https://x.invalid'): string {
  if (!url) return ''
  let p: string
  try {
    p = new URL(url, base).pathname
  } catch {
    return ''
  }
  p = p.replace(/^\/u\/\d+(?=\/|$)/, '').replace(/\/+$/, '')
  const c = /(?:^|\/)c\/([A-Za-z0-9_-]{8,})/.exec(p)
  if (c) return `/c/${c[1]}`
  return p || '/'
}

function originOf(url: string, base: string): string {
  try {
    return new URL(url, base).origin
  } catch {
    return ''
  }
}

/** 两个地址是否指向同一个对话页（同源 + 归一路径相同）；任一无效返回 false */
export function sameThread(a: string | undefined | null, b: string | undefined | null, base = 'https://x.invalid'): boolean {
  if (!a || !b) return false
  const pa = threadPath(a, base)
  const pb = threadPath(b, base)
  if (!pa || !pb || pa !== pb) return false
  return originOf(a, base) === originOf(b, base)
}

/** 前后地址是否换了对话页（两边都有效且不是同一线程；任一为空不算变化） */
export function threadChanged(before: string | undefined | null, after: string | undefined | null, base = 'https://x.invalid'): boolean {
  if (!threadPath(before, base) || !threadPath(after, base)) return false
  return !sameThread(before, after, base)
}

/** 归一路径看起来是某个具体线程（最后一段是含数字的 ≥8 位 id），而不是首页 / 新对话页 */
export function isThreadPath(path: string): boolean {
  const last = path.split('/').filter(Boolean).pop() || ''
  return /^[A-Za-z0-9_-]{8,}$/.test(last) && /\d/.test(last)
}

/** 各平台「会话页」地址特征（区分首页 / 新对话页） */
export const THREAD_RE: Record<Platform, RegExp> = {
  chatgpt: /\/c\/[A-Za-z0-9-]{8,}/,
  claude: /\/chat\/[0-9a-f-]{8,}/,
  gemini: /\/app\/[0-9a-f]{6,}/,
  grok: /\/c\/[0-9a-f-]{8,}/,
  deepseek: /\/a\/chat\/s\/[A-Za-z0-9-]{6,}/
}

/** 地址是该平台的某个具体会话页 */
export function isThreadUrl(platform: Platform, url: string | undefined | null): boolean {
  return !!url && THREAD_RE[platform].test(url)
}
