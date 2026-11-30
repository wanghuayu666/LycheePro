/**
 * ChatGPT 网页流（POST /backend-api/(f/)conversation，SSE + delta 编码 v1）→ LzBlock。
 *
 * 实测格式（2026-11，fixtures 见 __tests__/fixtures）：
 *   event: delta_encoding / data: "v1"
 *   event: delta / data: {"p":"","o":"add","v":{"message":{…},"conversation_id":"…"},"c":0}
 *   event: delta / data: {"o":"patch","v":[{"p":"/message/content/parts/0","o":"append","v":"…"}, …]}
 *   event: delta / data: {"v":"…"}                ← 省略 p/o：沿用上一条路径与操作
 *   event: delta / data: {"v":[…]}                ← patch 之后省略 o 的 patch
 *   data: {"type":"message_stream_complete"} / [DONE]
 * 每条 message 是一个文档（author.role / recipient / content.content_type / metadata），
 * 解析器维护全部文档，每次全量渲染成块，交给 BlockSink 求最小增量。
 */
import type { LzBlock, LzCitation } from '@shared/types'
import { inlineBadges, splitGenui } from '../../../shared/genui'
import {
  asArr,
  asNum,
  asStr,
  BlockSink,
  hostOf,
  isObj,
  parsePartialJson,
  QUOTA_RE,
  SseReader,
  tryJson,
  type ArtifactEntry,
  type BlockBody,
  type Json,
  type ParserCtx,
  type ParserInfo,
  type StreamParser
} from './common'

interface Doc {
  key: string
  root: Json
  order: number
}
interface PatchOp {
  p?: string
  o?: string
  v?: unknown
  c?: number
}

const unescapePtr = (s: string): string => s.replace(/~1/g, '/').replace(/~0/g, '~')

/** v1 patch：JSON pointer 写入（缺失的中间节点自动创建） */
export function applyOp(root: Json, path: string, op: string, value: unknown): Json {
  if (!path) {
    if (op === 'add' || op === 'replace') return isObj(value) ? value : root
    if (op === 'append' && isObj(value)) return Object.assign(root, value)
    return root
  }
  const keys = path.replace(/^\//, '').split('/').map(unescapePtr)
  let cur: unknown = root
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!
    const holder = cur as Record<string, unknown> | unknown[]
    let next: unknown = Array.isArray(holder) ? holder[Number(k)] : holder[k]
    if (next === undefined || next === null || typeof next !== 'object') {
      next = /^\d+$/.test(keys[i + 1]!) ? [] : {}
      if (Array.isArray(holder)) holder[Number(k)] = next
      else holder[k] = next
    }
    cur = next
  }
  const last = keys[keys.length - 1]!
  const holder = cur as Json | unknown[]
  const get = (): unknown => (Array.isArray(holder) ? holder[Number(last)] : holder[last])
  const set = (v: unknown): void => {
    if (Array.isArray(holder)) holder[Number(last)] = v
    else holder[last] = v
  }
  switch (op) {
    case 'append': {
      const prev = get()
      if (typeof prev === 'string' && typeof value === 'string') set(prev + value)
      else if (Array.isArray(prev)) Array.isArray(value) ? prev.push(...value) : prev.push(value)
      else if (isObj(prev) && isObj(value)) Object.assign(prev, value)
      else if (prev === undefined || prev === null) set(value)
      else if (typeof prev === 'string') set(prev + String(value ?? ''))
      else set(value)
      break
    }
    case 'truncate': {
      const prev = get()
      const n = typeof value === 'number' ? value : 0
      if (typeof prev === 'string') set(prev.slice(0, n))
      else if (Array.isArray(prev)) prev.length = Math.min(prev.length, n)
      break
    }
    case 'remove':
      if (Array.isArray(holder)) holder.splice(Number(last), 1)
      else delete holder[last]
      break
    default:
      set(value)
  }
  return root
}

/* ------------------------------------------------------------------ 文本处理 */

const PRIVATE_MARK_RE = /\ue200[^\ue201]*\ue201/g
const OLD_MARK_RE = /【\d+(?::\d+)?†[^】]*】/g

