/// <reference lib="dom" />
/**
 * 页面上下文内、使用页面自身登录态的只读接口（不发消息、不改数据）：
 *   ChatGPT：会话全量 / textdocs / 文件下载（file-service:// / sediment:// 指针）
 *   Claude：会话全量（重建 artifact 基线）
 * 鉴权头只留在页面闭包里，不上报。
 */
import type { Platform } from '@shared/types'
import { blobToDataUrl, nativeFetch, sleep } from './bridge'

const AUTH = { h: null as Record<string, string> | null, at: 0, tok: null as string | null, tokAt: 0 }
const AUTH_KEYS = ['authorization', 'oai-device-id', 'oai-language', 'oai-client-version', 'oai-client-build-number', 'chatgpt-account-id']

/** net hook 看到页面自己的 /backend-api 请求时记下鉴权头 */
export function rememberChatGptHeaders(url: string, headers: HeadersInit | undefined): void {
  if (!headers || !/\/backend-api\//.test(url)) return
  try {
    const hs = new Headers(headers)
    const h: Record<string, string> = {}
    for (const k of AUTH_KEYS) {
      const v = hs.get(k)
      if (v) h[k] = v
    }
    if (h['authorization']) {
      AUTH.h = h
      AUTH.at = Date.now()
    }
  } catch {
    /* ignore */
  }
}

export async function chatgptSession(): Promise<{ email?: string; token?: string } | null> {
  try {
    const r = await nativeFetch('/api/auth/session', { credentials: 'include', cache: 'no-store' })
    if (!r.ok) return null
    const j = (await r.json()) as { accessToken?: string; user?: { email?: string } }
    if (j?.accessToken) {
      AUTH.tok = j.accessToken
      AUTH.tokAt = Date.now()
    }
    return { ...(j?.user?.email ? { email: j.user.email } : {}), ...(j?.accessToken ? { token: j.accessToken } : {}) }
  } catch {
    return null
  }
}

async function chatgptHeaders(): Promise<Record<string, string>> {
  if (AUTH.h && Date.now() - AUTH.at < 30 * 60 * 1000) return { ...AUTH.h }
  if (!AUTH.tok || Date.now() - AUTH.tokAt > 5 * 60 * 1000) await chatgptSession()
  const h: Record<string, string> = { ...(AUTH.h || {}) }
  if (AUTH.tok) h['authorization'] = `Bearer ${AUTH.tok}`
  return h
}

const CID_RE = /^[A-Za-z0-9-]{8,64}$/
interface DownloadMeta {
  download_url?: string
  file_name?: string
  status?: string
}

export async function chatgptConversation(cid: string): Promise<unknown | null> {
  if (!CID_RE.test(cid)) return null
  try {
    const r = await nativeFetch(`/backend-api/conversation/${cid}`, { credentials: 'include', cache: 'no-store', headers: await chatgptHeaders() })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

export async function chatgptTextdocs(cid: string): Promise<unknown | null> {
  if (!CID_RE.test(cid)) return null
  try {
    const r = await nativeFetch(`/backend-api/conversation/${cid}/textdocs`, { credentials: 'include', cache: 'no-store', headers: await chatgptHeaders() })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

/** 文件指针 → 内容（dataUrl）。生图刚完成时下载地址可能还在处理，轮询最多 60s */
export async function chatgptFile(fileId: string, cid?: string): Promise<{ dataUrl: string; name?: string; mime?: string } | { error: string }> {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(fileId)) return { error: 'bad_file_id' }
  const qs = cid && CID_RE.test(cid) ? `?conversation_id=${cid}&inline=false` : ''
  const deadline = Date.now() + 60_000
  let lastErr = 'download_meta_failed'
  while (Date.now() < deadline) {
    const hdr = await chatgptHeaders()
    let meta: DownloadMeta | null = null
    for (const path of [`/backend-api/files/download/${fileId}${qs}`, `/backend-api/files/${fileId}/download${qs}`]) {
      try {
        const r = await nativeFetch(path, { credentials: 'include', cache: 'no-store', headers: hdr })
        if (!r.ok) {
          lastErr = `http_${r.status}`
          continue
        }
        const j = (await r.json()) as DownloadMeta | null
        if (j && typeof j.download_url === 'string') {
          meta = j
          break
        }
        lastErr = j?.status || 'no_download_url'
      } catch (e) {
        lastErr = String((e as Error)?.message || e)
      }
    }
    if (meta?.download_url) {
      let u: URL
      try {
        u = new URL(meta.download_url, location.href)
      } catch {
        return { error: 'bad_download_url' }
      }
      const same = u.origin === location.origin
      try {
        const r = await nativeFetch(u.href, { credentials: same ? 'include' : 'omit', cache: 'no-store', ...(same ? { headers: hdr } : {}) })
        if (!r.ok) return { error: `content_http_${r.status}` }
        const blob = await r.blob()
        return { dataUrl: await blobToDataUrl(blob), ...(meta.file_name ? { name: meta.file_name } : {}), mime: blob.type }
      } catch (e) {
        return { error: String((e as Error)?.message || e) }
      }
    }
    await sleep(2500)
  }
  return { error: lastErr }
}

export async function claudeConversation(): Promise<unknown | null> {
  const m = /\/chat\/([0-9a-f-]{36})/.exec(location.pathname)
  if (!m) return null
  try {
    const org = await claudeOrg()
    if (!org) return null
    const r = await nativeFetch(`/api/organizations/${org}/chat_conversations/${m[1]}?tree=True&rendering_mode=messages&render_all_tools=true`, { credentials: 'include', cache: 'no-store' })
    if (!r.ok) return null
    return await r.json()
  } catch {
    return null
  }
}

let claudeOrgId: string | null = null
export function rememberClaudeOrg(url: string): void {
  const m = /\/api\/organizations\/([0-9a-f-]{36})\//.exec(url)
  if (m) claudeOrgId = m[1]!
}
async function claudeOrg(): Promise<string | null> {
  if (claudeOrgId) return claudeOrgId
  try {
    const r = await nativeFetch('/api/organizations', { credentials: 'include' })
    const j = (await r.json()) as { uuid?: string }[]
    claudeOrgId = Array.isArray(j) && j[0]?.uuid ? j[0].uuid : null
  } catch {
    /* ignore */
  }
  return claudeOrgId
}

/** 从接口响应文本里找账号标识（邮箱 / 手机号 / 用户名） */
export async function identityFromApis(platform: Platform, apis: string[]): Promise<string | null> {
  if (platform === 'chatgpt') {
    const s = await chatgptSession()
    if (s?.email) return s.email
  }
  for (const api of apis) {
    try {
      const headers: Record<string, string> = {}
      if (platform === 'deepseek') {
        const raw = localStorage.getItem('userToken')
        if (raw) {
          try {
            const v = JSON.parse(raw) as { value?: string }
            if (v?.value) headers['authorization'] = `Bearer ${v.value}`
          } catch {
            headers['authorization'] = `Bearer ${raw}`
          }
        }
      }
      const r = await nativeFetch(api, { credentials: 'include', cache: 'no-store', headers })
      if (!r.ok) continue
      const text = await r.text()
      const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(text)?.[0]
      if (email) return email
      const phone = /"mobile(?:_number)?"\s*:\s*"([^"]{5,20})"/.exec(text)?.[1]
      if (phone) return phone
      const name = /"(?:username|handle|display_name|full_name)"\s*:\s*"([^"]{2,60})"/.exec(text)?.[1]
      if (name) return name
    } catch {
      /* ignore */
    }
  }
  return null
}
