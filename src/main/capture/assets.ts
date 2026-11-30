/**
 * 资源缓存：userData/lizhi/assets/<sha256>.<ext>，通过 lizhi-asset://<sha>.<ext> 提供给渲染进程（支持 Range，视频可拖动）。
 *
 * 注意：registerAssetScheme() 必须在 app ready 之前调用（protocol.registerSchemesAsPrivileged 只能调用一次，
 * 如果 index.ts 还要注册别的 scheme，请把 LIZHI_ASSET_SCHEME 与其它 scheme 放进同一次调用）。
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, statSync, writeFileSync, renameSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { protocol, type CustomScheme, type Session } from 'electron'
import type { IAssetStore } from '../contracts'
import { dataDir } from '../store/jsonStore'

export const ASSET_SCHEME = 'lizhi-asset'
export const LIZHI_ASSET_SCHEME: CustomScheme = {
  scheme: ASSET_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true }
}

/** 在 app ready 之前调用；extra 为其它需要一起注册的 scheme */
export function registerAssetScheme(extra: CustomScheme[] = []): void {
  protocol.registerSchemesAsPrivileged([LIZHI_ASSET_SCHEME, ...extra])
}

const MAX_BYTES = 512 * 1024 * 1024
const FETCH_TIMEOUT_MS = 60_000

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp', 'image/x-icon': 'ico',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'weba',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'application/json': 'json', 'text/plain': 'txt', 'text/markdown': 'md', 'text/csv': 'csv', 'text/html': 'html', 'text/css': 'css', 'text/javascript': 'js', 'application/javascript': 'js',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/x-python': 'py', 'text/x-python': 'py', 'application/xml': 'xml', 'text/xml': 'xml', 'application/gzip': 'gz', 'application/x-tar': 'tar'
}
const MIME_BY_EXT: Record<string, string> = Object.fromEntries(Object.entries(EXT_BY_MIME).map(([m, e]) => [e, m]))
Object.assign(MIME_BY_EXT, { jpg: 'image/jpeg', jpeg: 'image/jpeg', htm: 'text/html', ts: 'text/plain', tsx: 'text/plain', py: 'text/x-python', bin: 'application/octet-stream', m4v: 'video/mp4' })

export function mimeFromExt(name: string): string {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] || '').toLowerCase()
  return MIME_BY_EXT[ext] || 'application/octet-stream'
}

/** 魔数识别（服务端常返回 application/octet-stream） */
export function sniffMime(buf: Buffer): string | null {
  const h = buf.subarray(0, 16)
  const hex = h.toString('hex')
  if (hex.startsWith('89504e47')) return 'image/png'
  if (hex.startsWith('ffd8ff')) return 'image/jpeg'
  if (hex.startsWith('47494638')) return 'image/gif'
  if (hex.startsWith('52494646') && h.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  if (h.subarray(4, 8).toString() === 'ftyp') {
    const brand = h.subarray(8, 12).toString()
    if (/avif|avis/.test(brand)) return 'image/avif'
    if (/M4A/.test(brand)) return 'audio/mp4'
    return 'video/mp4'
  }
  if (hex.startsWith('1a45dfa3')) return 'video/webm'
  if (hex.startsWith('25504446')) return 'application/pdf'
  if (hex.startsWith('504b0304')) return 'application/zip'
  if (hex.startsWith('494433') || hex.startsWith('fffb') || hex.startsWith('fff3')) return 'audio/mpeg'
  if (hex.startsWith('4f676753')) return 'audio/ogg'
  const head = buf.subarray(0, 256).toString('utf8').trimStart()
  if (/^<svg|^<\?xml[^>]*>\s*<svg/i.test(head)) return 'image/svg+xml'
  return null
}

function cleanMime(m: string | null | undefined): string {
  return String(m || '').split(';')[0]!.trim().toLowerCase()
}

export function decodeDataUrl(dataUrl: string): { buf: Buffer; mime: string } | null {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(dataUrl)
  if (!m) return null
  const mime = cleanMime(m[1]) || 'application/octet-stream'
  const buf = m[3] ? Buffer.from(m[4]!, 'base64') : Buffer.from(decodeURIComponent(m[4]!), 'utf8')
  return { buf, mime }
}

function nameFromDisposition(cd: string | null): string | undefined {
  if (!cd) return undefined
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(cd)?.[1]
  if (star) {
    try {
      return decodeURIComponent(star.trim().replace(/^"|"$/g, ''))
    } catch {
      /* ignore */
    }
  }
  return /filename\s*=\s*"?([^";]+)"?/i.exec(cd)?.[1]?.trim()
}

export interface StoredAsset {
  url: string
  mime: string
  bytes: number
  name?: string
}

export class AssetStore implements IAssetStore {
  readonly dir: string

  constructor(dir?: string) {
    this.dir = dir ?? dataDir('assets')
  }

