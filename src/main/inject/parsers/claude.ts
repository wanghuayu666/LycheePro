/**
 * Claude 网页流（POST /api/organizations/<org>/chat_conversations/<id>/completion，SSE）→ LzBlock。
 *
 * 事件：message_start{message:{id,model}} / content_block_start{index,content_block} /
 *       content_block_delta{index,delta:{text_delta|thinking_delta|input_json_delta|citations_delta|thinking_summary_delta}} /
 *       content_block_stop / message_delta / message_stop / message_limit / error
 * 块类型：text / thinking / redacted_thinking / tool_use / server_tool_use / tool_result / web_search_tool_result
 * Artifacts：tool_use name=artifacts，input 以 input_json_delta 流式给出 {id,type,title,command,content,old_str,new_str,language}。
 */
import type { LzBlock, LzCitation } from '@shared/types'
import {
  asArr,
  asNum,
  asStr,
  BlockSink,
  hostOf,
  isObj,
  langFromPath,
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

interface CBlock {
  type: string
  text: string
  thinking: string
  summary: string
  name: string
  toolUseId: string
  json: string
  /** tool_use 的完整 input（start 里直接给出时） */
  input?: unknown
  content: unknown[]
  isError: boolean
  citations: LzCitation[]
  start?: string
  stop?: string
  done: boolean
}

const ARTIFACT_TYPES: Record<string, { type: ArtifactEntry['type']; lang?: string }> = {
  'application/vnd.ant.code': { type: 'code' },
  'text/html': { type: 'html', lang: 'html' },
  'application/vnd.ant.react': { type: 'react', lang: 'jsx' },
  'image/svg+xml': { type: 'svg', lang: 'svg' },
  'text/markdown': { type: 'markdown', lang: 'markdown' },
  'application/vnd.ant.mermaid': { type: 'mermaid', lang: 'mermaid' }
}

export function artifactKind(mime: string, language?: string): { type: ArtifactEntry['type']; lang?: string } {
  const t = ARTIFACT_TYPES[mime]
  if (t) return t.type === 'code' ? { type: 'code', ...(language ? { lang: language } : {}) } : t
  if (/html/.test(mime)) return { type: 'html', lang: 'html' }
  if (/react|jsx/.test(mime)) return { type: 'react', lang: 'jsx' }
  if (/svg/.test(mime)) return { type: 'svg', lang: 'svg' }
  if (/mermaid/.test(mime)) return { type: 'mermaid', lang: 'mermaid' }
  if (/markdown/.test(mime)) return { type: 'markdown', lang: 'markdown' }
  return { type: 'code', ...(language ? { lang: language } : {}) }
}

function kindFromPath(path: string): { type: ArtifactEntry['type']; lang?: string } {
  const lang = langFromPath(path)
  if (lang === 'html') return { type: 'html', lang }
  if (lang === 'jsx' || lang === 'tsx') return { type: 'react', lang }
  if (lang === 'svg') return { type: 'svg', lang }
  if (lang === 'mermaid') return { type: 'mermaid', lang }
  if (lang === 'markdown') return { type: 'markdown', lang }
  return { type: 'code', ...(lang ? { lang } : {}) }
}

function citation(it: unknown): LzCitation | null {
  if (!isObj(it)) return null
  const url = asStr(it['url'])
  if (!/^https?:\/\//.test(url)) return null
  const meta = isObj(it['metadata']) ? it['metadata'] : {}
  const c: LzCitation = { url, title: asStr(it['title']) || hostOf(url) }
  const snippet = asStr(it['text']) || asStr(it['snippet']) || asStr(it['cited_text'])
  if (snippet) c.snippet = snippet.slice(0, 600)
  const src = asStr(meta['site_name']) || asStr(meta['site_domain']) || asStr(it['site_name'])
  if (src) c.source = src
  const fav = asStr(meta['favicon_url']) || asStr(it['favicon_url'])
  if (/^https?:/.test(fav)) c.favicon = fav
  return c
}

function secondsBetween(a?: string, b?: string): number | undefined {
  if (!a || !b) return undefined
  const s = (Date.parse(b) - Date.parse(a)) / 1000
  return Number.isFinite(s) && s >= 0 ? Math.round(s) : undefined
}

export class ClaudeParser implements StreamParser {
  readonly platform = 'claude' as const
  readonly sink: BlockSink
  readonly info: ParserInfo = {}
  private blocks = new Map<number, CBlock>()
  private sse: SseReader
  /** 本轮内 artifact 的当前版本（update 链式应用） */
  private local = new Map<string, ArtifactEntry>()
  /** 本轮开始前的基线（首次查询时从登记表取快照，避免本轮写回后重复应用 update） */
  private base = new Map<string, ArtifactEntry | null>()
  private ended = false

  private baseOf(id: string): ArtifactEntry | undefined {
    if (!this.base.has(id)) this.base.set(id, this.ctx.registry?.get(id) ?? null)
    return this.base.get(id) ?? undefined
  }

  constructor(private ctx: ParserCtx) {
    this.sink = new BlockSink(ctx.prefix)
    this.sse = new SseReader((d, e) => this.onData(d, e))
    const m = /chat_conversations\/([0-9a-f-]{8,64})\//i.exec(ctx.url)
    if (m) {
      this.info.conversationId = m[1]
      this.info.nativeUrl = `${ctx.origin || 'https://claude.ai'}/chat/${m[1]}`
    }
  }

  feed(chunk: string): void {
    this.sse.push(chunk)
    this.render()
  }

  end(): void {
    this.sse.end()
    this.ended = true
    for (const b of this.blocks.values()) b.done = true
    this.render()
  }

  pendingAsync(): boolean {
    return false
  }

  private blk(i: number): CBlock {
    let b = this.blocks.get(i)
    if (!b) {
      b = { type: 'text', text: '', thinking: '', summary: '', name: '', toolUseId: '', json: '', content: [], isError: false, citations: [], done: false }
      this.blocks.set(i, b)
    }
    return b
  }

  private onData(data: string, event: string): void {
    const obj = tryJson(data)
    if (!isObj(obj)) return
    const type = asStr(obj['type']) || event
    switch (type) {
      case 'message_start': {
        const m = isObj(obj['message']) ? obj['message'] : {}
        const model = asStr(m['model'])
        if (model) this.info.model = model
        // 一条 completion 流里可能有多个 message（工具往返）：块下标在每条 message 内重新从 0 开始
        if (this.blocks.size) this.offset = Math.max(...this.blocks.keys()) + 1
        break
      }
      case 'content_block_start': {
        const i = this.offset + (asNum(obj['index']) ?? 0)
        const cb = isObj(obj['content_block']) ? obj['content_block'] : {}
        const b = this.blk(i)
        b.type = asStr(cb['type']) || 'text'
        b.text = asStr(cb['text'])
        b.thinking = asStr(cb['thinking'])
        b.name = asStr(cb['name'])
        b.toolUseId = asStr(cb['id']) || asStr(cb['tool_use_id'])
        b.start = asStr(cb['start_timestamp']) || undefined
        b.isError = cb['is_error'] === true
        if (isObj(cb['input']) && Object.keys(cb['input']).length) b.input = cb['input']
        b.content = asArr(cb['content'])
        for (const c of asArr(cb['citations'])) {
          const x = citation(c)
          if (x) b.citations.push(x)
        }
        for (const s of asArr(cb['summaries'])) if (isObj(s) && asStr(s['summary'])) b.summary = asStr(s['summary'])
        break
      }
      case 'content_block_delta': {
        const i = this.offset + (asNum(obj['index']) ?? 0)
        const d = isObj(obj['delta']) ? obj['delta'] : {}
        const b = this.blk(i)
        switch (asStr(d['type'])) {
          case 'text_delta':
            b.text += asStr(d['text'])
            break
          case 'thinking_delta':
            b.thinking += asStr(d['thinking'])
            break
          case 'thinking_summary_delta': {
            const s = isObj(d['summary']) ? asStr(d['summary']['summary']) : asStr(d['summary'])
            if (s) b.summary = s
            break
          }
          case 'input_json_delta':
            b.json += asStr(d['partial_json'])
            break
          case 'citation_start_delta':
          case 'citations_delta': {
            const x = citation(d['citation'])
            if (x && !b.citations.some((c) => c.url === x.url)) b.citations.push(x)
            break
          }
          default:
            if (typeof d['text'] === 'string') b.text += d['text']
        }
        break
      }
      case 'content_block_stop': {
        const i = this.offset + (asNum(obj['index']) ?? 0)
        const b = this.blk(i)
        b.done = true
        b.stop = asStr(obj['stop_timestamp']) || b.stop
        break
      }
      case 'message_limit': {
        const ml = isObj(obj['message_limit']) ? obj['message_limit'] : {}
        if (asStr(ml['type']) === 'exceeded_limit') {
          const r = asNum(ml['resetsAt'])
          this.info.quota = { ...(r ? { until: r < 1e12 ? r * 1000 : r } : {}), text: 'Claude 消息额度已用完' }
        }
        break
      }
      case 'error': {
        const e = isObj(obj['error']) ? obj['error'] : {}
        const msg = asStr(e['message']) || asStr(e['type']) || '生成失败'
        this.info.error = msg
        if (QUOTA_RE.test(msg) || /rate_limit|overloaded/.test(asStr(e['type']))) {
          const rs = tryJson(msg)
          const until = isObj(rs) ? asNum(rs['resetsAt']) : undefined
          this.info.quota = { ...(until ? { until: until < 1e12 ? until * 1000 : until } : {}), text: msg }
        }
        break
      }
      default:
        if (typeof obj['completion'] === 'string') this.blk(0).text += obj['completion']
    }
  }

  private offset = 0

  private artifactFrom(input: Json, done: boolean): { id: string; entry: ArtifactEntry } | null {
    const id = asStr(input['id']) || 'artifact'
    const command = asStr(input['command']) || 'create'
    const prev = this.local.get(id) ?? this.ctx.registry?.get(id)
    if (command === 'update') {
      const oldStr = asStr(input['old_str'])
      const newStr = asStr(input['new_str'])
      if (!prev) return { id, entry: { type: 'code', title: asStr(input['title']) || '更新片段', source: newStr, lang: 'diff' } }
      // new_str 流式中：只有在完整后才替换，避免中间态把基线弄乱
      const source = done && oldStr && prev.source.includes(oldStr) ? prev.source.replace(oldStr, newStr) : prev.source
      return { id, entry: { ...prev, source } }
    }
    const k = artifactKind(asStr(input['type']) || (prev ? '' : 'text/markdown'), asStr(input['language']) || undefined)
    const base = prev && !asStr(input['type']) ? { type: prev.type, ...(prev.lang ? { lang: prev.lang } : {}) } : k
    return { id, entry: { ...base, title: asStr(input['title']) || prev?.title || '产物', source: asStr(input['content']) } }
  }

  private render(): void {
    this.local = new Map()
    const entries: [string, BlockBody][] = []
    const idx = new Map<string, number>()
    const put = (k: string, b: BlockBody): void => {
      const i = idx.get(k)
      if (i !== undefined) entries[i] = [k, b]
      else {
        idx.set(k, entries.length)
        entries.push([k, b])
      }
    }
    const toolKeyById = new Map<string, string>()
    const cites: LzCitation[] = []
    const keys = [...this.blocks.keys()].sort((a, b) => a - b)
    for (const i of keys) {
      const b = this.blocks.get(i)!
      switch (b.type) {
        case 'text':
          if (b.text) put(`md-${i}`, { kind: 'markdown', text: b.text, fidelity: 'structured' })
          for (const c of b.citations) if (!cites.some((x) => x.url === c.url)) cites.push(c)
          break
        case 'thinking': {
          const sec = secondsBetween(b.start, b.stop)
          put(`th-${i}`, { kind: 'thinking', text: b.thinking, ...(b.summary ? { title: b.summary } : {}), ...(sec !== undefined ? { seconds: sec } : {}) })
          break
        }
        case 'redacted_thinking':
          put(`th-${i}`, { kind: 'thinking', text: '（思考内容已被平台隐藏）' })
          break
        case 'tool_use':
        case 'server_tool_use': {
          const input = (b.json ? (b.done ? tryJson(b.json) ?? parsePartialJson(b.json) : parsePartialJson(b.json)) : b.input) as unknown
          const inp = isObj(input) ? input : {}
          const name = b.name
          if (name === 'artifacts') {
            const a = this.artifactFrom(inp, b.done)
            if (a) {
              const key = `art-${a.id}`
              put(key, { kind: 'artifact', ...a.entry })
              this.local.set(a.id, a.entry)
              if (b.done) this.ctx.registry?.set(a.id, a.entry)
            }
            toolKeyById.set(b.toolUseId, '')
            break
          }
          if (name === 'create_file' || name === 'str_replace' || name === 'str_replace_based_edit_tool' || name === 'file_create') {
            const path = asStr(inp['path']) || asStr(inp['file_path']) || asStr(inp['description']) || 'file'
            const id = path
            const prev = this.local.get(id) ?? this.baseOf(id)
            let entry: ArtifactEntry
            if (name === 'create_file' || name === 'file_create' || asStr(inp['command']) === 'create') {
              entry = { ...kindFromPath(path), title: path.split('/').pop() || path, source: asStr(inp['file_text']) || asStr(inp['content']) }
            } else {
              const oldStr = asStr(inp['old_str'])
              const newStr = asStr(inp['new_str'])
              entry = prev
                ? { ...prev, source: b.done && oldStr && prev.source.includes(oldStr) ? prev.source.replace(oldStr, newStr) : prev.source }
                : { type: 'code', lang: 'diff', title: `${path}（更新片段）`, source: newStr }
            }
            put(`art-${id}`, { kind: 'artifact', ...entry })
            this.local.set(id, entry)
            if (b.done) this.ctx.registry?.set(id, entry)
            toolKeyById.set(b.toolUseId, '')
            break
          }
          if (/(^|:)read_me$/.test(name)) {
            // Claude 画图前读自己的说明文档：内部步骤，不显示
            toolKeyById.set(b.toolUseId, '')
            break
          }
          if (/(^|:)show_widget$/.test(name)) {
            // Claude 画的插画 / 图示 / 交互组件：widget_code 是 SVG 或 HTML，按原样渲染
            const code = asStr(inp['widget_code'])
            const title = asStr(inp['title']).replace(/_/g, ' ') || '图示'
            const key = `viz-${i}`
            if (code.trim()) {
              if (/^\s*<svg[\s>]/i.test(code) && (b.done || /<\/svg>\s*$/i.test(code))) put(key, { kind: 'diagram', engine: 'svg', source: code.trim() })
              else if (b.done) put(key, { kind: 'artifact', type: 'html', title, source: code })
            }
            toolKeyById.set(b.toolUseId, '')
            break
          }
          if (CLAUDE_WIDGETS[name]) {
            // 原生组件（天气卡、图表）：保留原始数据，渲染端按 Claude 网页样式还原
            const key = `ui-${i}`
            put(key, { kind: 'widget', platform: 'claude', widget: CLAUDE_WIDGETS[name]!, data: { input: inp }, ...(b.done ? {} : { partial: true }) })
            toolKeyById.set(b.toolUseId, key)
            break
          }
          if (name === 'web_search') {
            const key = `search-${i}`
            put(key, { kind: 'search', ...(asStr(inp['query']) ? { query: asStr(inp['query']) } : {}), results: [] })
            toolKeyById.set(b.toolUseId, key)
            break
          }
          const key = `tool-${i}`
          const code = name === 'repl' || name === 'analysis' ? asStr(inp['code']) : ''
          put(key, { kind: 'tool', name: name || 'tool', input: code || (b.json || (b.input ? JSON.stringify(b.input) : '')), status: b.done && this.ended ? 'done' : 'running' })
          toolKeyById.set(b.toolUseId, key)
          break
        }
        case 'tool_result':
        case 'web_search_tool_result': {
          const key = toolKeyById.get(b.toolUseId) ?? (b.name === 'web_search' ? `search-${i}` : `tool-${i}`)
          if (key === '') break // artifacts 的确认结果，不显示
          if (key.startsWith('ui-')) {
            const prev = entries[idx.get(key) ?? -1]?.[1]
            if (prev?.kind === 'widget') {
              const text = b.content.map((c) => (isObj(c) && asStr(c['type']) === 'text' ? asStr(c['text']) : '')).join('')
              const output = tryJson(text) ?? text
              put(key, { kind: 'widget', platform: 'claude', widget: prev.widget, data: { ...(isObj(prev.data) ? prev.data : {}), output, ...(b.isError ? { error: true } : {}) } })
            }
            break
          }
          const results: LzCitation[] = []
          const texts: string[] = []
          for (const c of b.content) {
            if (!isObj(c)) continue
            const t = asStr(c['type'])
            if (t === 'knowledge' || t === 'web_search_result' || asStr(c['url'])) {
              const x = citation(c)
              if (x && !results.some((r) => r.url === x.url)) results.push(x)
            } else if (t === 'text' && asStr(c['text'])) texts.push(asStr(c['text']))
          }
          const prev = entries[idx.get(key) ?? -1]?.[1]
          if (prev?.kind === 'search' || b.type === 'web_search_tool_result' || (results.length && !texts.length)) {
            const q = prev?.kind === 'search' ? prev.query : undefined
            put(key, { kind: 'search', ...(q ? { query: q } : {}), results })
          } else {
            const p = prev?.kind === 'tool' ? prev : undefined
            put(key, { kind: 'tool', name: p?.name || b.name || 'tool', ...(p?.input ? { input: p.input } : {}), output: texts.join('\n'), status: b.isError ? 'error' : 'done' })
          }
          break
        }
        default:
          if (b.text) put(`md-${i}`, { kind: 'markdown', text: b.text, fidelity: 'structured' })
      }
    }
    if (cites.length) put('cites', { kind: 'citations', items: cites })
    if (this.info.error && !entries.some((e) => e[1].kind === 'markdown')) put('err', { kind: 'error', message: this.info.error })
    this.sink.sync(entries)
    this.sink.meta({ ...(this.info.model ? { model: this.info.model } : {}), ...(this.info.nativeUrl ? { nativeUrl: this.info.nativeUrl } : {}) })
  }
}

/** Claude 原生组件工具 → widget 类型 */
const CLAUDE_WIDGETS: Record<string, string> = {
  weather_fetch: 'weather',
  chart_display_v0: 'chart',
  chart_display: 'chart'
}

export function isClaudeGeneration(method: string, url: string): boolean {
  return method === 'POST' && /\/api\/organizations\/[^/]+\/chat_conversations\/[^/]+\/(completion|retry_completion)(\?|$)/.test(url)
}

/** 从会话全量 JSON（GET chat_conversations/<id>?tree=True）重建 artifact 登记（页面刷新后 update 需要基线） */
export function hydrateClaudeArtifacts(conv: unknown, reg: { set(id: string, e: ArtifactEntry): void; get(id: string): ArtifactEntry | undefined }): number {
  let n = 0
  const msgs = isObj(conv) ? asArr(conv['chat_messages']) : []
  for (const m of msgs) {
    if (!isObj(m)) continue
    for (const c of asArr(m['content'])) {
      if (!isObj(c) || asStr(c['type']) !== 'tool_use' || asStr(c['name']) !== 'artifacts') continue
      const inp = isObj(c['input']) ? c['input'] : {}
      const id = asStr(inp['id'])
      if (!id) continue
      const prev = reg.get(id)
      const cmd = asStr(inp['command']) || 'create'
      if (cmd === 'update') {
        if (prev) reg.set(id, { ...prev, source: prev.source.replace(asStr(inp['old_str']), asStr(inp['new_str'])) })
      } else {
        const k = artifactKind(asStr(inp['type']), asStr(inp['language']) || undefined)
        reg.set(id, { ...(prev && !asStr(inp['type']) ? { type: prev.type, ...(prev.lang ? { lang: prev.lang } : {}) } : k), title: asStr(inp['title']) || prev?.title || '产物', source: asStr(inp['content']) })
      }
      n++
    }
  }
  return n
}

export type { LzBlock }
