/**
 * Gemini 网页流（XHR POST …/assistant.lamda.BardFrontendService/StreamGenerate）→ LzBlock。
 *
 * 响应：`)]}'` 后跟若干「长度行 + JSON 行」，JSON 行形如 [["wrb.fr",null,"<inner json 字符串>"]]。
 * inner：
 *   [1] = [conversationId "c_…", responseId "r_…"]
 *   [4] = 候选列表；cand[0]=rcid，cand[1][0]=累计正文（Markdown），cand[37][0][0]=思考（累计）
 *   cand[12][7][0] = 生成图片列表（img[0][3][3] 为 URL，img[3][6] 等为说明）；cand[12][1] = 网页图片（img[0][0][0] URL）
 * 正文中的 http://googleusercontent.com/image_generation_content/N 等是组件占位符，替换掉，组件由 L2 DOM 复核补齐。
 * 正文里的组件标记 <XxxWidget …>…</XxxWidget>（TemplateWidget / GenerateWidget 及以后的同类）从正文剥离，
 * 在原位置产出 widget(app) 块（正文被切成前后两段）；组件的完整文档由页面捕获后补进这个块。<Image …/> 仍走图片逻辑。
 * 卡片：正文里的 http://googleusercontent.com/card_content/N 占位在原位置产出 widget(card) 块（id cd-N），
 *   数据来自新通道 protobuf 里的卡片 JSON（geminiChannelUpdate 放进 cand[99]，见 geminiCards.ts），或正文占位后紧跟的 JSON。
 * 出错时：[["wrb.fr",null,null,null,null,[code]]]。
 */
import type { GeminiCardData, LzCitation } from '@shared/types'
import { asArr, asStr, BlockSink, holdBackPartial, hostOf, LineFramer, tryJson, type BlockBody, type ParserCtx, type ParserInfo, type StreamParser } from './common'
import { cardIndexesInText, findPbCards, makeCard, pbParse, splitCardSegments } from './geminiCards'

/** 新通道解码后卡片数据在候选里的位置（荔枝自用的扩展位，旧格式没有这个下标） */
const CARDS_SLOT = 99

const PLACEHOLDER_RE = /https?:\/\/googleusercontent\.com\/[a-z_]+\/[\w-]+\s*/g
const PLACEHOLDER_PREFIXES = ['http://googleusercontent.com/', 'https://googleusercontent.com/']

/* ------------------------------------------------------------------ 组件标记 */

/** 完整的组件标记：<XxxWidget 属性…>内容</XxxWidget> */
const WIDGET_TAG_RE = /<([A-Z]\w*Widget)\b([^>]*)>([\s\S]*?)<\/\1\s*>/g
/** 图片标记（图片本身走生成图片列表） */
const IMAGE_TAG_RE = /<Image\b[^>]*\/?>/g
/** 流式中还没闭合的组件标记（开始标签可能还没写完） */
const OPEN_WIDGET_RE = /<([A-Z]\w*Widget)\b([^>]*)(>?)([\s\S]*)$/
/** 流式中还没写完的图片标记 */
const OPEN_IMAGE_RE = /<Image\b[^>]*$/
/** 末尾可能是组件 / 图片标记的开头（<、<T、<Templ…）：先不显示 */
const TAG_HEAD_RE = /<(?:[A-Z][A-Za-z]{0,40})?$/

export interface GeminiWidgetData {
  tag: string
  templateName?: string
  placeholderId?: string
  title?: string
  type?: string
  height?: number
  spec?: unknown
}

export type GeminiSegment = { t: 'md'; text: string } | { t: 'widget'; data: GeminiWidgetData; closed: boolean }

/** 解析标签属性（只取写完整的 key="value"） */
export function parseTagAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out[m[1]!] = decodeEntities(m[2] ?? m[3] ?? '')
  return out
}

