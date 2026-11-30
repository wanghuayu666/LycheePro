/**
 * Grok 网页流（POST /rest/app-chat/conversations/new 或 /conversations/<id>/responses，NDJSON）→ LzBlock。
 *
 * 每行：{"result":{"conversation":{"conversationId":"…"}}}（/new 首行）
 *       {"result":{"response":{"token":"…","isThinking":false,"messageTag":"final","responseId":"…"}}}
 *       {"result":{"response":{"streamingImageGenerationResponse":{"imageId","imageUrl","seq","progress"}}}}
 *       {"result":{"response":{"webSearchResults":{"results":[{url,title,preview}]}}}}
 *       {"result":{"response":{"modelResponse":{"message","generatedImageUrls":[…],"webSearchResults":[…],"cardAttachmentsJson":[…]}}}}
 * /conversations/<id>/responses 的行没有 conversation 包装时，result 直接是 response。
 * 正文里的 <grok:render …>…</grok:render>、<xai:…> 是卡片占位，去掉（卡片由 L2 DOM 复核做快照）。
 *
 * 续传 / 加载（推测，未抓到真实网络，待实测确认）：研究 / 深度思考模式下首个请求结束后页面仍在生成，
 * 后续内容可能由同会话的 GET/POST /conversations/<id>/(load-responses|responses/<rid>|stream|resume|reconnect…) 送达。
 * 这些请求识别为 'resume'，用同一个解析器 beginStream 续接；返回整段 JSON（非 NDJSON）时在 end 时整体解析：
 *   {"responses":[{responseId, sender:"ASSISTANT"|"human", message, createTime, generatedImageUrls, webSearchResults…}]}
 *   或单条 {"response":{…}} / {"modelResponse":{…}}，取本轮的助手回复作为最终正文。
 */
import type { LzBlock, LzCitation } from '@shared/types'
import { asArr, asNum, asStr, BlockSink, holdBackPartial, hostOf, isObj, LineFramer, QUOTA_RE, tryJson, type BlockBody, type Json, type ParserCtx, type ParserInfo, type StreamParser } from './common'

const TAG_RE = /<(grok|xai):[a-z_]+\b[^>]*>[\s\S]*?<\/\1:[a-z_]+>|<(grok|xai):[a-z_]+\b[^>]*\/>/g
const OPEN_TAG_TAIL_RE = /<(grok|xai):[a-z_]+\b[^>]*>(?![\s\S]*<\/(grok|xai):)[\s\S]*$/

/**
 * Grok 限额（免费版额度用完）：原网页在用户气泡下方显示一张提示卡
 *   图标 +「免费版限额已达上限」+「请稍后重试，或升级以获得更高的限额和高级功能。」+「升级」按钮。
 * 荔枝的 error 块按同样的标题 / 说明画成提示卡（notice: 'quota'）。
 */
export const GROK_QUOTA_TITLE = '免费版限额已达上限'
export const GROK_QUOTA_DETAIL = '请稍后重试，或升级以获得更高的限额和高级功能。'
export const GROK_QUOTA_BUTTON = '升级'

/** 限额 / 限流的文字特征（网页提示卡、流里的错误文字 / 错误码名） */
export const GROK_LIMIT_RE =
  /免费版?限额|限额已达上限|已达上限|额度已达上限|limit (?:has been )?reached|reached (?:your|the|our) (?:[\w.\- ]+ )?limit|rate[\s_-]?limit|usage[\s_-]?limit|resource[\s_-]?exhausted|too many requests|quota/i

/** 流里错误对象的恢复时间（秒数字段或时间戳字段）；没有返回 undefined */
export function grokRetryAt(err: Json, now = Date.now()): number | undefined {
  for (const k of ['waitTimeSeconds', 'retryAfterSeconds', 'retry_after_seconds', 'retryAfter', 'retry_after', 'wait_time_seconds']) {
    const v = asNum(err[k])
    if (v !== undefined && v > 0 && v < 7 * 86400) return now + v * 1000
  }
  for (const k of ['resetAt', 'reset_at', 'resetsAt', 'resets_at', 'retryAt']) {
    const raw = err[k]
    const n = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(asStr(raw))
    if (Number.isFinite(n) && n > now) return n
  }
  return undefined
}

/**
 * 流里的错误对象是否是限额：gRPC RESOURCE_EXHAUSTED（code 8）/ HTTP 429 / 错误文字或附带字段（status、reason、incomplete_details…）含限额特征。
 * 只有「incomplete」状态、没有任何原因时不算（可能是别的原因中断，由页面提示卡判定）。
 */
