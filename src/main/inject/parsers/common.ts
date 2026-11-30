/**
 * 解析器公共件（纯函数 / 纯类，无 DOM、无 Node 依赖；页面注入脚本与 vitest 共用）。
 *
 * - BlockSink：解析器每次「全量渲染」出期望的块序列，sink 与上一次比较后产出最小 LzDelta：
 *   文本类块（主文本字段见 engine/core/apply 的 textKeyOf）前缀不变时发 append，否则 upsert。
 * - LineFramer：按行切分网络流（SSE / NDJSON / Gemini 长度前缀分块都是一行一帧）。
 * - parsePartialJson：流式 JSON（Claude input_json_delta、ChatGPT canmore）中途也能取出已到达的字段。
 */
import type { LzBlock, LzDelta, Platform } from '@shared/types'
import { assetOf, textKeyOf } from '../../../engine/core/apply'

export type Json = Record<string, unknown>
export const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
export const asStr = (v: unknown): string => (typeof v === 'string' ? v : '')
export const asNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** 去掉 id 的块（解析器只给 key，id 由 sink 生成） */
export type BlockBody = LzBlock extends infer B ? (B extends { id: string } ? Omit<B, 'id'> : never) : never

/** 页面需要替主进程解析 / 下载的资源 */
export interface AssetNeed {
  blockId: string
  /** 平台原始标识：https URL、file-service:// / sediment:// 指针、blob:、data: */
  sourceId: string
  mime?: string
  name?: string
}

/** 块的主文本字段：append 增量作用于它（与引擎增量应用同一份定义） */
const primaryField = textKeyOf

function stripPrimary(b: LzBlock): string {
  const f = primaryField(b.kind)
  if (!f) return JSON.stringify(b)
  const { [f]: _omit, ...rest } = b as unknown as Json
  return JSON.stringify(rest)
}

const blockAsset = assetOf

export class BlockSink {
  private order: string[] = []
  private cur = new Map<string, LzBlock>()
  private out: LzDelta[] = []
  private needs: AssetNeed[] = []
  private needSeen = new Set<string>()
  private metaSent: { model?: string; nativeUrl?: string } = {}

  constructor(readonly prefix: string) {}

  idOf(key: string): string {
    return `${this.prefix}-${key.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 120)}`
  }

  has(key: string): boolean {
    return this.cur.has(key)
  }

  get(key: string): LzBlock | undefined {
    return this.cur.get(key)
  }

  /** 写入一个块（与上次比较后产出 append / upsert / 无变化） */
  put(key: string, body: BlockBody): void {
    const id = this.idOf(key)
    const next = { ...(body as object), id } as LzBlock
    const prev = this.cur.get(key)
    if (!prev) {
      this.order.push(key)
      this.cur.set(key, next)
      this.out.push({ op: 'upsert', block: next })
      this.trackNeed(next)
      return
    }
    const f = primaryField(next.kind)
    if (f && prev.kind === next.kind) {
      const pv = asStr((prev as unknown as Json)[f])
      const nv = asStr((next as unknown as Json)[f])
      if (stripPrimary(prev) === stripPrimary(next)) {
        if (pv === nv) return
        if (nv.length > pv.length && nv.startsWith(pv)) {
          this.cur.set(key, next)
          this.out.push({ op: 'append', id, text: nv.slice(pv.length) })
          return
        }
      }
    } else if (JSON.stringify(prev) === JSON.stringify(next)) return
    this.cur.set(key, next)
    this.out.push({ op: 'upsert', block: next })
    this.trackNeed(next)
  }

  remove(key: string): void {
    if (!this.cur.has(key)) return
    this.cur.delete(key)
    this.order = this.order.filter((k) => k !== key)
    this.out.push({ op: 'remove', id: this.idOf(key) })
  }

  /** 全量同步：写入 entries 中的每个块，删掉本次没有出现的块 */
  sync(entries: [string, BlockBody][]): void {
    const keep = new Set<string>()
    for (const [k, b] of entries) {
      keep.add(k)
      this.put(k, b)
    }
    for (const k of [...this.order]) if (!keep.has(k)) this.remove(k)
  }

