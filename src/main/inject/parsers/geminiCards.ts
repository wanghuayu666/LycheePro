/**
 * Gemini 卡片（card_content）解码 → widget(card) 块的数据。
 *
 * 2026-11 实测：processSession 回传帧（base64 protobuf，每帧为该回复全量）里，正文含卡片占位
 * http://googleusercontent.com/card_content/<n>，卡片数据是 protobuf 某个字符串字段里的一段 JSON
 * （天气：current_conditions / hourly_forecasts / daily_forecasts / source_url / forecast_location …）。
 * 卡片所在字段号未确认，所以这里不写死路径，而是遍历整个回复的 protobuf 树：
 *   1. 字符串字段整体是 JSON 对象 → 卡片载荷候选；整体就是一个 card_content 地址 → 卡片序号标记；
 *   2. 自底向上：同一个子消息里同时出现「序号标记」与「载荷」时按出现顺序配对（同一张卡的数据与占位放在一起）；
 *      同一子消息里的短文字字段（标题、地点等）一并作为卡片的附加字段；
 *   3. 遍历完仍没配上序号的载荷：能认出类型的（天气）按正文里占位出现的顺序补给还没有数据的序号，认不出的丢弃
 *      （避免把无关配置 JSON 当成卡片）。
 * 正文里占位后面直接跟着 JSON（或 ```json 围栏）的情况也支持：JSON 从正文剥离，作为该卡的载荷。
 */
import type { GeminiCardData } from '@shared/types'
import { findPbWeatherViews } from './geminiWeatherView'

/* ------------------------------------------------------------------ protobuf 基础 */

export type PbField = { f: number; w: number; v: number | Uint8Array }

export function pbVarint(b: Uint8Array, i: number): [number, number] {
  let r = 0
  let mul = 1
  for (;;) {
    if (i >= b.length) throw new Error('eof')
    const c = b[i++]!
    r += (c & 0x7f) * mul
    mul *= 128
    if (c < 0x80) return [r, i]
  }
}

/** 解一层 protobuf 消息；不是合法消息返回 null */
export function pbParse(b: Uint8Array): PbField[] | null {
  const out: PbField[] = []
  let i = 0
  try {
    while (i < b.length) {
      const [k, j] = pbVarint(b, i)
      i = j
      const f = Math.floor(k / 8)
      const w = k & 7
      if (f === 0) return null
      if (w === 0) {
        const [v, j2] = pbVarint(b, i)
        i = j2
        out.push({ f, w, v })
      } else if (w === 2) {
        const [n, j2] = pbVarint(b, i)
        i = j2
        if (i + n > b.length) return null
        out.push({ f, w, v: b.subarray(i, i + n) })
        i += n
      } else if (w === 1) i += 8
      else if (w === 5) i += 4
      else return null
      if (i > b.length) return null
    }
  } catch {
    return null
  }
  return out
}