export function isGrokQuotaError(err: Json): boolean {
  const code = asNum(err['code'])
  if (code === 8 || code === 429) return true
  const status = asStr(err['status'])
  if (/^(resource_exhausted|rate_limited|rate_limit_exceeded|usage_limit_exceeded|quota_exceeded)$/i.test(status)) return true
  let hay = ''
  try {
    hay = JSON.stringify(err)
  } catch {
    hay = asStr(err['message'])
  }
  return GROK_LIMIT_RE.test(hay) || QUOTA_RE.test(hay)
}

/** Grok 限额提示卡（error 块的内容部分）；raw 为流 / 页面给的原始文字（与标准文案不同时附在 message 里，不丢信息） */
export function grokQuotaCard(raw?: string, until?: number): Omit<Extract<LzBlock, { kind: 'error' }>, 'id'> {
  const r = (raw || '').trim()
  const std = `${GROK_QUOTA_TITLE}：${GROK_QUOTA_DETAIL}`
  const message = r && !r.includes(GROK_QUOTA_TITLE) ? `${std}（${r}）` : std
  return {
    kind: 'error',
    message,
    notice: 'quota',
    title: GROK_QUOTA_TITLE,
    detail: GROK_QUOTA_DETAIL,
    ...(until ? { until } : {}),
    link: { label: GROK_QUOTA_BUTTON, hint: '在原网页中打开，点原网页的「升级」' }
  }
}