function citationFromItem(it: unknown): LzCitation | null {
  if (!isObj(it)) return null
  const url = asStr(it['url'])
  if (!/^https?:\/\//i.test(url)) return null
  const c: LzCitation = { url, title: asStr(it['title']) || hostOf(url) }
  const snippet = asStr(it['snippet']) || asStr(it['text'])
  const source = asStr(it['attribution']) || asStr(it['source'])
  if (snippet) c.snippet = snippet.slice(0, 600)
  if (source) c.source = source
  const fav = asStr(it['favicon']) || asStr(it['icon'])
  if (/^https?:/.test(fav)) c.favicon = fav
  return c
}

/** 正文里的引用标记 → Markdown 链接；同时收集来源 */
export function applyContentReferences(text: string, meta: Json, citations: LzCitation[]): string {
  let out = text
  const push = (c: LzCitation | null): void => {
    if (c && !citations.some((x) => x.url === c.url)) citations.push(c)
  }
  const refs = asArr(meta['content_references']).filter(isObj)
  const sorted = [...refs].sort((a, b) => asStr(b['matched_text']).length - asStr(a['matched_text']).length)
  for (const ref of sorted) {
    const items: LzCitation[] = []
    for (const key of ['items', 'sources', 'fallback_items']) {
      for (const it of asArr(ref[key])) {
        const c = citationFromItem(it)
        if (c) items.push(c)
        if (isObj(it)) for (const s of asArr(it['supporting_websites'])) {
          const sc = citationFromItem(s)
          if (sc) items.push(sc)
        }
      }
    }
    if (!items.length) {
      const c = citationFromItem(ref)
      if (c) items.push(c)
    }
    const type = asStr(ref['type'])
    if (type !== 'hidden') items.forEach(push)
    const matched = asStr(ref['matched_text'])
    if (!matched || !/[\ue200-\ue2ff]|【\d/.test(matched)) continue
    let repl = ''
    if (type === 'sources_footnote' || type === 'hidden') repl = ''
    else if (items.length) {
      const f = items[0]!
      const label = f.source || hostOf(f.url) || f.title
      repl = `[${label.replace(/[[\]]/g, '')}](${f.url})`
    } else if (typeof ref['alt'] === 'string') repl = ref['alt']
    const segs = out.split(matched)
    out = segs.reduce((acc, seg, i) => (i === 0 ? seg : acc + (repl && acc && !/\s$/.test(acc) ? ' ' : '') + repl + seg), '')
  }
  for (const c of asArr(meta['citations'])) if (isObj(c)) push(citationFromItem(c['metadata']) ?? citationFromItem(c))
  // 去掉已完成但未解析的标记，以及末尾尚未闭合的标记（流式中）
  return out.replace(PRIVATE_MARK_RE, '').replace(OLD_MARK_RE, '').replace(/\ue200[^\ue201]*$/, '').replace(/[\ue200-\ue2ff]/g, '').replace(/【\d*(?::\d*)?(?:†[^】]*)?$/, '')
}

/** GenUI 的 <Cite refs={[…]}/> → 来源链接（同时收集来源）；查不到编号的去掉 */
export function replaceCites(text: string, refMap: Map<string, LzCitation>, citations: LzCitation[]): string {
  return text.replace(/<(Cite|Link)\b([^>]*?)\/?>(?:([^<]*)<\/\1>)?/g, (_m, tag: string, attrs: string, inner?: string) => {
    if (tag === 'Link') {
      // <Link ref="turn…search1" title="Yahoo!天气"/> 或 <Link href="…">文字</Link>
      const ref = /\bref\s*=\s*"([^"]+)"/.exec(attrs)?.[1] ?? ''
      const href = /\bhref\s*=\s*"([^"]+)"/.exec(attrs)?.[1] ?? ''
      const title = /\btitle\s*=\s*"([^"]*)"/.exec(attrs)?.[1] ?? ''
      const c = ref ? refMap.get(ref) : undefined
      const url = c?.url || (/^https?:/.test(href) ? href : '')
      const label = (inner?.trim() || title || c?.source || c?.title || hostOf(url)).replace(/[[\]]/g, '')
      if (c && !citations.some((x) => x.url === c.url)) citations.push(c)
      return url ? `[${label}](${url})` : label
    }
    const ids = [...attrs.matchAll(/"([^"]+)"/g)].map((x) => x[1]!)
    const links: string[] = []
    for (const id of ids) {
      const c = refMap.get(id)
      if (!c) continue
      if (!citations.some((x) => x.url === c.url)) citations.push(c)
      const label = (c.source || hostOf(c.url) || c.title).replace(/^www\./, '').replace(/[[\]]/g, '')
      if (!links.some((l) => l.includes(`](${c.url})`))) links.push(`[${label}](${c.url})`)
    }
    return links.join(' ')
  })
}

/** 新版正文 DIL（JSX 组件 + Markdown）→ Markdown；有 fallbackMarkdown 时优先用它 */
export function dilToMarkdown(text: string): string {
  if (!text || !/<\/?[A-Z]/.test(text)) return text
  const segs = text.split(/(```[\s\S]*?(?:```|$))/)
  return segs
    .map((seg, i) => {
      if (i % 2 === 1) return seg
      return seg
        .replace(/<CodeBlock\b([^>]*)>\n?/g, (_m, attrs: string) => '```' + (/language="([A-Za-z0-9_+#.-]*)"/.exec(attrs)?.[1] ?? '') + '\n')
        .replace(/\n?<\/CodeBlock>/g, '\n```')
        .replace(/<[A-Z][A-Za-z0-9]*\b(?:[^<>"{}]|"[^"]*"|\{\{?[^}]*\}?\})*\/>/g, '')
        .replace(/<\/?[A-Z][A-Za-z0-9]*\b[^<>]*>/g, '')
        .replace(/<\/?[A-Z][^<>]*$/, '')
    })
    .join('')
    .replace(/\n{3,}/g, '\n\n')
}

const POINTER_RE = /^(?:file-service|sediment):\/\/([A-Za-z0-9_-]{6,80})/