const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })
function strictUtf8(b: Uint8Array): string | null {
  try {
    return UTF8_STRICT.decode(b)
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ 卡片类型与附加字段 */

export const CARD_URL_RE = /https?:\/\/googleusercontent\.com\/card_content\/(\d+)/g
const CARD_URL_EXACT_RE = /^\s*https?:\/\/googleusercontent\.com\/card_content\/(\d+)\s*$/
const WEATHER_KEYS = ['current_conditions', 'hourly_forecasts', 'daily_forecasts']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)

/** 在对象里（最多 depth 层）找第一个出现的键 */
function findKey(v: unknown, keys: string[], depth = 3): { key: string; value: unknown } | null {
  if (!isObj(v) || depth < 0) return null
  for (const k of keys) if (k in v) return { key: k, value: v[k] }
  for (const x of Object.values(v)) {
    const hit = findKey(x, keys, depth - 1)
    if (hit) return hit
  }
  return null
}

/** 按 JSON 结构判定卡片类型 */
export function classifyCard(payload: unknown): GeminiCardData['cardType'] {
  if (findKey(payload, WEATHER_KEYS)) return 'weather'
  return 'unknown'
}

function str(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim()
  return undefined
}

/** 地点：字符串，或对象里的 name / display_name / location_name / city */
function locationText(v: unknown): string | undefined {
  const s = str(v)
  if (s) return s
  if (isObj(v)) {
    for (const k of ['display_name', 'name', 'location_name', 'formatted_address', 'city', 'title']) {
      const x = str(v[k])
      if (x) return x
    }
  }
  return undefined
}

/** 卡片标题 / 地点 / 来源等（从载荷里取，取不到的不写） */
export function cardMeta(payload: unknown): Pick<GeminiCardData, 'title' | 'location' | 'sourceUrl' | 'sourceTitle' | 'updateTime'> {
  const out: Pick<GeminiCardData, 'title' | 'location' | 'sourceUrl' | 'sourceTitle' | 'updateTime'> = {}
  const loc = findKey(payload, ['forecast_location', 'location', 'location_name'])
  const location = loc ? locationText(loc.value) : undefined
  if (location) out.location = location
  const title = str(findKey(payload, ['title', 'header_title', 'card_title'])?.value)
  if (title) out.title = title
  else if (location) out.title = location
  const su = str(findKey(payload, ['source_url'])?.value)
  if (su) out.sourceUrl = su
  const st = str(findKey(payload, ['source_title'])?.value)
  if (st) out.sourceTitle = st
  const ut = findKey(payload, ['update_time'])?.value
  const uts = str(ut) ?? (typeof ut === 'number' ? String(ut) : undefined)
  if (uts) out.updateTime = uts
  return out
}

/** 由序号与载荷组装卡片数据 */
export function makeCard(index: number, payload: unknown, fields?: Record<string, string>): GeminiCardData {
  const d: GeminiCardData = { cardType: classifyCard(payload), index, payload, ...cardMeta(payload) }
  if (fields && Object.keys(fields).length) {
    d.fields = fields
    // 载荷里没有标题时，用同一子消息里的第一个短文字字段
    if (!d.title) {
      const first = Object.values(fields)[0]
      if (first) d.title = first
    }
  }
  return d
}

/* ------------------------------------------------------------------ protobuf 树里找卡片 */

interface Cand {
  payload: unknown
  key: string
}
interface WalkOut {
  cards: { index: number; payload: unknown; fields: Record<string, string> }[]
  freeJson: Cand[]
  freeIdx: number[]
}

const MAX_DEPTH = 24

/** 短文字字段（标题 / 地点之类）：一行、可打印、不是网址 / JSON */
function isMetaText(s: string): boolean {
  const t = s.trim()
  if (!t || t.length > 120 || /[\n\r]/.test(t)) return false
  if (/^https?:\/\//.test(t) || /^[[{]/.test(t)) return false
  if (/^(c|r|rc)_[0-9a-f]+$/i.test(t)) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f\ufffd]/.test(t)) return false
  return /[\p{L}]/u.test(t)
}

function walk(b: Uint8Array, depth: number): WalkOut {
  const out: WalkOut = { cards: [], freeJson: [], freeIdx: [] }
  const fields = pbParse(b)
  if (!fields) return out
  const metas: Record<string, string> = {}
  for (const fd of fields) {
    if (!(fd.v instanceof Uint8Array) || fd.v.length === 0) continue
    const s = strictUtf8(fd.v)
    if (s !== null) {
      const um = CARD_URL_EXACT_RE.exec(s)
      if (um) {
        out.freeIdx.push(Number(um[1]))
        continue
      }
      const t = s.trim()
      if (t.length >= 2 && t[0] === '{' && t[t.length - 1] === '}') {
        try {
          const j = JSON.parse(t) as unknown
          if (isObj(j)) {
            out.freeJson.push({ payload: j, key: JSON.stringify(j) })
            continue
          }
        } catch {
          /* 不是 JSON：继续当子消息试 */
        }
      }
      if (isMetaText(s) && !(`f${fd.f}` in metas)) {
        // 短文字也可能恰好能解成子消息，这里两种都记：先当文字
        metas[`f${fd.f}`] = s.trim()
      }
    }
    if (depth < MAX_DEPTH) {
      const sub = walk(fd.v, depth + 1)
      out.cards.push(...sub.cards)
      out.freeJson.push(...sub.freeJson)
      out.freeIdx.push(...sub.freeIdx)
    }
  }
  // 本层同时有序号与载荷：按顺序配对
  while (out.freeIdx.length && out.freeJson.length) {
    const index = out.freeIdx.shift()!
    const c = out.freeJson.shift()!
    out.cards.push({ index, payload: c.payload, fields: { ...metas } })
  }
  return out
}

/**
 * 从回复（或任意子树）的 protobuf 里找卡片。
 * placeholderOrder：正文里卡片占位出现的顺序（用来安置没配上序号、但能认出类型的载荷）。
 */