function decodeEntities(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/** 标记内容 → 数据：```json 围栏 / 纯 JSON 解析成对象，否则保留原文 */
export function widgetSpec(body: string): unknown {
  const t = body.trim()
  if (!t) return undefined
  const fence = /^(`{3,}|~{3,})[\w-]*[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(t)
  const inner = (fence ? fence[2]! : t).trim()
  if (/^[[{]/.test(inner)) {
    try {
      return JSON.parse(inner)
    } catch {
      /* 不是完整 JSON：保留原文 */
    }
  }
  return t
}

function widgetData(tag: string, attrs: Record<string, string>, body: string | null): GeminiWidgetData {
  const d: GeminiWidgetData = { tag }
  const templateName = attrs['templateName'] || attrs['template_name']
  const placeholderId = attrs['component_placeholder_id'] || attrs['placeholder_id']
  const title = attrs['header_title'] || attrs['title']
  if (templateName) d.templateName = templateName
  if (placeholderId) d.placeholderId = placeholderId
  if (title) d.title = title
  if (attrs['type']) d.type = attrs['type']
  const h = parseFloat(attrs['height'] || '')
  if (Number.isFinite(h) && h > 0) d.height = h
  if (body !== null) {
    const spec = widgetSpec(body)
    if (spec !== undefined) d.spec = spec
    if (!d.title && spec && typeof spec === 'object' && !Array.isArray(spec) && typeof (spec as Record<string, unknown>)['title'] === 'string') d.title = (spec as Record<string, string>)['title']
  }
  return d
}

/**
 * 正文 → 文字段 / 组件段（保持顺序）。ended=false 时：未闭合的组件标记从开始处起全部隐藏并产出未完成组件段，
 * 末尾疑似标记开头的几个字符先不显示。图片标记直接去掉。
 */
export function splitGeminiWidgets(text: string, ended: boolean): GeminiSegment[] {
  const out: GeminiSegment[] = []
  const pushMd = (s: string): void => {
    const t = s.replace(IMAGE_TAG_RE, '')
    if (t) out.push({ t: 'md', text: t })
  }
  let last = 0
  let scan = 0
  WIDGET_TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = WIDGET_TAG_RE.exec(text))) {
    scan = m.index + m[0].length
    const attrs = parseTagAttrs(m[2]!)
    if (!isComponentTag(m[1]!, attrs) || inCodeFence(text, m.index)) continue // 代码块里写的标签 / 普通文字：保留原文
    pushMd(text.slice(last, m.index))
    out.push({ t: 'widget', data: widgetData(m[1]!, attrs, m[3]!), closed: true })
    last = scan
  }
  const open = OPEN_WIDGET_RE.exec(text.slice(scan))
  if (open && !inCodeFence(text, scan + open.index)) {
    const at = scan + open.index
    const attrs = parseTagAttrs(open[2]!)
    if (isComponentTag(open[1]!, attrs)) {
      pushMd(text.slice(last, at))
      // 未闭合：流式中是正在写的组件；流已结束仍未闭合也按组件处理（不把标记原文露给用户）
      out.push({ t: 'widget', data: widgetData(open[1]!, attrs, open[3] ? open[4]! : null), closed: false })
      return out
    }
    if (!ended) {
      // 还看不出是不是组件（属性没写完）：先不显示
      pushMd(text.slice(last, at))
      return out
    }
  }
  let rest = text.slice(last)
  if (!ended) rest = rest.replace(OPEN_IMAGE_RE, '').replace(TAG_HEAD_RE, '')
  pushMd(rest)
  return out
}

/** 已知的组件标记，或带平台组件占位 id 的 …Widget 标记 */
const KNOWN_WIDGET_TAGS = new Set(['TemplateWidget', 'GenerateWidget'])
function isComponentTag(tag: string, attrs: Record<string, string>): boolean {
  return KNOWN_WIDGET_TAGS.has(tag) || 'component_placeholder_id' in attrs
}

/** idx 处是否在 Markdown 代码围栏内 */
function inCodeFence(text: string, idx: number): boolean {
  const before = text.slice(0, idx)
  return ((before.match(/^[ \t]*(```|~~~)/gm) || []).length & 1) === 1
}

interface GImage {
  url: string
  alt?: string
  generated: boolean
}

const dig = (v: unknown, ...path: number[]): unknown => {
  let cur = v
  for (const p of path) {
    if (!Array.isArray(cur)) return undefined
    cur = cur[p]
  }
  return cur
}

export class GeminiParser implements StreamParser {
  readonly platform = 'gemini' as const
  readonly sink: BlockSink
  readonly info: ParserInfo = {}
  private framer = new LineFramer()
  private text = ''
  private thinking = ''
  private images: GImage[] = []
  private sources: LzCitation[] = []
  /** 卡片数据（按占位序号；每帧全量，新的覆盖旧的） */
  private cards = new Map<number, GeminiCardData>()
  private ended = false