function toolName(msg: Json): string {
  const author = isObj(msg['author']) ? msg['author'] : {}
  const name = asStr(author['name']) || asStr(msg['recipient'])
  if (/^t2uay3k|image_gen|dalle/i.test(name)) return 'image_gen'
  return name || 'tool'
}

const isAsyncImageTask = (meta: Json): boolean => {
  const t = asStr(meta['async_task_type'])
  return t === 'image_gen' || /image/i.test(t) || meta['image_gen_async'] === true || !!meta['image_gen_task_id']
}

/** 生图失败原因摘要（额度不足 / 内容政策等 ChatGPT 回的文字） */
export function imageFailReason(toolText: string, replyText: string): string {
  const t = toolText.trim()
  if (t) return t.slice(0, 600)
  const r = replyText.replace(/\s+/g, ' ').trim()
  return r ? r.slice(0, 200) : '生图失败（没有返回图片）'
}

/** 生图工具块名称 */
const IMAGE_TOOL = '生成图片'

/** canvas textdoc 类型 → artifact 类型 */
function textdocType(t: string): { type: ArtifactEntry['type']; lang?: string } {
  if (t === 'document') return { type: 'markdown' }
  const m = /^code\/(.+)$/.exec(t)
  const lang = m ? m[1]! : t || 'text'
  if (lang === 'html') return { type: 'html', lang }
  if (lang === 'react' || lang === 'jsx' || lang === 'tsx') return { type: 'react', lang }
  if (lang === 'svg') return { type: 'svg', lang }
  if (lang === 'mermaid') return { type: 'mermaid', lang }
  return { type: 'code', lang }
}

function applyCanvasUpdates(base: string, updates: unknown[]): string {
  let out = base
  for (const u of updates) {
    if (!isObj(u)) continue
    const pattern = asStr(u['pattern'])
    const replacement = asStr(u['replacement'])
    if (!pattern) continue
    try {
      const re = new RegExp(pattern, u['multiple'] ? 'g' : '')
      out = out.replace(re, () => replacement)
    } catch {
      out = out.split(pattern).join(replacement)
    }
  }
  return out
}

function searchResultsFromMeta(meta: Json): LzCitation[] {
  const out: LzCitation[] = []
  for (const g of asArr(meta['search_result_groups'])) {
    if (!isObj(g)) continue
    for (const e of asArr(g['entries'])) {
      const c = citationFromItem(e)
      if (c && !out.some((x) => x.url === c.url)) {
        if (!c.source && asStr(g['domain'])) c.source = asStr(g['domain'])
        out.push(c)
      }
    }
  }
  return out
}

function searchQueries(code: string): string {
  const j = tryJson(code) ?? parsePartialJson(code)
  if (!isObj(j)) return ''
  const qs: string[] = []
  for (const key of ['search_query', 'queries', 'image_query', 'open']) {
    for (const q of asArr(j[key])) {
      if (typeof q === 'string') qs.push(q)
      else if (isObj(q) && asStr(q['q'])) qs.push(asStr(q['q']))
    }
  }
  if (asStr(j['query'])) qs.push(asStr(j['query']))
  if (asStr(j['q'])) qs.push(asStr(j['q']))
  return qs.join(' · ')
}

/* ------------------------------------------------------------------ 解析器 */

export class ChatGptParser implements StreamParser {
  readonly platform = 'chatgpt' as const
  readonly sink: BlockSink
  readonly info: ParserInfo = {}
  private docs = new Map<string, Doc>()
  private cMap = new Map<number, string>()
  private order = 0
  private lastPath = ''
  private lastOp = 'append'
  private lastTopOp = ''
  private lastC = -1
  private sse: SseReader
  private async = false
  private ended = false
  /** 收尾等待超时等外部判定的生图失败原因（之后每次渲染都把仍在运行的生图工具置为失败） */
  private imageFail = ''
  /** 流结束时还有生图没出结果（也没有异步任务）：收尾时再取一次会话全量确认 */
  imageCut = false
  streamComplete = false

  constructor(private ctx: ParserCtx) {
    this.sink = new BlockSink(ctx.prefix)
    this.sse = new SseReader((d, e) => this.onData(d, e))
  }

  /** 新的一条 HTTP 流（resume）：c 编号重新开始，已有文档保留 */
  beginStream(): void {
    this.cMap = new Map()
    this.lastPath = ''
    this.lastTopOp = ''
    this.lastOp = 'append'
    this.lastC = -1
    this.ended = false
    this.sse = new SseReader((d, e) => this.onData(d, e))
  }

  feed(chunk: string): void {
    this.sse.push(chunk)
    this.render()
  }

