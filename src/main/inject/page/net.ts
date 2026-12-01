/// <reference lib="dom" />
/**
 * 网络旁路：hook fetch / XHR / EventSource / WebSocket，识别生成请求，把响应流逐块交给回合控制器。
 * 只读取响应的副本（clone / progress），不修改请求与响应。
 */
import type { Platform } from '@shared/types'
import { classifyRequest } from '../../../engine/core/decode'
import { isGrokResume } from '../parsers/grok'
import { GeminiChannelFramer, geminiChannelPayloads, geminiChannelUpdate, isGeminiChannel } from '../parsers/gemini'
import { up } from './bridge'
import { classifyRiskBody, classifyRiskText, endpointKey, type RiskHit } from './risk'
import { rememberChatGptHeaders, rememberClaudeOrg } from './platformApi'
import { stealth } from './stealth'
import type { TurnController } from './turn'

/** document-start 时保存（页面之后改 Reflect 不影响我们） */
const apply = Reflect.apply

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return (input as Request).url || String(input)
}

function absolute(u: string): string {
  try {
    return new URL(u, location.href).href
  } catch {
    return u
  }
}

/**
 * 生成请求的状态码信号。403 / 429 且响应里带风控字样（人机验证、环境异常、访问频繁…）→ 风控（主进程冷却该账号）；
 * 其余 429 照旧按额度处理。bodyText 只取响应副本的前 4KB。
 */
function statusSignals(status: number, headers: Headers | null, bodyText?: string, url?: string): void {
  if (status === 401) up({ type: 'needs_login' })
  else if (status === 403 && headers?.get('cf-mitigated')) up({ type: 'risk', kind: 'captcha', reason: `人机验证（HTTP 403）`, ...(url ? { endpoint: endpointKey(url) } : {}), source: 'net' })
  else if ((status === 403 || status === 429) && bodyText && classifyRiskText(bodyText)) {
    reportRisk(classifyRiskText(bodyText)!, status, url)
  } else if (status === 429) {
    const ra = Number(headers?.get('retry-after') || 0)
    up({ type: 'quota', ...(ra > 0 ? { until: Date.now() + ra * 1000 } : {}), text: '请求过于频繁（429）' })
  }
}

/* ---------------------------------------------------------------- 结构化风控（FIXPLAN #37 P0-1，所有平台通用） */

/** 同一接口的同一类风控信号 60 秒内只上报一次（不同接口各报各的：主进程靠它做「独立信号」二次确认，FIXPLAN #38） */
const riskSentAt = new Map<string, number>()