  meta(m: { model?: string; nativeUrl?: string }): void {
    const d: { op: 'meta'; model?: string; nativeUrl?: string } = { op: 'meta' }
    if (m.model && m.model !== this.metaSent.model) d.model = this.metaSent.model = m.model
    if (m.nativeUrl && m.nativeUrl !== this.metaSent.nativeUrl) d.nativeUrl = this.metaSent.nativeUrl = m.nativeUrl
    if (d.model || d.nativeUrl) this.out.push(d)
  }

  drain(): LzDelta[] {
    const o = this.out
    this.out = []
    return o
  }

  /** 本轮自上次调用以来新出现的待解析资源 */
  drainNeeds(): AssetNeed[] {
    const n = this.needs
    this.needs = []
    return n
  }

  blocks(): LzBlock[] {
    return this.order.map((k) => this.cur.get(k)!).filter(Boolean)
  }

  private trackNeed(b: LzBlock): void {
    const a = blockAsset(b)
    if (!a || a.state !== 'pending' || !a.sourceId) return
    const k = `${b.id}|${a.sourceId}`
    if (this.needSeen.has(k)) return
    this.needSeen.add(k)
    this.needs.push({ blockId: b.id, sourceId: a.sourceId, mime: a.mime, ...(a.name ? { name: a.name } : {}) })
  }
}

/* ------------------------------------------------------------------ 行切分 */

export class LineFramer {
  private buf = ''
  /** 返回本块里所有完整的行（去掉 \r） */
  push(chunk: string): string[] {
    this.buf += chunk
    const idx = this.buf.lastIndexOf('\n')
    if (idx < 0) return []
    const head = this.buf.slice(0, idx)
    this.buf = this.buf.slice(idx + 1)
    return head.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l))
  }
  flush(): string[] {
    const b = this.buf
    this.buf = ''
    return b.trim() ? [b.replace(/\r$/, '')] : []
  }
}

/** SSE：逐行 → {event, data}；每条 data 行立即派发（这些平台都是一行一个 JSON） */
export class SseReader {
  private framer = new LineFramer()
  private event = ''
  constructor(private onData: (data: string, event: string) => void) {}
  push(chunk: string): void {
    for (const l of this.framer.push(chunk)) this.line(l)
  }
  end(): void {
    for (const l of this.framer.flush()) this.line(l)
  }
  private line(line: string): void {
    if (!line) {
      this.event = ''
      return
    }
    if (line.startsWith(':')) return
    if (line.startsWith('event:')) {
      this.event = line.slice(6).trim()
      return
    }
    if (line.startsWith('data:')) {
      const d = line.slice(5).replace(/^ /, '')
      this.onData(d, this.event)
      return
    }
    // 非标准：裸 JSON 行（部分平台）
    const t = line.trim()
    if (t.startsWith('{') || t.startsWith('[')) this.onData(t, this.event)
  }
}

export function tryJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return undefined
  }
}

/* ------------------------------------------------------------------ 流式 JSON */

/**
 * 解析可能被截断的 JSON：补齐未闭合的字符串 / 数组 / 对象，丢弃不完整的键值。
 * 用于从 {"content":"<正在流式输出…" 这样的前缀中尽早取出字段。
 */
export function parsePartialJson(src: string): unknown {
  const s = src.trim()
  if (!s) return undefined
  const full = tryJson(s)
  if (full !== undefined) return full
  const stack: string[] = []
  let inStr = false
  let esc = false
  // 记录最后一个「安全截断点」（值完整结束的位置）
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') stack.push('}')
    else if (c === '[') stack.push(']')
    else if (c === '}' || c === ']') stack.pop()
  }
  let body = s
  if (inStr) {
    // 去掉不完整的转义 / \u 序列
    body = body.replace(/\\u[0-9a-fA-F]{0,3}$/, '').replace(/\\$/, '')
    body += '"'
  }
  const closers = [...stack].reverse().join('')
  // 依次尝试：直接补齐；去掉尾部不完整的 键/值 后补齐
  const attempts = [body + closers]
  let trimmed = body.replace(/[,:]\s*$/, '')
  attempts.push(trimmed + closers)
  // 不完整的键（"abc" 后没有冒号）或冒号后没有值
  trimmed = trimmed.replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:?\s*$/, '')
  attempts.push(trimmed + closers)
  trimmed = trimmed.replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:\s*(?:-?[\d.eE+-]*|t|tr|tru|f|fa|fal|fals|n|nu|nul)$/, '')
  attempts.push(trimmed + closers)
  for (const a of attempts) {
    const v = tryJson(a)
    if (v !== undefined) return v
  }
  return undefined
}