  /** WebSocket 推流（{type:"http.response.body", body:base64}）或 conversation 全量 JSON */
  feedJson(obj: unknown): void {
    if (isObj(obj) && isObj(obj['mapping'])) {
      this.applyConversation(obj)
      return
    }
    if (isObj(obj)) {
      // WebSocket 外层包装：{type:"message", data:{…}} / {payload:{…}}
      for (const k of ['data', 'payload']) {
        const inner = obj[k]
        if (isObj(inner) && !('o' in obj) && !('v' in obj)) return this.feedJson(inner)
        if (typeof inner === 'string' && /^\s*[{[]/.test(inner)) {
          const j = tryJson(inner)
          if (j !== undefined) return this.feedJson(j)
        }
      }
      this.onData(JSON.stringify(obj), '')
      this.render()
    }
  }

  end(): void {
    this.sse.end()
    this.ended = true
    this.render()
  }

  /** 仍在等 ChatGPT 异步生图结果（只有确有异步任务元数据时才为 true） */
  pendingAsync(): boolean {
    return this.async
  }

  /** 是否还有未出结果的生图工具块（不论有没有异步元数据） */
  pendingImage(): boolean {
    return this.sink.blocks().some((b) => b.kind === 'tool' && b.name === IMAGE_TOOL && b.status === 'running')
  }

  /** 收尾兜底：把仍在运行的生图工具置为失败并停止等待 */
  failPendingImages(reason: string): void {
    this.imageFail = reason
    this.render()
  }

  private docFor(c: number): Doc | undefined {
    const k = this.cMap.get(c)
    return k ? this.docs.get(k) : undefined
  }

  private addDoc(root: Json, c: number): void {
    if (typeof root['conversation_id'] === 'string') this.info.conversationId = root['conversation_id']
    if (typeof root['error'] === 'string' && root['error']) this.info.error = root['error']
    const msg = isObj(root['message']) ? root['message'] : null
    const id = msg ? asStr(msg['id']) : ''
    const key = id ? `id:${id}` : `c:${this.order}:${c}`
    const prev = this.docs.get(key)
    this.docs.set(key, { key, root, order: prev ? prev.order : this.order++ })
    this.cMap.set(c, key)
    this.lastC = c
  }

  private applyTop(op: PatchOp): void {
    const hasP = typeof op.p === 'string'
    const hasO = typeof op.o === 'string'
    if (!hasP && !hasO && Array.isArray(op.v) && this.lastTopOp === 'patch') {
      this.applyOne({ ...op, o: 'patch' })
      return
    }
    if (hasO) this.lastTopOp = op.o!
    else if (!hasP && isObj(op.v) && isObj(op.v['message'])) this.lastTopOp = 'add'
    this.applyOne(op)
  }

  private applyOne(op: PatchOp): void {
    const hasP = typeof op.p === 'string'
    const hasO = typeof op.o === 'string'
    const c = typeof op.c === 'number' ? op.c : this.lastC
    if (!hasP && !hasO) {
      if (isObj(op.v) && isObj(op.v['message'])) {
        this.addDoc(op.v, typeof op.c === 'number' ? op.c : this.lastC + 1)
        this.lastPath = ''
        this.lastOp = 'add'
        return
      }
      const d = this.docFor(c)
      if (d) d.root = applyOp(d.root, this.lastPath, this.lastOp === 'add' ? 'append' : this.lastOp, op.v)
      return
    }
    const o = hasO ? op.o! : this.lastOp
    if (o === 'patch' && Array.isArray(op.v)) {
      for (const sub of op.v) if (isObj(sub)) this.applyOne({ ...(sub as PatchOp), c: typeof sub['c'] === 'number' ? (sub['c'] as number) : c })
      return
    }
    if ((o === 'add' || o === 'replace') && !hasP && isObj(op.v) && isObj(op.v['message'])) {
      // 实测：{"o":"add","v":{"message":…},"c":10} 省略了 p
      this.addDoc(op.v, typeof op.c === 'number' ? op.c : this.lastC + 1)
      this.lastPath = ''
      this.lastOp = 'add'
      return
    }
    const p = hasP ? op.p! : this.lastPath
    this.lastPath = p
    this.lastOp = o
    if (p === '' && (o === 'add' || o === 'replace') && isObj(op.v)) {
      this.addDoc(op.v, c >= 0 ? c : 0)
      return
    }
    const d = this.docFor(c)
    if (!d) return
    d.root = applyOp(d.root, p, o, op.v)
  }

  private onData(data: string, event: string): void {
    const s = data.trim()
    if (!s) return
    if (s === '[DONE]') {
      this.streamComplete = true
      return
    }
    if (event === 'delta_encoding') return
    const obj = tryJson(s)
    if (!isObj(obj)) return
    // WebSocket 包装：body 为 base64 的 SSE 片段
    if (asStr(obj['type']) === 'http.response.body' && typeof obj['body'] === 'string') {
      try {
        const bin = atob(obj['body'])
        const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0))
        this.sse.push(new TextDecoder().decode(bytes))
      } catch {
        /* 非 base64 */
      }
      return
    }
    const type = asStr(obj['type'])
    if (type && !('o' in obj) && !('p' in obj) && !('v' in obj)) {
      if (typeof obj['conversation_id'] === 'string' && !this.info.conversationId) this.info.conversationId = obj['conversation_id']
      if (type === 'message_stream_complete') this.streamComplete = true
      if (type === 'stream_handoff' || type === 'conduit_handoff') this.info.handoff = true
      if (type === 'error' || (type.endsWith('error') && obj['error'])) {
        const msg = asStr(obj['message']) || asStr(obj['error']) || (isObj(obj['error']) ? asStr(obj['error']['message']) : '') || type
        this.info.error = msg
        if (QUOTA_RE.test(msg)) this.info.quota = { text: msg }
      }
      return
    }
    if (!('v' in obj) && !('o' in obj) && isObj(obj['message'])) {
      // 旧版：每帧整条 message
      const id = asStr(obj['message']['id'])
      let c = -1
      for (const [ci, k] of this.cMap) if (k === `id:${id}`) c = ci
      this.addDoc(obj, c >= 0 ? c : this.lastC + 1)
      return
    }
    if (!('v' in obj) && typeof obj['detail'] !== 'undefined') {
      const det = obj['detail']
      const msg = typeof det === 'string' ? det : isObj(det) ? asStr(det['message']) || asStr(det['code']) : ''
      if (msg) {
        this.info.error = msg
        if (QUOTA_RE.test(msg)) this.info.quota = { text: msg }
      }
      return
    }
    this.applyTop(obj as PatchOp)
  }

