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
import { rememberChatGptHeaders, rememberClaudeOrg } from './platformApi'
import type { TurnController } from './turn'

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

function statusSignals(status: number, headers: Headers | null): void {
  if (status === 401) up({ type: 'needs_login' })
  else if (status === 403 && headers?.get('cf-mitigated')) up({ type: 'captcha' })
  else if (status === 429) {
    const ra = Number(headers?.get('retry-after') || 0)
    up({ type: 'quota', ...(ra > 0 ? { until: Date.now() + ra * 1000 } : {}), text: '请求过于频繁（429）' })
  }
}

/** 生成请求识别：通用分类 + Grok 续传 / 加载请求（推测，见 parsers/grok.ts isGrokResume） */
function requestKind(platform: Platform, method: string, url: string): 'new' | 'resume' | null {
  const k = classifyRequest(platform, method, url)
  if (k) return k
  if (platform === 'grok' && isGrokResume(method.toUpperCase(), url)) return 'resume'
  return null
}

export function installNetHooks(platform: Platform, turns: TurnController): void {
  const w = window as unknown as Record<string, unknown>
  if (w['__LIZHI_NET__']) return
  w['__LIZHI_NET__'] = true

  /* ---------------------------------------------------------------- fetch */
  const origFetch = window.fetch
  const hooked = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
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
    if (!kind) return origFetch.call(window, input, init)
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
      resp = await origFetch.call(window, input, init)
    } catch (e) {
      handle.end(0)
      throw e
    }
    statusSignals(resp.status, resp.headers)
    try {
      const clone = resp.clone()
      const reader = clone.body?.getReader()
      if (!reader) {
        handle.feed(await clone.text())
        handle.end(resp.status)
        return resp
      }
      const dec = new TextDecoder('utf-8')
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value) handle.feed(dec.decode(value, { stream: true }))
          }
          const tail = dec.decode()
          if (tail) handle.feed(tail)
        } catch {
          /* 页面中止（停止生成） */
        }
        handle.end(resp.status)
      })()
    } catch {
      handle.end(resp.status)
    }
    return resp
  }
  // 保留函数外观（部分站点检查 fetch.toString）
  try {
    Object.defineProperty(hooked, 'name', { value: 'fetch' })
    Object.defineProperty(hooked, 'toString', { value: () => 'function fetch() { [native code] }' })
  } catch {
    /* ignore */
  }
  window.fetch = hooked as typeof fetch

  /* ---------------------------------------------------------------- XHR（Gemini 走 XHR 流式） */
  const XO = XMLHttpRequest.prototype.open
  const XS = XMLHttpRequest.prototype.send
  const META = new WeakMap<XMLHttpRequest, { method: string; url: string }>()
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    META.set(this, { method: String(method || 'GET').toUpperCase(), url: absolute(String(url || '')) })
    return (XO as (...a: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof XMLHttpRequest.prototype.open
  // Gemini 2026-11 新通道：回传长连接跨多轮，按回复 id 切成一轮一轮交给回合控制器
  let gemHandle: ReturnType<TurnController['onRequest']> | null = null
  let gemRid = ''
  let gemTimer: ReturnType<typeof setTimeout> | null = null
  const doneRids = new Set<string>()
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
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
      return XS.call(this, body)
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
        statusSignals(this.status, null)
        handle.end(this.status)
      })
    }
    return XS.call(this, body)
  }

  /* ---------------------------------------------------------------- EventSource（个别平台的 GET 流） */
  const OrigES = window.EventSource
  if (OrigES) {
    const Wrapped = function (this: EventSource, url: string | URL, cfg?: EventSourceInit) {
      const es = new OrigES(url, cfg)
      const u = absolute(String(url))
      const kind = classifyRequest(platform, 'POST', u)
      if (kind) {
        const handle = turns.onRequest(kind, u, undefined)
        es.addEventListener('message', (e) => handle.feed(`data: ${(e as MessageEvent).data}\n\n`))
        es.addEventListener('error', () => {
          if (es.readyState === OrigES.CLOSED) handle.end(200)
        })
      }
      return es
    } as unknown as typeof EventSource
    Wrapped.prototype = OrigES.prototype
    Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSED: 2 })
    window.EventSource = Wrapped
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
    const origSend = OrigWS.prototype.send
    OrigWS.prototype.send = function (this: WebSocket, data: Parameters<WebSocket['send']>[0]) {
      try {
        attach(this)
      } catch {
        /* ignore */
      }
      return origSend.call(this, data)
    }
    const Wrapped = function (this: WebSocket, url: string | URL, protocols?: string | string[]) {
      const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols)
      attach(ws)
      return ws
    } as unknown as typeof WebSocket
    Wrapped.prototype = OrigWS.prototype
    Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
    window.WebSocket = Wrapped
  }

  /* ---------------------------------------------------------------- WebSocket（ChatGPT 流移交） */
  if (platform === 'chatgpt') {
    const OrigWS = window.WebSocket
    const Wrapped = function (this: WebSocket, url: string | URL, protocols?: string | string[]) {
      const ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols)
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
      return ws
    } as unknown as typeof WebSocket
    Wrapped.prototype = OrigWS.prototype
    Object.assign(Wrapped, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })
    window.WebSocket = Wrapped
  }
}