/* ------------------------------------------------------------------ 杂项 */

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** 文本末尾若是某个标记的不完整前缀，先扣住不发（避免先显示半截再被替换，破坏 append 前缀稳定） */
export function holdBackPartial(text: string, markers: string[]): string {
  const tailLen = Math.max(...markers.map((m) => m.length))
  const start = Math.max(0, text.length - tailLen)
  for (let i = start; i < text.length; i++) {
    const tail = text.slice(i)
    if (markers.some((m) => m.startsWith(tail) && tail.length < m.length)) return text.slice(0, i)
  }
  return text
}

/** 平台 → 文件扩展名推断语言 */
export function langFromPath(p: string): string {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(p)?.[1] || '').toLowerCase()
  const map: Record<string, string> = {
    js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby', rs: 'rust', go: 'go',
    java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash',
    md: 'markdown', html: 'html', htm: 'html', css: 'css', json: 'json', yml: 'yaml', yaml: 'yaml', sql: 'sql', svg: 'svg', mmd: 'mermaid'
  }
  return map[ext] || ext
}

/** 新一轮解析器的上下文 */
export interface ParserCtx {
  /** 生成请求的 URL */
  url: string
  /** 请求体（字符串时） */
  body?: string
  /** 块 id 前缀（每轮唯一） */
  prefix: string
  /** 跨轮次的产物登记（Claude artifacts / ChatGPT canvas 的 update 需要基线） */
  registry?: ArtifactRegistry
  /** 页面 origin，用于拼接 nativeUrl */
  origin?: string
}

export interface ArtifactEntry {
  type: Extract<LzBlock, { kind: 'artifact' }>['type']
  title?: string
  source: string
  lang?: string
}

export interface ArtifactRegistry {
  get(id: string): ArtifactEntry | undefined
  set(id: string, e: ArtifactEntry): void
  /** 最近一次创建/更新的产物 id（ChatGPT canvas 的 update 没有显式 id） */
  last?: string
}

export function memoryRegistry(): ArtifactRegistry {
  const m = new Map<string, ArtifactEntry>()
  const r: ArtifactRegistry = {
    get: (id) => m.get(id),
    set: (id, e) => {
      m.set(id, e)
      r.last = id
    }
  }
  return r
}

/** 流解析器：页面 net hook 每收到一块原始文本就 feed，结束时 end */
export interface StreamParser {
  readonly platform: Platform
  feed(chunk: string): void
  /** 额外的结构化帧（WebSocket 推送、会话全量 JSON 等） */
  feedJson?(obj: unknown): void
  end(): void
  readonly sink: BlockSink
  /** 是否还有异步结果（ChatGPT 生图稍后才落到会话里） */
  pendingAsync(): boolean
  /** 解析过程中识别到的错误 / 额度信息 */
  readonly info: ParserInfo
}

export interface ParserInfo {
  conversationId?: string
  model?: string
  nativeUrl?: string
  error?: string
  /** 命中额度 / 限流；until 为恢复时间（ms） */
  quota?: { until?: number; text?: string }
  /** ChatGPT：canvas update 找不到基线，需要页面取 textdocs */
  needsTextdocs?: boolean
  /** ChatGPT：流已移交到 WebSocket（stream_handoff），HTTP 流结束不代表回合结束 */
  handoff?: boolean
}

export const QUOTA_RE =
  /(reached (?:your|our|the) (?:[\w.\- ]+ )?limit|hit your (?:[\w.\- ]+ )?limit|usage (?:limit|cap)|message limit|out of free messages|limit resets|rate limit|too many requests|quota exceeded|额度已用完|已达到.{0,12}上限|达到上限|用量上限|使用上限|请求过于频繁)/i