  /** GET /backend-api/conversation/<id>：取最后一条 user 之后的本轮消息，替换流里的版本（生图异步结果、canvas） */
  applyConversation(json: Json): void {
    const mapping = json['mapping'] as Record<string, Json>
    if (typeof json['conversation_id'] === 'string') this.info.conversationId = json['conversation_id']
    let node = asStr(json['current_node'])
    const chain: Json[] = []
    const guard = new Set<string>()
    while (node && mapping[node] && !guard.has(node)) {
      guard.add(node)
      const n = mapping[node]!
      const msg = isObj(n['message']) ? n['message'] : null
      if (msg) {
        const role = isObj(msg['author']) ? asStr(msg['author']['role']) : ''
        if (role === 'user') break
        chain.unshift(msg)
      }
      node = asStr(n['parent'])
    }
    if (!chain.length) return
    this.docs.clear()
    for (const msg of chain) {
      const id = asStr(msg['id'])
      const key = id ? `id:${id}` : `c:${this.order}:conv`
      this.docs.set(key, { key, root: { message: msg, conversation_id: this.info.conversationId }, order: this.order++ })
    }
    this.render()
  }

  /** 页面取到 textdocs 后回填（canvas update 的基线） */
  applyTextdocs(list: unknown): void {
    const reg = this.ctx.registry
    if (!reg) return
    for (const t of asArr(list)) {
      if (!isObj(t)) continue
      const id = asStr(t['id'])
      if (!id) continue
      const { type, lang } = textdocType(asStr(t['textdoc_type']) || asStr(t['type']))
      reg.set(id, { type, title: asStr(t['title']), source: asStr(t['content']), ...(lang ? { lang } : {}) })
    }
    this.info.needsTextdocs = false
    this.render()
  }

  /* ---------------------------------------------------------------- 渲染 */