export function grokAssetUrl(u: string): string {
  if (!u) return ''
  if (/^https?:\/\//.test(u)) return u
  return `https://assets.grok.com/${u.replace(/^\/+/, '')}`
}

export function cleanGrokText(text: string, final: boolean): string {
  let t = text.replace(TAG_RE, '')
  if (!final) {
    t = t.replace(OPEN_TAG_TAIL_RE, '')
    t = holdBackPartial(t, ['<grok:', '<xai:'])
  }
  return t
}

interface GImg {
  key: string
  url: string
  done: boolean
  progress?: number
}

export class GrokParser implements StreamParser {
  readonly platform = 'grok' as const
  readonly sink: BlockSink
  readonly info: ParserInfo = {}
  private framer = new LineFramer()
  private text = ''
  private finalText = ''
  private thinking = ''
  private images: GImg[] = []
  private results: LzCitation[] = []
  private tools: { name: string; input: string }[] = []
  private ended = false
  /** 本轮助手回复的 responseId（流里 token / modelResponse 带的） */
  private responseIds = new Set<string>()
  /** 当前这条流的原文（整段 JSON 兜底解析用，最多 8MB）与是否已按行解析到 JSON */
  private streamRaw = ''
  private streamParsed = false
  /** 本轮开始时间（ms）：整段会话 JSON 里只认这之后创建的助手回复 */
  since = 0

  constructor(private ctx: ParserCtx) {
    this.sink = new BlockSink(ctx.prefix)
    const id = grokConversationOf(ctx.url)
    if (id) this.setConversation(id)
  }

  /** 同会话的续传 / 加载请求才并入本轮 */
  acceptsResume(url: string): boolean {
    const id = grokConversationOf(url)
    return !!id && (!this.info.conversationId || this.info.conversationId.toLowerCase() === id.toLowerCase())
  }

  /** 续传：同一解析器接着收下一条流（已解析的正文 / 图片 / 搜索结果保留） */
  beginStream(): void {
    for (const l of this.framer.flush()) this.line(l)
    this.framer = new LineFramer()
    this.streamRaw = ''
    this.streamParsed = false
    this.ended = false
  }

  private setConversation(id: string): void {
    this.info.conversationId = id
    this.info.nativeUrl = `${this.ctx.origin || 'https://grok.com'}/c/${id}`
  }

  feed(chunk: string): void {
    if (this.streamRaw.length < 8_000_000) this.streamRaw += chunk
    for (const l of this.framer.push(chunk)) this.line(l)
    this.render()
  }

  feedJson(obj: unknown): void {
    if (isObj(obj)) this.handle(obj)
    this.render()
  }

  end(): void {
    for (const l of this.framer.flush()) this.line(l)
    // 整段（多行缩进）JSON：逐行解析不出来，整体再解析一次
    if (!this.streamParsed) {
      const whole = tryJson(this.streamRaw.trim())
      if (isObj(whole)) this.handle(whole)
    }
    this.streamRaw = ''
    this.ended = true
    for (const im of this.images) im.done = true
    this.render()
  }

  pendingAsync(): boolean {
    return false
  }

  private addResults(arr: unknown[]): void {
    for (const r of arr) {
      if (!isObj(r)) continue
      const url = asStr(r['url'])
      if (!/^https?:/.test(url) || this.results.some((x) => x.url === url)) continue
      const c: LzCitation = { url, title: asStr(r['title']) || hostOf(url) }
      const sn = asStr(r['preview']) || asStr(r['snippet']) || asStr(r['description'])
      if (sn) c.snippet = sn.slice(0, 600)
      const fav = asStr(r['favicon'])
      if (/^https?:/.test(fav)) c.favicon = fav
      this.results.push(c)
    }
  }

  private addImage(url: string, key?: string): void {
    const u = grokAssetUrl(url)
    if (!u) return
    if (this.images.some((x) => x.url === u)) return
    this.images.push({ key: key || `u${this.images.length}`, url: u, done: true })
  }

  /** 整段会话 / 响应 JSON 里的回复列表：取本轮的助手回复 */
  private takeResponses(list: unknown[]): void {
    const items = list.filter(isObj).filter((x) => !/^(human|user)$/i.test(asStr(x['sender'])) && typeof x['message'] === 'string')
    if (!items.length) return
    let pick: Json | undefined
    if (this.responseIds.size) pick = [...items].reverse().find((x) => this.responseIds.has(asStr(x['responseId'])))
    else {
      const last = items[items.length - 1]!
      const at = Date.parse(asStr(last['createTime']))
      // 有创建时间时只认本轮开始之后（留 60 秒余量）的回复；没有时间信息时取最后一条
      if (!this.since || !Number.isFinite(at) || at >= this.since - 60_000) pick = last
    }
    if (!pick) return
    this.takeModelResponse(pick)
  }

  private takeModelResponse(mr: Json): void {
    const rid = asStr(mr['responseId'])
    if (rid) this.responseIds.add(rid)
    if (typeof mr['message'] === 'string' && mr['message']) this.finalText = mr['message']
    for (const u of asArr(mr['generatedImageUrls'])) if (typeof u === 'string') this.addImage(u)
    this.addResults(asArr(mr['webSearchResults']))
    const model = asStr(mr['model']) || asStr(mr['modelId'])
    if (model) this.info.model = model
    if (asStr(mr['conversationId'])) this.setConversation(asStr(mr['conversationId']))
  }

  private line(raw: string): void {
    const t = raw.trim()
    if (!t.startsWith('{')) return
    const obj = tryJson(t)
    if (!isObj(obj)) return
    this.streamParsed = true
    this.handle(obj)
  }

  private handle(obj: Json): void {
    if (isObj(obj['error'])) {
      const err = obj['error']
      const msg = asStr(err['message']) || '生成失败'
      this.info.error = msg
      if (isGrokQuotaError(err)) {
        const until = grokRetryAt(err)
        this.info.quota = { text: msg, ...(until ? { until } : {}) }
      }
      return
    }
    const result = isObj(obj['result']) ? obj['result'] : obj
    if (isObj(result['conversation'])) {
      const id = asStr(result['conversation']['conversationId'])
      if (id) this.setConversation(id)
    }
    // 加载 / 续传接口返回的回复列表
    const list = Array.isArray(result['responses']) ? result['responses'] : Array.isArray(obj['responses']) ? obj['responses'] : null
    if (list) this.takeResponses(list)
    const r: Json = isObj(result['response']) ? result['response'] : result
    if (typeof r['token'] === 'string' && asStr(r['responseId'])) this.responseIds.add(asStr(r['responseId']))
    // 单条回复对象（{"response":{sender:"ASSISTANT", message:"…"}}）
    if (typeof r['token'] !== 'string' && typeof r['message'] === 'string' && /^assistant$/i.test(asStr(r['sender']))) this.takeResponses([r])
    if (typeof r['token'] === 'string') {
      const tag = asStr(r['messageTag'])
      if (r['isThinking'] === true) this.thinking += r['token']
      else if (tag === 'tool_usage_card' || tag === 'raw_function_result') {
        /* 工具卡片原文：不进正文 */
      } else this.text += r['token']
    }
    const toolCall = isObj(r['toolUsageCard']) ? r['toolUsageCard'] : null
    if (toolCall) {
      const name = Object.keys(toolCall).find((k) => k !== 'toolUsageCardId') || 'tool'
      const input = isObj(toolCall[name]) ? JSON.stringify(toolCall[name]) : ''
      this.tools.push({ name, input })
    }
    const sig = isObj(r['streamingImageGenerationResponse']) ? r['streamingImageGenerationResponse'] : null
    if (sig) {
      const id = asStr(sig['imageId']) || `s${this.images.length}`
      const url = grokAssetUrl(asStr(sig['imageUrl']))
      const progress = asNum(sig['progress'])
      let im = this.images.find((x) => x.key === id)
      if (!im) {
        im = { key: id, url, done: false }
        this.images.push(im)
      }
      if (url) im.url = url
      if (progress !== undefined) im.progress = progress
      if (progress !== undefined && progress >= 100) im.done = true
    }
    const ws = r['webSearchResults']
    if (isObj(ws)) this.addResults(asArr(ws['results']))
    else if (Array.isArray(ws)) this.addResults(ws)
    const mr = isObj(r['modelResponse']) ? r['modelResponse'] : null
    if (mr) this.takeModelResponse(mr)
    const model = asStr(r['model']) || asStr(r['modelId'])
    if (model) this.info.model = model
  }

  private render(): void {
    const entries: [string, BlockBody][] = []
    if (this.thinking.trim()) entries.push(['th', { kind: 'thinking', text: this.thinking }])
    this.tools.forEach((t, i) => entries.push([`tool-${i}`, { kind: 'tool', name: t.name, input: t.input, status: this.ended ? 'done' : 'running' }]))
    if (this.results.length) entries.push(['search', { kind: 'search', results: this.results }])
    // 正文：流结束且有 modelResponse.message 时以它为准（与网页最终显示一致）
    const src = this.ended && this.finalText ? this.finalText : this.text
    const text = cleanGrokText(src, this.ended)
    if (text.trim()) entries.push(['md', { kind: 'markdown', text, fidelity: 'structured' }])
    for (const im of this.images) {
      entries.push([`img-${im.key}`, { kind: 'image', asset: { url: '', mime: 'image/jpeg', state: 'pending', ...(im.done && im.url ? { sourceId: im.url } : {}) } }])
    }
    // 限额：画成与原网页一致的提示卡（不论有没有正文；Grok 限额时不会有正文）
    if (this.info.quota) entries.push(['err', grokQuotaCard(this.info.quota.text, this.info.quota.until)])
    else if (this.info.error && !text.trim()) entries.push(['err', { kind: 'error', message: this.info.error }])
    this.sink.sync(entries)
    this.sink.meta({ ...(this.info.model ? { model: this.info.model } : {}), ...(this.info.nativeUrl ? { nativeUrl: this.info.nativeUrl } : {}) })
  }
}

export function isGrokGeneration(method: string, url: string): boolean {
  return method === 'POST' && /\/rest\/app-chat\/conversations\/(new|[0-9a-f-]{8,64}\/responses)(\?|$)/i.test(url)
}

/** 请求地址里的会话 id（/rest/app-chat/conversations/<id>/…） */
export function grokConversationOf(url: string): string {
  return /\/rest\/app-chat\/conversations\/([0-9a-f-]{8,64})(?:\/|\?|$)/i.exec(url)?.[1] || ''
}

/**
 * 续传 / 加载请求（推测，待抓包确认）：同会话下 GET/POST 的
 *   /conversations/<id>/load-responses、/responses（GET）、/responses/<rid>[/stream|resume|reconnect]、/stream、/resume、/reconnect、/responses/stream…
 * 生成请求（POST /new、POST /<id>/responses）不算；只有回合进行中且会话一致时才并入当前轮（见 TurnController）。
 */
export function isGrokResume(method: string, url: string): boolean {
  if (isGrokGeneration(method, url)) return false
  if (method !== 'GET' && method !== 'POST') return false
  const m = /\/rest\/app-chat\/conversations\/[0-9a-f-]{8,64}\/([^?#]*)/i.exec(url)
  if (!m) return false
  const rest = m[1]!.replace(/\/+$/, '')
  if (/^(load-responses|stream|resume|reconnect)$/i.test(rest)) return true
  if (/^responses\/(stream|resume|reconnect)$/i.test(rest)) return true
  if (/^responses\/[0-9a-f-]{8,64}(\/(stream|resume|reconnect|load))?$/i.test(rest)) return true
  return method === 'GET' && /^responses$/i.test(rest)
}
