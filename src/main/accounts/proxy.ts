/**
 * 账号代理地址处理（纯逻辑，可单测）。移植并精简自参考工程 proxyUrl.ts。
 * 支持 http:// https:// socks5://（socks5h:// / socks:// 视同 socks5）；空 = 直连。
 */

export type ProxyKind = 'http' | 'https' | 'socks'

/** 显示给渲染进程时代替密码的占位符 */
export const PROXY_PASSWORD_MASK = '***'

function proxyKindOf(protocol: string): ProxyKind | null {
  switch (protocol) {
    case 'http:':
      return 'http'
    case 'https:':
      return 'https'
    case 'socks:':
    case 'socks5:':
    case 'socks5h:':
      return 'socks'
    default:
      return null
  }
}

/** `host:port` → `http://host:port`；无法使用的地址返回 null */
export function normalizeProxyUrl(raw: string | undefined | null): string | null {
  const text = (raw ?? '').trim()
  if (!text) return null
  const hasExplicitScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  const withScheme = hasExplicitScheme ? text : `http://${text}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  const kind = proxyKindOf(url.protocol)
  if (!url.hostname || !kind || (url.password && !url.username)) return null

  const afterScheme = withScheme.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '')
  const hostPort = afterScheme.includes('@') ? afterScheme.slice(afterScheme.lastIndexOf('@') + 1) : afterScheme
  const explicitPortMatch = /:(\d+)$/.exec(hostPort)

  if (!hasExplicitScheme && !explicitPortMatch) return null
  if (kind !== 'https' && !url.port && !explicitPortMatch) return null

  const rawPort = url.port || explicitPortMatch?.[1] || (kind === 'https' ? '443' : '')
  const portNum = Number(rawPort)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null

  const auth = url.username && url.password ? `${url.username}:${url.password}@` : url.username ? `${url.username}@` : ''
  const scheme = kind === 'socks' ? 'socks5:' : url.protocol
  return `${scheme}//${auth}${url.hostname}:${portNum}`
}

/** 保存用户输入：空 → undefined；无效 → 抛错 */
export function requireValidProxyUrl(raw: string | undefined | null): string | undefined {
  if (!(raw ?? '').trim()) return undefined
  const url = normalizeProxyUrl(raw)
  if (!url) throw new Error('代理地址无效：需要 http://、https:// 或 socks5:// 加 主机:端口')
  return url
}

export interface ElectronProxyPlan {
  /** session.setProxy 的配置 */
  config: { mode: 'direct' } | { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string }
  /** 代理认证（Chromium 只支持 http/https 代理认证，经 webContents 'login' 事件提供） */
  credentials?: { username: string; password: string }
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 规范化后的代理 URL → Electron session.setProxy 配置 */
export function toElectronProxy(normalized: string | null | undefined): ElectronProxyPlan {
  if (!normalized) return { config: { mode: 'direct' } }
  const url = new URL(normalized)
  const kind = proxyKindOf(url.protocol)
  if (!kind) throw new Error('代理地址无效')
  if (kind === 'socks' && url.username) throw new Error('暂不支持带用户名密码的 SOCKS5 代理（Chromium 限制），请改用 http 代理或无认证 SOCKS5')
  const scheme = kind === 'socks' ? 'socks5' : kind
  const plan: ElectronProxyPlan = {
    config: { mode: 'fixed_servers', proxyRules: `${scheme}://${url.hostname}:${url.port || (kind === 'https' ? '443' : '')}`, proxyBypassRules: '<local>' }
  }
  if (url.username) plan.credentials = { username: safeDecode(url.username), password: safeDecode(url.password) }
  return plan
}

/** 回传渲染进程前把密码替换成 *** */
export function maskProxyUrl(url: string | undefined): string | undefined {
  if (!url) return url
  try {
    const u = new URL(url)
    if (!u.password) return url
    u.password = PROXY_PASSWORD_MASK
    return `${u.protocol}//${u.username}:${PROXY_PASSWORD_MASK}@${u.host}`
  } catch {
    return undefined
  }
}

/**
 * 渲染进程回传的地址若密码仍是 ***（用户没改密码），且主机 / 用户名与旧地址相同，就沿用旧密码。
 */
export function restoreMaskedPassword(next: string | null | undefined, prev: string | undefined): string | null | undefined {
  if (!next || !prev) return next
  try {
    const n = new URL(next)
    if (safeDecode(n.password) !== PROXY_PASSWORD_MASK) return next
    const p = new URL(prev)
    if (n.protocol !== p.protocol || n.host !== p.host || n.username !== p.username) return next
    return prev
  } catch {
    return next
  }
}