  private render(): void {
    const entries: [string, BlockBody][] = []
    const citations: LzCitation[] = []
    const reg = this.ctx.registry
    let model: string | undefined
    let asyncMeta = false
    let genImages = false
    // 生图调用：尚未出结果的工具块 key；以及已判定失败的 key → 原因
    let pendingImg: string[] = []
    const failedImg = new Map<string, string>()
    let imgToolText = ''
    let lastImgKey = ''
    const textFailed = new Set<string>() // 只因工具纯文字判失败的 key（之后同一调用又出图则改回完成）
    let lastThinkKey = ''
    let lastPythonKey = ''
    let lastSearchKey = ''
    const toolIndex = new Map<string, number>() // key → entries 下标
    const imageSeen = new Set<string>()
    let lastCanvasKey = ''

    const put = (k: string, b: BlockBody): void => {
      const i = toolIndex.get(k)
      if (i !== undefined) entries[i] = [k, b]
      else {
        toolIndex.set(k, entries.length)
        entries.push([k, b])
      }
    }
    const getEntry = (k: string): BlockBody | undefined => {
      const i = toolIndex.get(k)
      return i === undefined ? undefined : entries[i]![1]
    }
    /** 助手给出本轮最终正文：此前仍在等结果的生图调用若没有图 → 判失败（是否生效还要看有没有异步任务元数据） */
    const replyDone = (msg: Json, finished: boolean, text: string, hasImgs: boolean): void => {
      if (!pendingImg.length || hasImgs || !(msg['end_turn'] === true || finished) || !text.trim()) return
      const reason = imageFailReason(imgToolText, text)
      for (const k of pendingImg) failedImg.set(k, reason)
      pendingImg = []
    }
    const pushImage = (o: Json, alt?: string): void => {
      const pointer = asStr(o['asset_pointer']) || asStr(o['image_url'])
      const m = POINTER_RE.exec(pointer)
      const fid = m ? m[1]! : /^https?:/.test(pointer) ? pointer : ''
      if (!fid || imageSeen.has(fid)) return
      imageSeen.add(fid)
      const w = asNum(o['width'])
      const h = asNum(o['height'])
      const meta = isObj(o['metadata']) ? o['metadata'] : {}
      const prompt = isObj(meta['dalle']) ? asStr(meta['dalle']['prompt']) : ''
      put(`img-${fid}`, {
        kind: 'image',
        asset: { url: '', mime: asStr(o['mime_type']) || 'image/png', state: 'pending', sourceId: pointer, ...(w ? { width: w } : {}), ...(h ? { height: h } : {}), ...(asNum(o['size_bytes']) ? { bytes: asNum(o['size_bytes'])! } : {}) },
        ...(alt || prompt ? { alt: (alt || prompt).slice(0, 300) } : {}),
        ...(prompt ? { prompt } : {})
      })
    }

    const ordered = [...this.docs.values()].sort((a, b) => a.order - b.order)
    // GenUI 的 <Cite refs={["turn…search0"]}/> 用到的搜索结果编号
    const refMap = new Map<string, LzCitation>()
    for (const d of ordered) {
      const msg = isObj(d.root['message']) ? d.root['message'] : null
      const meta = msg && isObj(msg['metadata']) ? msg['metadata'] : null
      if (!meta) continue
      for (const g of asArr(meta['search_result_groups'])) {
        if (!isObj(g)) continue
        for (const e of asArr(g['entries'])) {
          if (!isObj(e) || !isObj(e['ref_id'])) continue
          const r = e['ref_id']
          const c = citationFromItem(e)
          if (c) refMap.set(`turn${String(r['turn_index'])}${asStr(r['ref_type'])}${String(r['ref_index'])}`, { ...c, ...(c.source ? {} : asStr(g['domain']) ? { source: asStr(g['domain']) } : {}) })
        }
      }
    }
    for (const d of ordered) {
      const msg = isObj(d.root['message']) ? d.root['message'] : null
      if (!msg) continue
      const mid = asStr(msg['id']) || d.key
      const author = isObj(msg['author']) ? msg['author'] : {}
      const role = asStr(author['role'])
      const content = isObj(msg['content']) ? msg['content'] : {}
      const ctype = asStr(content['content_type'])
      const meta = isObj(msg['metadata']) ? msg['metadata'] : {}
      const recipient = asStr(msg['recipient']) || 'all'
      if (role === 'user' || role === 'system') continue
      const slug = asStr(meta['resolved_model_slug']) || asStr(meta['model_slug'])
      if (slug && role === 'assistant') model = slug
      if (isAsyncImageTask(meta)) asyncMeta = true
      const finished = asStr(msg['status']) === 'finished_successfully'

      if (role === 'assistant' && ctype === 'thoughts') {
        const segs: string[] = []
        for (const t of asArr(content['thoughts'])) {
          if (!isObj(t)) continue
          const summary = asStr(t['summary'])
          const body = asStr(t['content'])
          segs.push(summary && body ? `**${summary}**\n\n${body}` : summary || body)
        }
        lastThinkKey = `th-${mid}`
        put(lastThinkKey, { kind: 'thinking', text: segs.filter(Boolean).join('\n\n') })
        continue
      }
      if (role === 'assistant' && ctype === 'reasoning_recap') {
        const title = asStr(content['content']) || '已思考'
        const sec = asNum(meta['finished_duration_sec'])
        const key = lastThinkKey || `th-${mid}`
        const prev = getEntry(key) as Extract<LzBlock, { kind: 'thinking' }> | undefined
        put(key, { kind: 'thinking', text: prev?.text ?? '', title, ...(sec !== undefined ? { seconds: sec } : {}) })
        continue
      }
      if (meta['is_visually_hidden_from_conversation'] === true && role === 'assistant' && recipient === 'all') continue

      if (role === 'assistant' && recipient === 'all' && (ctype === 'text' || ctype === 'multimodal_text')) {
        const strs: string[] = []
        const imgs: Json[] = []
        for (const p of asArr(content['parts'])) {
          if (typeof p === 'string') strs.push(p)
          else if (isObj(p) && asStr(p['content_type']) === 'image_asset_pointer') imgs.push(p)
        }
        const source = strs.join('\n\n')
        const segs = splitGenui(source.includes('<') ? inlineBadges(replaceCites(source, refMap, citations)) : source)
        if (segs.some((x) => x.kind === 'ui')) {
          // GenUI：组件原样保留（渲染端还原卡片 / 图表），文字段照常转 Markdown
          let n = 0
          for (const seg of segs) {
            const k = n++
            if (seg.kind === 'ui') {
              if (seg.partial) put(`ui-${mid}-${k}`, { kind: 'widget', platform: 'chatgpt', widget: 'genui', data: { source: seg.text }, partial: true })
              else put(`ui-${mid}-${k}`, { kind: 'widget', platform: 'chatgpt', widget: 'genui', data: { source: seg.text } })
              continue
            }
            const text = applyContentReferences(dilToMarkdown(seg.text), meta, citations).replace(/^\s*\n/, '').trimEnd()
            if (text.trim()) put(`md-${mid}-${k}`, { kind: 'markdown', text, fidelity: 'structured' })
          }
          for (const im of imgs) pushImage(im)
          replyDone(msg, finished, dilToMarkdown(source), imgs.length > 0)
          continue
        }
        const dil = isObj(meta['model_dil_v2']) ? meta['model_dil_v2'] : null
        const fallback = dil ? asStr(dil['fallbackMarkdown']) : ''
        const raw = fallback.trim() ? fallback : dilToMarkdown(source)
        const text = applyContentReferences(raw, meta, citations)
        if (text.trim()) put(`md-${mid}`, { kind: 'markdown', text, fidelity: 'structured' })
        for (const im of imgs) pushImage(im)
        // 生图调用之后，助手已给出本轮最终正文却没有图片 → 生图失败（额度不足 / 内容政策等）
        replyDone(msg, finished, text, imgs.length > 0)
        continue
      }

      if (role === 'assistant' && recipient !== 'all') {
        const code = asStr(content['text']) || asArr(content['parts']).filter((x) => typeof x === 'string').join('\n')
        const name = toolName(msg)
        if (name === 'image_gen') {
          const j = tryJson(code)
          const prompt = isObj(j) ? asStr(j['prompt']) || [asStr(j['size']), j['n'] ? `${String(j['n'])} 张` : ''].filter(Boolean).join(' · ') : code
          put(`tool-${mid}`, { kind: 'tool', name: IMAGE_TOOL, ...(prompt ? { input: prompt.slice(0, 4000) } : {}), status: 'running' })
          if (!pendingImg.includes(`tool-${mid}`)) pendingImg.push(`tool-${mid}`)
          lastImgKey = `tool-${mid}`
          imgToolText = ''
          continue
        }
        if (/^canmore\.(create|update|comment)_textdoc/.test(recipient)) {
          const j = parsePartialJson(code)
          if (recipient.startsWith('canmore.create_textdoc') && isObj(j)) {
            const { type, lang } = textdocType(asStr(j['type']))
            lastCanvasKey = `art-${mid}`
            put(lastCanvasKey, { kind: 'artifact', type, ...(lang ? { lang } : {}), title: asStr(j['name']) || '画布', source: asStr(j['content']) })
          } else if (recipient.startsWith('canmore.update_textdoc') && isObj(j)) {
            const baseId = reg?.last
            const base = baseId ? reg?.get(baseId) : undefined
            const updates = asArr(j['updates'])
            if (base) {
              lastCanvasKey = `art-${mid}`
              put(lastCanvasKey, { kind: 'artifact', type: base.type, ...(base.lang ? { lang: base.lang } : {}), title: base.title || '画布', source: applyCanvasUpdates(base.source, updates) })
            } else {
              if (finished) this.info.needsTextdocs = true
              put(`tool-${mid}`, { kind: 'tool', name: '更新画布', input: code.slice(0, 20000), status: finished ? 'done' : 'running' })
            }
          } else {
            put(`tool-${mid}`, { kind: 'tool', name: '画布批注', input: code.slice(0, 20000), status: 'done' })
          }
          continue
        }
        if (/^(web|browser|web\.run|web\.search|search)/.test(recipient) || name === 'web.run') {
          lastSearchKey = `search-${mid}`
          const q = searchQueries(code)
          put(lastSearchKey, { kind: 'search', ...(q ? { query: q } : {}), results: searchResultsFromMeta(meta) })
          continue
        }
        if (ctype === 'code' && (recipient === 'python' || recipient.startsWith('python') || asStr(content['language']) === 'python')) {
          lastPythonKey = `tool-${mid}`
          put(lastPythonKey, { kind: 'tool', name: 'python', input: code, status: 'running' })
          continue
        }
        if (code.trim()) put(`tool-${mid}`, { kind: 'tool', name, input: code.slice(0, 20000), status: 'done' })
        continue
      }

      if (role === 'tool') {
        const name = toolName(msg)
        if (ctype === 'execution_output') {
          const out = asStr(content['text'])
          const agg = isObj(meta['aggregate_result']) ? meta['aggregate_result'] : null
          const st = agg ? asStr(agg['status']) : ''
          const key = lastPythonKey || `tool-${mid}`
          const prev = getEntry(key) as Extract<LzBlock, { kind: 'tool' }> | undefined
          put(key, { kind: 'tool', name: prev?.name || 'python', ...(prev?.input ? { input: prev.input } : {}), output: out, status: st && st !== 'success' ? (st === 'running' ? 'running' : 'error') : 'done' })
          if (agg) for (const m of asArr(agg['messages'])) if (isObj(m) && asStr(m['message_type']) === 'image') pushImage(m, 'python 输出')
          continue
        }
        if (/^canmore/.test(name)) {
          const txt = asStr(content['text']) || asArr(content['parts']).filter((x) => typeof x === 'string').join('\n')
          const canvasMeta = isObj(meta['canvas']) ? meta['canvas'] : {}
          const tid = asStr(canvasMeta['textdoc_id']) || /textdoc_id:\s*'([^']+)'/.exec(txt)?.[1] || ''
          const art = lastCanvasKey ? (getEntry(lastCanvasKey) as Extract<LzBlock, { kind: 'artifact' }> | undefined) : undefined
          if (tid && art && reg) reg.set(tid, { type: art.type, ...(art.title ? { title: art.title } : {}), source: art.source, ...(art.lang ? { lang: art.lang } : {}) })
          continue
        }
        if (ctype === 'multimodal_text' || ctype === 'text') {
          let images = 0
          const genTitle = asStr(meta['image_gen_title'])
          for (const p of asArr(content['parts'])) {
            if (isObj(p) && asStr(p['content_type']) === 'image_asset_pointer') {
              pushImage(p, genTitle || undefined)
              images++
            }
          }
          if (images && (name === 'image_gen' || isAsyncImageTask(meta))) {
            genImages = true
            if (lastImgKey && textFailed.has(lastImgKey)) {
              failedImg.delete(lastImgKey)
              textFailed.delete(lastImgKey)
              pendingImg.push(lastImgKey)
            }
            for (const k of pendingImg) {
              const prev = getEntry(k)
              if (prev && prev.kind === 'tool') put(k, { ...prev, status: 'done' })
            }
            pendingImg = []
          } else if (!images && name === 'image_gen' && !isAsyncImageTask(meta)) {
            // 生图工具回的是纯文字（没有图）：记下原因；已完成的文字消息直接判失败
            const txt = asArr(content['parts']).filter((x): x is string => typeof x === 'string').join('\n').trim()
            if (txt) {
              imgToolText = txt
              if (finished && pendingImg.length) {
                const reason = imageFailReason(txt, '')
                for (const k of pendingImg) {
                  failedImg.set(k, reason)
                  textFailed.add(k)
                }
                pendingImg = []
              }
            }
          }
          const results = searchResultsFromMeta(meta)
          if (results.length && lastSearchKey) {
            const prev = getEntry(lastSearchKey) as Extract<LzBlock, { kind: 'search' }> | undefined
            const merged = [...(prev?.results ?? [])]
            for (const r of results) if (!merged.some((x) => x.url === r.url)) merged.push(r)
            put(lastSearchKey, { kind: 'search', ...(prev?.query ? { query: prev.query } : {}), results: merged })
          }
          applyContentReferences('', meta, citations)
          continue
        }
        if (ctype === 'tether_browsing_display' || ctype === 'tether_quote') {
          const url = asStr(content['url'])
          if (/^https?:\/\//.test(url) && !citations.some((x) => x.url === url)) citations.push({ url, title: asStr(content['title']) || hostOf(url) })
          continue
        }
        continue
      }
    }