export function findPbCards(resp: Uint8Array, placeholderOrder: number[]): GeminiCardData[] {
  const w = walk(resp, 0)
  const byIndex = new Map<number, GeminiCardData>()
  const usedKeys = new Set<string>()
  for (const c of w.cards) {
    if (byIndex.has(c.index)) continue
    byIndex.set(c.index, makeCard(c.index, c.payload, c.fields))
    usedKeys.add(JSON.stringify(c.payload))
  }
  const free = placeholderOrder.filter((i, k) => placeholderOrder.indexOf(i) === k && !byIndex.has(i))
  for (const c of w.freeJson) {
    if (usedKeys.has(c.key) || classifyCard(c.payload) === 'unknown') continue
    usedKeys.add(c.key)
    const index = free.length ? free.shift()! : nextIndex(byIndex)
    byIndex.set(index, makeCard(index, c.payload))
  }
  // 天气卡的显示数据（与卡片地址同在一个消息里，见 geminiWeatherView.ts）
  if (byIndex.size) {
    const views = findPbWeatherViews(resp)
    for (const [i, v] of views) {
      const c = byIndex.get(i)
      if (c) c.view = v
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

function nextIndex(m: Map<number, unknown>): number {
  let i = 0
  while (m.has(i)) i++
  return i
}

/** 正文里卡片占位的序号（按出现顺序，去重） */
export function cardIndexesInText(text: string): number[] {
  const out: number[] = []
  CARD_URL_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CARD_URL_RE.exec(text))) {
    const n = Number(m[1])
    if (!out.includes(n)) out.push(n)
  }
  return out
}

/* ------------------------------------------------------------------ 正文切段 */

export type CardSegment = { t: 'md'; text: string } | { t: 'card'; index: number; payload?: unknown; complete: boolean }

/** s 从 0 开始的一个完整 JSON 对象的结束位置（不含）；没写完返回 -1，不是对象返回 -2 */
function jsonObjectEnd(s: string): number {
  if (s[0] !== '{') return -2
  let depth = 0
  let inStr = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (inStr) {
      if (c === '\\') i++
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/**
 * 占位之后紧跟的 JSON 载荷（可带 ```json 围栏）。
 * 返回 consumed = 从 rest 开头吃掉的长度；pending = 流式中 JSON 还没写完（调用方应隐藏剩余部分）。
 */
function trailingJson(rest: string): { payload?: unknown; consumed: number; pending: boolean } {
  const lead = /^[ \t]*\n?[ \t]*/.exec(rest)![0]
  let body = rest.slice(lead.length)
  let fenceOpen = ''
  const fm = /^(`{3,})(?:json)?[ \t]*\n/.exec(body)
  if (fm) {
    fenceOpen = fm[1]!
    body = body.slice(fm[0].length)
  } else if (/^`{1,3}(j(s(on?)?)?)?$/.test(body) && body.length > 0) {
    // 围栏开头还没写完
    return { consumed: 0, pending: true }
  }
  const bodyStart = lead.length + (fm ? fm[0].length : 0)
  const end = jsonObjectEnd(body)
  if (end === -2) return { consumed: 0, pending: !!fenceOpen && body.length === 0 }
  if (end === -1) return { consumed: 0, pending: true }
  let payload: unknown
  try {
    payload = JSON.parse(body.slice(0, end))
  } catch {
    return { consumed: 0, pending: false }
  }
  if (!isObj(payload)) return { consumed: 0, pending: false }
  let consumed = bodyStart + end
  if (fenceOpen) {
    const close = new RegExp(`^[ \\t]*\\n?${fenceOpen}[ \\t]*(\\n|$)`).exec(rest.slice(consumed))
    if (close) consumed += close[0].length
    else if (!/\n/.test(rest.slice(consumed))) return { consumed: 0, pending: true }
  }
  return { payload, consumed, pending: false }
}

/** 流式中正文末尾写了一半的 googleusercontent 占位 */
const PARTIAL_PLACEHOLDER_RE = /https?:\/\/googleusercontent\.com\/[a-z_]*\/?[\w-]*$/

/**
 * 文字段按卡片占位切开：占位从正文去掉，原位产出卡片段；占位后紧跟的 JSON 作为该卡载荷一起剥离。
 * ended=false 时：末尾没写完的 JSON 先隐藏，末尾写了一半的占位地址也先隐藏。
 */
export function splitCardSegments(text: string, ended: boolean): CardSegment[] {
  const out: CardSegment[] = []
  const pushMd = (s: string): void => {
    if (s) out.push({ t: 'md', text: s })
  }
  let last = 0
  const re = new RegExp(CARD_URL_RE.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    // 末尾的占位可能还没写完序号（card_content/1 → card_content/12）：流式中等下一帧
    if (!ended && m.index + m[0].length === text.length) {
      pushMd(text.slice(last, m.index))
      return out
    }
    pushMd(text.slice(last, m.index))
    const index = Number(m[1])
    const after = m.index + m[0].length
    const tj = trailingJson(text.slice(after))
    if (tj.pending && !ended) {
      out.push({ t: 'card', index, complete: false })
      return out
    }
    out.push(tj.payload !== undefined ? { t: 'card', index, payload: tj.payload, complete: true } : { t: 'card', index, complete: true })
    last = after + tj.consumed
    re.lastIndex = last
  }
  let rest = text.slice(last)
  if (!ended) rest = rest.replace(PARTIAL_PLACEHOLDER_RE, '')
  pushMd(rest)
  return out
}
