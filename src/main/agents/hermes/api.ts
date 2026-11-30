/**
 * Hermes Agent API Server 协议助手：地址规范化、读取本机 ~/.hermes/.env、SSE 解析、HTTP 请求。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function normalizeBase(url: string | undefined): string {
  let u = (url ?? '').trim().replace(/\/+$/, '')
  for (const suf of ['/v1/chat/completions', '/v1']) {
    if (u.endsWith(suf)) u = u.slice(0, -suf.length)
  }
  if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`
  return u.replace(/\/+$/, '')
}

export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]'
  } catch {
    return false
  }
}

/** 解析 .env 文本 */
export function parseDotEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const i = line.indexOf('=')
    if (i <= 0) continue
    const k = line.slice(0, i).trim()
    let v = line.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    else v = v.replace(/\s+#.*$/, '')
    env[k] = v
  }
  return env
}

/** 读取本机 ~/.hermes/.env：API_SERVER_PORT / API_SERVER_KEY（/ API_SERVER_HOST）。不存在返回 null */
export function readLocalHermes(home = homedir()): { baseUrl: string; apiKey: string } | null {
  let text: string
  try {
    text = readFileSync(join(home, '.hermes', '.env'), 'utf8')
  } catch {
    return null
  }
  const env = parseDotEnv(text)
  const port = (env.API_SERVER_PORT || '8642').trim()
  let host = (env.API_SERVER_HOST || '127.0.0.1').trim()
  if (host === '0.0.0.0' || host === '::' || !host) host = '127.0.0.1'
  return { baseUrl: `http://${host}:${port}`, apiKey: (env.API_SERVER_KEY || '').trim() }
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */

export interface SseFrame {
  event?: string
  data: string
  id?: string
}

/** 增量 SSE 解析器：push 文本块，返回完整的帧 */
export class SseParser {
  private buf = ''
  private event: string | undefined
  private id: string | undefined
  private data: string[] = []

  push(chunk: string): SseFrame[] {
    this.buf += chunk
    const out: SseFrame[] = []
    let i: number
    while ((i = this.buf.search(/\r\n|\r|\n/)) !== -1) {
      const line = this.buf.slice(0, i)
      const nl = this.buf[i] === '\r' && this.buf[i + 1] === '\n' ? 2 : 1
      // 末尾单个 \r 可能后面还跟 \n，等下一块
      if (this.buf[i] === '\r' && i + 1 === this.buf.length) break
      this.buf = this.buf.slice(i + nl)
      this.line(line, out)
    }
    return out
  }

  end(): SseFrame[] {
    const out: SseFrame[] = []
    if (this.buf) {
      this.line(this.buf, out)
      this.buf = ''
    }
    this.line('', out)
    return out
  }

  private line(line: string, out: SseFrame[]): void {
    if (line === '') {
      if (this.data.length || this.event) {
        out.push({ data: this.data.join('\n'), ...(this.event ? { event: this.event } : {}), ...(this.id ? { id: this.id } : {}) })
      }
      this.data = []
      this.event = undefined
      return
    }
    if (line.startsWith(':')) return
    const c = line.indexOf(':')
    const field = c === -1 ? line : line.slice(0, c)
    let value = c === -1 ? '' : line.slice(c + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.event = value
    else if (field === 'id') this.id = value
  }
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

export class HermesHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message)
    this.name = 'HermesHttpError'
  }
}

export function authHeaders(apiKey: string | undefined, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json', ...extra }
  if (apiKey?.trim()) h.Authorization = `Bearer ${apiKey.trim()}`
  return h
}

export async function readErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (!text) return `Hermes HTTP ${res.status}`
  try {
    const p = JSON.parse(text)
    const e = p?.error && typeof p.error === 'object' ? p.error : p
    return String(e?.message || (typeof p?.error === 'string' ? p.error : '') || p?.detail || `Hermes HTTP ${res.status}`).slice(0, 300)
  } catch {
    return `Hermes HTTP ${res.status}：${text.slice(0, 200)}`
  }
}

export interface HermesConn {
  baseUrl: string
  apiKey?: string
}

/** JSON 请求（带超时） */
export async function hermesJson<T = any>(
  conn: HermesConn,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs = 15_000,
  signal?: AbortSignal
): Promise<T> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  const onAbort = () => ctl.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const res = await fetch(conn.baseUrl + path, {
      method,
      headers: authHeaders(conn.apiKey, body !== undefined ? { 'Content-Type': 'application/json' } : undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctl.signal
    })
    if (!res.ok) throw new HermesHttpError(await readErrorMessage(res), res.status)
    const text = await res.text()
    return (text.trim() ? JSON.parse(text) : {}) as T
  } catch (e) {
    if (e instanceof HermesHttpError) throw e
    if ((e as Error).name === 'AbortError') throw new HermesHttpError(signal?.aborted ? 'Hermes 请求已取消' : 'Hermes 请求超时', 0, 'aborted')
    const cause = (e as any)?.cause
    throw new HermesHttpError(`无法连接 Hermes：${cause?.code || cause?.message || (e as Error).message}`, 0, 'network')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** 逐帧读取 SSE 响应体；handler 返回 true 时提前结束 */
export async function readSse(body: ReadableStream<Uint8Array>, handler: (f: SseFrame) => boolean | void): Promise<void> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  const parser = new SseParser()
  try {
    while (true) {
      const { value, done } = await reader.read()
      const frames = done ? [...parser.push(dec.decode()), ...parser.end()] : parser.push(dec.decode(value, { stream: true }))
      for (const f of frames) {
        if (handler(f)) {
          void reader.cancel().catch(() => undefined)
          return
        }
      }
      if (done) return
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      /* ignore */
    }
  }
}