    // 生图失败：置 error，原因放 output（本轮有异步任务元数据时仍等异步结果，不判失败）
    if (!asyncMeta) for (const [k, reason] of failedImg) {
      const prev = getEntry(k)
      if (prev && prev.kind === 'tool' && prev.status === 'running') put(k, { ...prev, status: 'error', output: reason })
    }
    // 外部判定（收尾等待超时）：仍在运行的生图工具一律失败
    if (this.imageFail) {
      for (const e of entries) if (e[1].kind === 'tool' && e[1].name === IMAGE_TOOL && e[1].status === 'running') e[1] = { ...e[1], status: 'error', output: this.imageFail }
    }
    // 生图：工具消息里已出现图片 → 仍在运行的生图工具块置为 done（异步任务经会话全量回填时同样适用）
    if (genImages) {
      for (const e of entries) if (e[1].kind === 'tool' && e[1].name === IMAGE_TOOL && e[1].status === 'running') e[1] = { ...e[1], status: 'done' }
    }
    const imageRunning = entries.some((e) => e[1].kind === 'tool' && e[1].name === IMAGE_TOOL && e[1].status === 'running')
    // 只有确有异步任务元数据、且还有生图没出结果时才算「异步等待中」
    const async = asyncMeta && imageRunning
    if (citations.length) put('cites', { kind: 'citations', items: citations })
    let cut = false
    if (this.ended) {
      for (const e of entries) {
        if (e[1].kind !== 'tool' || e[1].status !== 'running') continue
        if (e[1].name === IMAGE_TOOL) {
          // 异步生图交给收尾轮询；流已结束又没有异步任务 → 没有图片可等了
          if (!async) {
            cut = true
            e[1] = { ...e[1], status: 'error', output: imgToolText ? imageFailReason(imgToolText, '') : '生图未完成（流已结束，没有返回图片）' }
          }
        } else e[1] = { ...e[1], status: 'done' }
      }
    }
    this.imageCut = cut
    this.async = async
    if (model) this.info.model = model
    if (this.info.error && !entries.some((e) => e[1].kind === 'markdown')) put('err', { kind: 'error', message: this.info.error })
    this.sink.sync(entries)
    const nativeUrl = this.info.conversationId ? `${this.ctx.origin || 'https://chatgpt.com'}/c/${this.info.conversationId}` : undefined
    this.info.nativeUrl = nativeUrl
    this.sink.meta({ ...(model ? { model } : {}), ...(nativeUrl ? { nativeUrl } : {}) })
  }
}

export function isChatGptGeneration(method: string, url: string): 'new' | 'resume' | null {
  if (method !== 'POST') return null
  const path = url.replace(/^https?:\/\/[^/]+/, '')
  if (/^\/backend-api\/(f\/)?conversation\/resume(\?|$)/.test(path)) return 'resume'
  if (/^\/backend-api\/(f\/)?conversation(\?|$)/.test(path)) return 'new'
  return null
}
