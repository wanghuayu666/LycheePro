/**
 * 沙盒组件文档捕获的纯函数（无 DOM 依赖，页面注入脚本与 vitest 共用）。见 frames.ts。
 */
/** 预留的各家沙盒域名（按站点在 sites.ts 的 appFrameHosts 里启用） */
export const APP_FRAME_HOSTS = {
  gemini: ['*.scf.usercontent.goog'],
  claude: ['*.claudeusercontent.com'],
  chatgpt: ['*.oaiusercontent.com', '*.oaiusercontent.net']
} as const

/** 主机名是否命中白名单：'*.a.b' 匹配所有子域，其它精确匹配 */
export function hostMatches(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  return patterns.some((p) => {
    const q = p.toLowerCase()
    if (q.startsWith('*.')) {
      const base = q.slice(2)
      return h.endsWith(`.${base}`) && h.length > base.length + 1
    }
    return h === q
  })
}

/** iframe 地址是否是白名单里的跨域沙盒（只认 https） */
export function isSandboxFrameUrl(url: string, patterns: readonly string[]): boolean {
  if (!url || !patterns.length) return false
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && hostMatches(u.hostname, patterns)
  } catch {
    return false
  }
}

export type FrameBody = string | Uint8Array

/**
 * 从发给 iframe 的消息里取组件文档：{ body: HTML 字符串 / ArrayBuffer / TypedArray, mimeType?: 'text/html' }。
 * 二进制会复制一份（消息可能把 ArrayBuffer 转移走，转发后原缓冲区就空了）。不是文档返回 null。
 */
export function extractFrameDoc(data: unknown): { body: FrameBody; mimeType: string } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const d = data as Record<string, unknown>
  const mimeType = typeof d['mimeType'] === 'string' ? d['mimeType'] : ''
  if (mimeType && !/html/i.test(mimeType)) return null
  const body = d['body']
  if (typeof body === 'string') {
    if (!body.trim()) return null
    if (!mimeType && !looksLikeHtml(body)) return null
    return { body, mimeType: mimeType || 'text/html' }
  }
  let bytes: Uint8Array | null = null
  if (body instanceof ArrayBuffer) bytes = new Uint8Array(body.slice(0))
  else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength))
  if (!bytes || !bytes.length) return null
  if (!mimeType && !isGzip(bytes) && !looksLikeHtml(new TextDecoder().decode(bytes.subarray(0, 512)))) return null
  return { body: bytes, mimeType: mimeType || 'text/html' }
}

export function looksLikeHtml(s: string): boolean {
  return /^\s*(<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]|<meta[\s>]|<script[\s>]|<style[\s>]|<div[\s>])/i.test(s)
}

export function isGzip(b: Uint8Array): boolean {
  return b.length > 2 && b[0] === 0x1f && b[1] === 0x8b
}

/** 文档字节 → 字符串（gzip 时先解压；环境不支持解压返回 null） */
export async function decodeFrameBody(body: FrameBody): Promise<string | null> {
  if (typeof body === 'string') return body
  if (isGzip(body)) {
    const DS = (globalThis as unknown as { DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream
    if (!DS) return null
    try {
      const stream = new Blob([body as BlobPart]).stream().pipeThrough(new DS('gzip'))
      return await new Response(stream).text()
    } catch {
      return null
    }
  }
  return new TextDecoder('utf-8').decode(body)
}

/** jslog / 属性文字里的平台 id：im_ 组件占位、c_ 会话、r_ 回复 */
export function parseFrameIds(s: string): { placeholderId?: string; conversationId?: string; responseId?: string } {
  const out: { placeholderId?: string; conversationId?: string; responseId?: string } = {}
  const im = /\bim_[0-9a-zA-Z]{6,}/.exec(s)
  const c = /\bc_[0-9a-f]{6,}/.exec(s)
  const r = /\br_[0-9a-f]{6,}/.exec(s)
  if (im) out.placeholderId = im[0]
  if (c) out.conversationId = c[0]
  if (r) out.responseId = r[0]
  return out
}

/** 按长度切片 */
export function chunkString(s: string, size: number): string[] {
  if (s.length <= size) return [s]
  const out: string[] = []
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size))
  return out
}

export function hashStr(s: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619)
    h2 = (h2 * 31 + c) | 0
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36)
}