function reportRisk(h: RiskHit, status: number, url?: string): void {
  const endpoint = url ? endpointKey(url) : ''
  const key = `${h.kind}:${h.until ?? ''}:${endpoint}`
  const now = Date.now()
  if (now - (riskSentAt.get(key) ?? 0) < 60_000) return
  riskSentAt.set(key, now)
  up({
    type: 'risk',
    kind: h.kind,
    reason: status >= 400 ? `${h.reason}（HTTP ${status}）` : h.reason,
    ...(h.until ? { until: h.until } : {}),
    ...(h.evidence ? { evidence: h.evidence } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(h.definitive ? { definitive: true } : {}),
    source: 'net'
  })
}

/** 只看本站（同一注册域，粗略取主机名最后两段）的接口，不看第三方统计 / CDN */
function sameSite(u: string): boolean {
  try {
    const a = new URL(u).hostname.split('.').slice(-2).join('.')
    const b = location.hostname.split('.').slice(-2).join('.')
    return !!a && a === b
  } catch {
    return false
  }
}

const SCAN_MAX = 256 * 1024

function scannable(url: string, ctype: string | null, clen: string | null): boolean {
  if (!/json/i.test(ctype || '')) return false
  const n = Number(clen || 0)
  if (n > SCAN_MAX) return false
  return sameSite(url)
}

/** 被动读取本站 JSON 响应的副本找风控字段（任意状态码，含 200）；不改原响应，失败静默 */
function passiveScan(platform: Platform, url: string, resp: Response): void {
  try {
    if (!resp || !scannable(url, resp.headers.get('content-type'), resp.headers.get('content-length'))) return
    const status = resp.status
    void resp
      .clone()
      .text()
      .then((t) => {
        if (t.length > SCAN_MAX) return
        const h = classifyRiskBody(t, { platform, status, url })
        if (h) reportRisk(h, status, url)
      })
      .catch(() => undefined)
  } catch {
    /* ignore */
  }
}

/** 生成流的开头（前 16KB）：错误往往以一行 JSON 出现在流里（如禁言码 + mute_until） */
class StreamHeadScan {
  private buf = ''
  private done = false
  constructor(
    private readonly platform: Platform,
    private readonly status: number,
    private readonly url: string
  ) {}
  push(chunk: string): void {
    if (this.done) return
    this.buf += chunk
    if (this.buf.length >= 16384) this.end()
  }
  end(): void {
    if (this.done) return
    this.done = true
    try {
      const h = classifyRiskBody(this.buf.slice(0, 16384), { platform: this.platform, status: this.status, url: this.url })
      if (h) reportRisk(h, this.status, this.url)
    } catch {
      /* ignore */
    }
    this.buf = ''
  }
}

async function errorBody(resp: Response): Promise<string | undefined> {
  if (resp.status !== 403 && resp.status !== 429) return undefined
  try {
    return (await resp.clone().text()).slice(0, 4096)
  } catch {
    return undefined
  }
}

/** 生成请求识别：通用分类 + Grok 续传 / 加载请求（推测，见 parsers/grok.ts isGrokResume） */
function requestKind(platform: Platform, method: string, url: string): 'new' | 'resume' | null {
  const k = classifyRequest(platform, method, url)
  if (k) return k
  if (platform === 'grok' && isGrokResume(method.toUpperCase(), url)) return 'resume'
  return null
}

let installed = false

export function installNetHooks(platform: Platform, turns: TurnController): void {
  // 只在闭包里记「已安装」，不在 window 上留标记
  if (installed) return
  installed = true
  const st = stealth()

  /* ---------------------------------------------------------------- fetch */
  const hooked = async (origFetch: (...a: unknown[]) => unknown, self: unknown, args: unknown[]): Promise<Response> => {
    const input = args[0] as RequestInfo | URL
    const init = args[1] as RequestInit | undefined
    let url = ''
    let method = 'GET'
    try {
      url = absolute(urlOf(input))
      method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()
      if (platform === 'chatgpt') rememberChatGptHeaders(url, init?.headers || (input instanceof Request ? input.headers : undefined))
      if (platform === 'claude') rememberClaudeOrg(url)
    } catch {
      /* ignore */
    }
    const kind = url ? requestKind(platform, method, url) : null
    if (!kind) {
      const p = apply(origFetch, self, args) as Promise<Response>
      // 原样返回同一个 Promise；旁路读取副本找风控字段
      if (url) void p.then((r) => passiveScan(platform, url, r)).catch(() => undefined)
      return p
    }
    let body: string | undefined
    try {
      if (typeof init?.body === 'string') body = init.body
      else if (input instanceof Request && !init?.body) body = await input.clone().text()
    } catch {
      /* ignore */
    }
    const handle = turns.onRequest(kind, url, body)
    let resp: Response
    try {
      resp = await (apply(origFetch, self, args) as Promise<Response>)
    } catch (e) {
      handle.end(0)
      throw e
    }
    statusSignals(resp.status, resp.headers, await errorBody(resp), url)
    const head = new StreamHeadScan(platform, resp.status, url)
    try {
      const clone = resp.clone()
      const reader = clone.body?.getReader()
      if (!reader) {
        const all = await clone.text()
        head.push(all)
        head.end()
        handle.feed(all)
        handle.end(resp.status)
        return resp
      }
      const dec = new TextDecoder('utf-8')
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) {
              const piece = dec.decode(value, { stream: true })
              head.push(piece)
              handle.feed(piece)
            }
          }
          const tail = dec.decode()
          if (tail) {
            head.push(tail)
            handle.feed(tail)
          }
        } catch {
          /* 页面中止（停止生成） */
        }
        head.end()
        handle.end(resp.status)
      })()
    } catch {
      handle.end(resp.status)
    }
    return resp
  }
  // Proxy 包原生 fetch：toString / name / length / 描述符与原生一致（stealth.ts）
  st.hookMethod(window, 'fetch', (orig, self, args) => hooked(orig, self, args))

  /* ---------------------------------------------------------------- XHR（Gemini 走 XHR 流式） */
  const META = new WeakMap<XMLHttpRequest, { method: string; url: string }>()
  st.hookMethod(XMLHttpRequest.prototype, 'open', (orig, self, args) => {
    try {
      if (self instanceof XMLHttpRequest) META.set(self, { method: String(args[0] || 'GET').toUpperCase(), url: absolute(String(args[1] || '')) })
    } catch {
      /* ignore */
    }
    return apply(orig, self, args)
  })
  // Gemini 2026-11 新通道：回传长连接跨多轮，按回复 id 切成一轮一轮交给回合控制器
  let gemHandle: ReturnType<TurnController['onRequest']> | null = null
  let gemRid = ''
  let gemTimer: ReturnType<typeof setTimeout> | null = null
  const doneRids = new Set<string>()
  const XS = XMLHttpRequest.prototype.send
  st.hookMethod(XMLHttpRequest.prototype, 'send', (orig, self, args) => {
    if (!(self instanceof XMLHttpRequest)) return apply(orig, self, args)
    sendHook.call(self, args[0] as Document | XMLHttpRequestBodyInit | null | undefined)
    return undefined
  })
  function sendHook(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null): void {
    const meta = META.get(this)
    if (platform === 'gemini' && meta && isGeminiChannel(meta.method, meta.url)) {
      const framer = new GeminiChannelFramer()
      let seen = 0
      const pump = (): void => {
        try {
          if (this.responseType && this.responseType !== 'text') return
          const txt = this.responseText || ''
          if (txt.length <= seen) return
          const chunk = txt.slice(seen)
          seen = txt.length
          for (const fr of framer.push(chunk)) {
            for (const b64 of geminiChannelPayloads(fr)) {
              const u = geminiChannelUpdate(b64)
              if (!u || doneRids.has(u.responseId)) continue
              if (u.responseId !== gemRid || !gemHandle) {
                if (gemTimer) {
                  clearTimeout(gemTimer)
                  gemTimer = null
                  if (gemHandle) doneRids.add(gemRid)
                }
                if (gemHandle) gemHandle.end(200)
                gemRid = u.responseId
                gemHandle = turns.onRequest('new', meta.url, undefined)
              }
              gemHandle.feed(u.line)
              if (u.done && !gemTimer) {
                // 完成标记之后还可能有补充帧（生成图的地址常在后面），再收 2 秒才结束本轮
                const h = gemHandle
                const rid = u.responseId
                gemTimer = setTimeout(() => {
                  gemTimer = null
                  h.end(200)
                  if (gemHandle === h) gemHandle = null
                  doneRids.add(rid)
                  if (doneRids.size > 500) doneRids.delete(doneRids.values().next().value as string)
                }, 2000)
              }
            }
          }
        } catch {
          /* ignore */
        }
      }
      this.addEventListener('progress', pump)
      this.addEventListener('readystatechange', () => {
        if (this.readyState >= 3) pump()
      })
      return apply(XS, this, [body]) as void
    }
    const kind = meta ? requestKind(platform, meta.method, meta.url) : null
    if (meta && kind) {
      const handle = turns.onRequest(kind, meta.url, typeof body === 'string' ? body : undefined)
      let seen = 0
      const pump = (): void => {
        try {
          if (this.responseType && this.responseType !== 'text') return
          const txt = this.responseText || ''
          if (txt.length > seen) {
            handle.feed(txt.slice(seen))
            seen = txt.length
          }
        } catch {
          /* ignore */
        }
      }
      this.addEventListener('progress', pump)
      this.addEventListener('readystatechange', () => {
        if (this.readyState === 3) pump()
      })
      this.addEventListener('loadend', () => {
        pump()
        let txt: string | undefined
        try {
          if ((this.status === 403 || this.status === 429) && (!this.responseType || this.responseType === 'text')) txt = (this.responseText || '').slice(0, 4096)
        } catch {
          /* ignore */
        }
        statusSignals(this.status, null, txt, meta.url)
        try {
          if (!this.responseType || this.responseType === 'text') {
            const h = classifyRiskBody((this.responseText || '').slice(0, 16384), { platform, status: this.status, url: meta.url })
            if (h) reportRisk(h, this.status, meta.url)
          }
        } catch {
          /* ignore */
        }
        handle.end(this.status)
      })
    }
    else if (meta) {
      // 其它本站 JSON 接口（账号状态、用户信息…）：结束后被动看一眼风控字段
      const u = meta.url
      this.addEventListener('loadend', () => {
        try {
          if (this.responseType && this.responseType !== 'text' && this.responseType !== 'json') return
          if (!scannable(u, this.getResponseHeader('content-type'), this.getResponseHeader('content-length'))) return
          const raw: unknown = this.responseType === 'json' ? this.response : this.responseText
          const t = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)
          if (t.length > SCAN_MAX) return
          const h = classifyRiskBody(t, { platform, status: this.status, url: u })
          if (h) reportRisk(h, this.status, u)
        } catch {
          /* ignore */
        }
      })
    }
    return apply(XS, this, [body]) as void
  }

  /* ---------------------------------------------------------------- EventSource（个别平台的 GET 流） */
  if (typeof window.EventSource === 'function') {
    st.hookCtor(window, 'EventSource', (inst, args) => {
      const es = inst as EventSource
      const u = absolute(String(args[0]))
      const kind = classifyRequest(platform, 'POST', u)
      if (!kind) return
      const handle = turns.onRequest(kind, u, undefined)
      es.addEventListener('message', (e) => handle.feed(`data: ${(e as MessageEvent).data}\n\n`))
      es.addEventListener('error', () => {
        if (es.readyState === 2) handle.end(200)
      })
    })
  }

  /* ---------------------------------------------------------------- WebSocket（Grok 2026-11 起生成走 wss://grok.com/ws/mgw/） */
  if (platform === 'grok') {
    const OrigWS = window.WebSocket
    const handles = new Map<string, ReturnType<TurnController['onRequest']>>()
    const line = (o: unknown): string => `${JSON.stringify(o)}\n`
    const onMsg = (url: string, d: unknown): void => {
      if (typeof d !== 'string' || !d.includes('"response.')) return
      let j: { session_id?: string; event?: Record<string, unknown> }
      try {
        j = JSON.parse(d)
      } catch {
        return
      }
      const ev = j.event
      if (!ev || typeof ev['type'] !== 'string') return
      const type = ev['type'] as string
      const resp = (ev['response'] ?? {}) as Record<string, unknown>
      const rid = String(ev['response_id'] ?? resp['id'] ?? '')
      if (!rid) return
      if (type === 'response.created') {
        if (handles.has(rid)) return
        const h = turns.onRequest('new', url, undefined)
        handles.set(rid, h)
        if (j.session_id) h.feed(line({ result: { conversation: { conversationId: j.session_id } } }))
        return
      }
      const h = handles.get(rid)
      if (!h) return
      if (type === 'response.chunk') {
        const chunk = (ev['chunk'] ?? {}) as Record<string, unknown>
        const t = chunk['text'] as { text?: unknown; channel?: unknown } | undefined
        if (t && typeof t.text === 'string' && t.text) {
          const thinking = typeof t.channel === 'string' && t.channel !== 'CHANNEL_ASSISTANT_RESPONSE'
          h.feed(line({ result: { response: { token: t.text, isThinking: thinking } } }))
        }
        return
      }
      if (type === 'response.done' || type === 'response.failed' || type === 'response.cancelled') {
        const st = String(resp['status'] ?? '')
        if (st && st !== 'completed') {
          // 原样带上错误详情（限额码、incomplete_details、等待时间），解析器据此识别限额等原因
          const err = (resp['error'] && typeof resp['error'] === 'object' ? resp['error'] : {}) as Record<string, unknown>
          h.feed(
            line({
              error: {
                ...err,
                message: (typeof err['message'] === 'string' && err['message']) || `Grok 生成${st === 'cancelled' ? '已停止' : '失败'}（${st}）`,
                status: st,
                incomplete_details: resp['incomplete_details'],
                code: err['code'] ?? resp['code']
              }
            })
          )
        }
        h.end(200)
        handles.delete(rid)
      }
    }
    const attached = new WeakSet<WebSocket>()
    const attach = (ws: WebSocket): void => {
      if (attached.has(ws)) return
      attached.add(ws)
      const u = String(ws.url || '')
      if (/\/ws\/mgw\//.test(u)) ws.addEventListener('message', (e) => onMsg(u, (e as MessageEvent).data))
    }
    // 注入前就建好的连接：第一次发送（心跳 / 发消息）时补挂监听
    st.hookMethod(OrigWS.prototype, 'send', (orig, self, args) => {
      try {
        if (self instanceof OrigWS) attach(self)
      } catch {
        /* ignore */
      }
      return apply(orig, self, args)
    })
    st.hookCtor(window, 'WebSocket', (inst) => attach(inst as WebSocket))
  }

  /* ---------------------------------------------------------------- WebSocket（ChatGPT 流移交） */
  if (platform === 'chatgpt') {
    st.hookCtor(window, 'WebSocket', (inst) => {
      const ws = inst as WebSocket
      ws.addEventListener('message', (e) => {
        const d = (e as MessageEvent).data
        if (typeof d !== 'string' || d.length < 10) return
        if (!/"body"|"message"|delta|conversation/.test(d.slice(0, 400))) return
        try {
          turns.feedActiveJson(JSON.parse(d))
        } catch {
          /* 非 JSON */
        }
      })
    })
  }
}