  async putBuffer(buf: Buffer, mime: string, name?: string): Promise<StoredAsset> {
    if (buf.length > MAX_BYTES) throw new Error('文件过大')
    let m = cleanMime(mime)
    if (!m || m === 'application/octet-stream' || m === 'binary/octet-stream') m = sniffMime(buf) || (name ? mimeFromExt(name) : '') || 'application/octet-stream'
    const sha = createHash('sha256').update(buf).digest('hex')
    const ext = EXT_BY_MIME[m] || (name && /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1]?.toLowerCase()) || 'bin'
    const file = join(this.dir, `${sha}.${ext}`)
    if (!existsSync(file)) {
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, buf)
      renameSync(tmp, file)
    }
    return { url: `${ASSET_SCHEME}://${sha}.${ext}`, mime: m, bytes: buf.length, ...(name ? { name } : {}) }
  }

  async putDataUrl(dataUrl: string, name?: string): Promise<StoredAsset> {
    const d = decodeDataUrl(dataUrl)
    if (!d) throw new Error('无效的 data URL')
    return this.putBuffer(d.buf, d.mime, name)
  }

  async putFile(path: string, name?: string, mime?: string): Promise<StoredAsset> {
    const buf = readFileSync(path)
    const nm = name ?? path.split(/[\\/]/).pop()
    return this.putBuffer(buf, mime || mimeFromExt(nm || ''), nm)
  }

  async fetch(url: string, opts: { session?: Session | null; mime?: string; name?: string; headers?: Record<string, string> } = {}): Promise<StoredAsset> {
    if (url.startsWith('data:')) return this.putDataUrl(url, opts.name)
    if (url.startsWith(`${ASSET_SCHEME}://`)) {
      const p = this.pathOf(url)
      if (!p) throw new Error('资源不存在')
      return { url, mime: mimeFromExt(p), bytes: statSync(p).size, ...(opts.name ? { name: opts.name } : {}) }
    }
    if (!/^https?:\/\//i.test(url)) throw new Error('不支持的资源地址')
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
    try {
      const init: RequestInit = { signal: ctrl.signal, redirect: 'follow', ...(opts.headers ? { headers: opts.headers } : {}) }
      const res = opts.session ? await opts.session.fetch(url, init) : await fetch(url, init)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const len = Number(res.headers.get('content-length') || 0)
      if (len > MAX_BYTES) throw new Error('文件过大')
      const chunks: Buffer[] = []
      let total = 0
      if (res.body) {
        const reader = res.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
          if (total > MAX_BYTES) {
            void reader.cancel()
            throw new Error('文件过大')
          }
          chunks.push(Buffer.from(value))
        }
      }
      const buf = Buffer.concat(chunks)
      const ct = cleanMime(res.headers.get('content-type'))
      // HTML 登录页冒充资源
      if (ct === 'text/html' && opts.mime && !opts.mime.includes('html')) throw new Error('资源需要登录（返回了网页）')
      let name = opts.name || nameFromDisposition(res.headers.get('content-disposition'))
      if (!name) {
        try {
          const last = decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || '')
          if (/\.[A-Za-z0-9]{1,8}$/.test(last)) name = last
        } catch {
          /* ignore */
        }
      }
      return this.putBuffer(buf, ct && ct !== 'application/octet-stream' ? ct : opts.mime || ct, name)
    } finally {
      clearTimeout(timer)
    }
  }

  pathOf(url: string): string | null {
    const m = /^lizhi-asset:\/\/([a-f0-9]{64}\.[a-z0-9]{1,8})\/?$/i.exec(url.trim())
    if (!m) return null
    const p = join(this.dir, m[1]!.toLowerCase())
    return existsSync(p) ? p : null
  }

  registerProtocol(): void {
    protocol.handle(ASSET_SCHEME, (req) => this.serve(req))
  }

  /** 协议响应（导出以便单测） */
  async serve(req: Request): Promise<Response> {
    const p = this.pathOf(req.url.replace(/[?#].*$/, ''))
    if (!p) return new Response('Not Found', { status: 404 })
    const size = statSync(p).size
    const mime = mimeFromExt(p)
    const base: Record<string, string> = {
      'content-type': mime,
      'accept-ranges': 'bytes',
      'cache-control': 'public, max-age=31536000, immutable',
      'access-control-allow-origin': '*',
      // 资源以 sha 命名、内容不可变；HTML / SVG 不允许脚本（防止被当作页面打开时执行）
      ...(mime === 'text/html' || mime === 'image/svg+xml' ? { 'content-security-policy': "script-src 'none'" } : {})
    }
    const range = req.headers.get('range')
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      if (m) {
        let start = m[1] ? Number(m[1]) : NaN
        let end = m[2] ? Number(m[2]) : NaN
        if (Number.isNaN(start)) {
          start = Math.max(0, size - (Number.isNaN(end) ? 0 : end))
          end = size - 1
        } else if (Number.isNaN(end) || end >= size) end = size - 1
        if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } })
        const stream = Readable.toWeb(createReadStream(p, { start, end })) as unknown as ReadableStream
        return new Response(stream, { status: 206, headers: { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } })
      }
    }
    const stream = Readable.toWeb(createReadStream(p)) as unknown as ReadableStream
    return new Response(stream, { status: 200, headers: { ...base, 'content-length': String(size) } })
  }
}