  constructor(private ctx: ParserCtx) {
    this.sink = new BlockSink(ctx.prefix)
  }

  feed(chunk: string): void {
    for (const l of this.framer.push(chunk)) this.line(l)
    this.render()
  }

  end(): void {
    for (const l of this.framer.flush()) this.line(l)
    this.ended = true
    this.render()
  }

  pendingAsync(): boolean {
    return false
  }

  private line(raw: string): void {
    const t = raw.trim()
    if (!t.startsWith('[')) return
    const arr = tryJson(t)
    if (!Array.isArray(arr)) return
    for (const item of arr) {
      if (!Array.isArray(item) || item[0] !== 'wrb.fr') continue
      if (typeof item[2] !== 'string') {
        const code = dig(item, 5, 0)
        if (typeof code === 'number') {
          this.info.error = `Gemini 生成失败（代码 ${code}）`
          if (code === 1037 || code === 1060) this.info.quota = { text: 'Gemini 用量已达上限' }
        }
        continue
      }
      const inner = tryJson(item[2])
      if (Array.isArray(inner)) this.inner(inner)
    }
  }

  private inner(inner: unknown[]): void {
    const cid = asStr(dig(inner, 1, 0))
    if (cid) {
      this.info.conversationId = cid
      this.info.nativeUrl = `${this.ctx.origin || 'https://gemini.google.com'}/app/${cid.replace(/^c_/, '')}`
    }
    const cand = dig(inner, 4, 0)
    if (!Array.isArray(cand)) return
    const ans = dig(cand, 1, 0)
    if (typeof ans === 'string' && ans.length >= this.text.length * 0.5) this.text = ans
    const th = dig(cand, 37, 0, 0)
    if (typeof th === 'string' && th.length >= this.thinking.length) this.thinking = th
    // 生成图片：每帧给的是当前完整列表（地址会从临时地址换成正式地址），以最新一帧为准
    const gen: { url: string; generated: boolean; alt?: string }[] = []
    for (const img of asArr(dig(cand, 12, 7, 0))) {
      const url = asStr(dig(img, 0, 3, 3))
      if (/^https?:/.test(url) && !gen.some((x) => x.url === url)) {
        const alt = asStr(dig(img, 3, 6)) || asStr(dig(img, 3, 5, 0)) || undefined
        gen.push({ url, generated: true, ...(alt ? { alt } : {}) })
      }
    }
    if (gen.length) this.images = [...gen, ...this.images.filter((x) => !x.generated)]
    // 网页图片
    for (const img of asArr(dig(cand, 12, 1))) {
      const url = asStr(dig(img, 0, 0, 0))
      if (/^https?:/.test(url) && !this.images.some((x) => x.url === url)) {
        const alt = asStr(dig(img, 0, 4)) || undefined
        this.images.push({ url, generated: false, ...(alt ? { alt } : {}) })
      }
    }
    // 卡片（新通道解码时放在 cand[99]，见 geminiChannelUpdate）
    for (const c of asArr(dig(cand, CARDS_SLOT))) {
      if (c && typeof c === 'object' && typeof (c as GeminiCardData).index === 'number') this.cards.set((c as GeminiCardData).index, c as GeminiCardData)
    }
    // 来源（结构不稳定：尽力在候选里找 [url, title] 形态）
    this.collectSources(dig(cand, 2))
  }

  private collectSources(v: unknown, depth = 0): void {
    if (depth > 6 || !Array.isArray(v)) return
    if (typeof v[0] === 'string' && /^https?:\/\//.test(v[0]) && !/googleusercontent|gstatic/.test(v[0])) {
      const url = v[0]
      const title = v.find((x, i) => i > 0 && typeof x === 'string' && x.length > 3 && !/^https?:/.test(x))
      if (!this.sources.some((s) => s.url === url)) this.sources.push({ url, title: typeof title === 'string' ? title : hostOf(url) })
      return
    }
    for (const x of v) this.collectSources(x, depth + 1)
  }

  /** 卡片块：protobuf 里的卡片数据优先，其次正文占位后紧跟的 JSON；都没有时先出空卡（partial），由页面 DOM 复核补齐 */
  private cardEntry(index: number, textPayload: unknown, complete: boolean): [string, BlockBody] {
    const pb = this.cards.get(index)
    const data: GeminiCardData = pb ?? (textPayload !== undefined ? makeCard(index, textPayload) : { cardType: 'unknown', index })
    const partial = data.payload === undefined || !complete
    return [`cd-${index}`, { kind: 'widget', platform: 'gemini', widget: 'card', data, ...(partial ? { partial: true } : {}) }]
  }

  private render(): void {
    const entries: [string, BlockBody][] = []
    if (this.thinking) entries.push(['th', { kind: 'thinking', text: this.thinking }])
    // 正文按组件标记切段：文字段依次为 md、md-1、md-2…（第一段 id 与旧版一致），组件段为 wg-0、wg-1…
    const segs = splitGeminiWidgets(this.text, this.ended)
    let mdN = 0
    let wgN = 0
    let text = ''
    const placed = new Set<number>()
    const pushMd = (t: string): void => {
      text += t
      if (!t.trim()) return
      entries.push([mdN === 0 ? 'md' : `md-${mdN}`, { kind: 'markdown', text: t, fidelity: 'structured' }])
      mdN++
    }
    segs.forEach((sg, i) => {
      if (sg.t === 'widget') {
        entries.push([`wg-${wgN++}`, { kind: 'widget', platform: 'gemini', widget: 'app', data: sg.data, partial: true }])
        return
      }
      const isLast = i === segs.length - 1
      // 文字段再按卡片占位切开：卡片块放在占位原来的位置
      const parts = splitCardSegments(sg.text, this.ended || !isLast)
      parts.forEach((pt, k) => {
        if (pt.t === 'card') {
          if (placed.has(pt.index)) return
          placed.add(pt.index)
          entries.push(this.cardEntry(pt.index, pt.payload, pt.complete))
          return
        }
        let t = pt.text.replace(PLACEHOLDER_RE, '')
        if (!this.ended && isLast && k === parts.length - 1) t = holdBackPartial(t, PLACEHOLDER_PREFIXES)
        pushMd(t)
      })
    })
    // 有数据但正文里没有占位的卡片：本轮结束后放在正文末尾
    if (this.ended) for (const idx of [...this.cards.keys()].sort((a, b) => a - b)) if (!placed.has(idx)) entries.push(this.cardEntry(idx, undefined, true))
    this.images.forEach((im, i) => {
      entries.push([`img-${i}`, { kind: 'image', asset: { url: '', mime: 'image/png', state: 'pending', sourceId: im.url }, ...(im.alt ? { alt: im.alt } : {}) }])
    })
    if (this.sources.length) entries.push(['cites', { kind: 'citations', items: this.sources.slice(0, 40) }])
    if (this.info.error && !text.trim()) entries.push(['err', { kind: 'error', message: this.info.error }])
    this.sink.sync(entries)
    if (this.info.nativeUrl) this.sink.meta({ nativeUrl: this.info.nativeUrl })
  }
}

export function isGeminiGeneration(method: string, url: string): boolean {
  return method === 'POST' && /\/StreamGenerate(\?|$)/.test(url)
}

/* ------------------------------------------------------------------ 2026-11 新通道（WebChannel） */
/*
 * Gemini 2026-11 起不再走 StreamGenerate：生成结果从 geminiweb-pa.clients6.google.com/v1/processSession 的
 * 长连接 GET（RID=rpc&TYPE=xmlhttp，WebChannel 回传通道）推送。回传格式：「长度\n[[序号,["base64 protobuf"]]]」反复出现，
 * 一个长连接跨多轮。protobuf 结构与旧 JSON 一一对应（字段号 = 旧下标 + 1）：
 *   .2.7.1.1           完成标记（1 = 本轮结束）
 *   .2.7.1.4.4         回复（旧 inner）：.2.1 会话 id c_…、.2.2 回复 id r_…
 *   .2.7.1.4.4.5       候选（旧 cand）：.1 rcid、.2.1 累计正文 Markdown
 * 这里把它转回旧格式的一行 [["wrb.fr",null,"<inner json>"]]，交给 GeminiParser，其余逻辑不变。
 */

export function isGeminiChannel(method: string, url: string): boolean {
  return method === 'GET' && /\/v1\/processSession\?/.test(url) && /[?&]TYPE=xmlhttp(&|$)/.test(url) && /[?&]RID=rpc(&|$)/.test(url)
}

/** 按字段号路径取第一个出现的值 */
function pbGet(b: Uint8Array, path: number[]): number | Uint8Array | undefined {
  let cur: Uint8Array = b
  for (let k = 0; k < path.length; k++) {
    const fields = pbParse(cur)
    if (!fields) return undefined
    const hit = fields.find((x) => x.f === path[k])
    if (!hit) return undefined
    if (k === path.length - 1) return hit.v
    if (!(hit.v instanceof Uint8Array)) return undefined
    cur = hit.v
  }
  return undefined
}

const UTF8 = new TextDecoder('utf-8')
function pbStr(b: Uint8Array, path: number[]): string {
  const v = pbGet(b, path)
  return v instanceof Uint8Array ? UTF8.decode(v) : ''
}

function b64bytes(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export interface GeminiChannelUpdate {
  responseId: string
  conversationId: string
  done: boolean
  /** 转回旧格式的一行（交给 GeminiParser.feed） */
  line: string
}

/** 解一帧里的一个 base64 protobuf；不是回复内容返回 null */
export function geminiChannelUpdate(b64: string): GeminiChannelUpdate | null {
  let b: Uint8Array
  try {
    b = b64bytes(b64)
  } catch {
    return null
  }
  const env = pbGet(b, [2, 7, 1])
  if (!(env instanceof Uint8Array)) return null
  const resp = pbGet(env, [4, 4])
  if (!(resp instanceof Uint8Array)) return null
  const cand = pbGet(resp, [5])
  if (!(cand instanceof Uint8Array)) return null
  const conversationId = pbStr(resp, [2, 1])
  const responseId = pbStr(resp, [2, 2]) || pbStr(env, [2, 1])
  if (!responseId) return null
  const rcid = pbStr(cand, [1])
  let text = pbStr(cand, [2, 1])
  // 出图回合偶尔整段正文连写两遍（同一句首尾相接），折回一遍
  const t0 = text.trimEnd()
  if (t0.length >= 20 && t0.length % 2 === 0 && t0.slice(0, t0.length / 2) === t0.slice(t0.length / 2)) text = t0.slice(0, t0.length / 2) + text.slice(t0.length)
  const doneV = pbGet(env, [1])
  // 生成图片：候选 .13.8 下重复的 .1，地址在 .1.4.4（对应旧格式 cand[12][7][0][i][0][3][3]）
  const gen: unknown[] = []
  const g8 = pbGet(cand, [13, 8])
  if (g8 instanceof Uint8Array) {
    for (const f of pbParse(g8) ?? []) {
      if (f.f !== 1 || !(f.v instanceof Uint8Array)) continue
      const url = pbStr(f.v, [1, 4, 4])
      if (/^https:\/\//.test(url)) gen.push([[null, null, null, [null, null, null, url]]])
    }
  }
  const c: unknown[] = [rcid, [text]]
  if (gen.length) c[12] = [null, null, null, null, null, null, null, [gen]]
  // 卡片：遍历整个回复找卡片 JSON（字段号未确认，见 geminiCards.ts）
  const cards = findPbCards(resp, cardIndexesInText(text))
  if (cards.length) c[CARDS_SLOT] = cards
  const inner = [null, [conversationId, responseId], null, null, [c]]
  return { responseId, conversationId, done: doneV === 1, line: `${JSON.stringify([['wrb.fr', null, JSON.stringify(inner)]])}\n` }
}

/** WebChannel 回传通道的增量分帧：「长度\n内容」反复出现 */
export class GeminiChannelFramer {
  private buf = ''
  push(chunk: string): string[] {
    this.buf += chunk
    const out: string[] = []
    for (;;) {
      const m = /^\s*(\d+)\n/.exec(this.buf)
      if (!m) break
      const n = Number(m[1])
      const start = m[0].length
      if (this.buf.length < start + n) break
      out.push(this.buf.slice(start, start + n))
      this.buf = this.buf.slice(start + n)
    }
    if (this.buf.length > 4_000_000) this.buf = ''
    return out
  }
}

/** 一帧 JSON 里所有 base64 载荷 */
export function geminiChannelPayloads(frame: string): string[] {
  let j: unknown
  try {
    j = JSON.parse(frame)
  } catch {
    return []
  }
  const out: string[] = []
  if (!Array.isArray(j)) return out
  for (const item of j) {
    const arr = Array.isArray(item) ? item[1] : null
    if (Array.isArray(arr) && typeof arr[0] === 'string' && arr[0] !== 'noop' && arr[0].length > 8) out.push(arr[0])
  }
  return out
}
