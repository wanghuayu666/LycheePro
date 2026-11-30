/**
 * DeepSeek 网页流（POST /api/v0/chat/completion | regenerate | resume_stream，SSE）→ LzBlock。
 *
 * 首帧：{"v":{"response":{"message_id","model"?,"thinking_enabled","search_enabled","fragments":[{id,type,content,…}],…}}}
 * 增量：{"p":"response/fragments/-1/content","o":"APPEND","v":"…"} / {"v":"…"}（沿用上一路径与操作）
 *       {"p":"response/fragments","o":"APPEND","v":[{"id":2,"type":"RESPONSE","content":"…"}]}
 *       {"p":"response/fragments/-1/elapsed_secs","o":"SET","v":12.3}
 *       {"p":"response","o":"BATCH","v":[{"p":"quasi_status","v":"FINISHED"}, …]}
 * 片段类型：THINK / RESPONSE / SEARCH（results[{url,title,snippet,cite_index,site_name,site_icon}]）/ TOOL_*。
 * 旧版：response/thinking_content、response/content、response/search_results。
 * 正文引用 [citation:N] → [N](url)。
 */
import type { LzCitation } from '@shared/types'
import { asArr, asNum, asStr, BlockSink, holdBackPartial, hostOf, isObj, QUOTA_RE, SseReader, tryJson, type BlockBody, type Json, type ParserCtx, type ParserInfo, type StreamParser } from './common'

function resolveSegs(root: Json, path: string): { holder: Json | unknown[]; key: string | number } | null {
  const segs = path.split('/').filter(Boolean)
  if (!segs.length) return null
  let cur: unknown = root
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i]!
    let next: unknown
    if (Array.isArray(cur)) {
      const idx = Number(s) < 0 ? cur.length + Number(s) : Number(s)
      next = cur[idx]
      if (next === undefined) return null
    } else if (isObj(cur)) {
      next = cur[s]
      if (next === undefined || next === null) {
        next = /^-?\d+$/.test(segs[i + 1]!) ? [] : {}
        cur[s] = next
      }
    } else return null
    cur = next
  }
  const last = segs[segs.length - 1]!
  if (Array.isArray(cur)) {
    const idx = Number(last) < 0 ? cur.length + Number(last) : Number(last)
    return { holder: cur, key: idx }
  }
  if (isObj(cur)) return { holder: cur, key: last }
  return null
}

export function dsApply(root: Json, path: string, op: string, value: unknown): void {
  if (op === 'BATCH' && Array.isArray(value)) {
    for (const sub of value) {
      if (!isObj(sub)) continue
      const p = asStr(sub['p'])
      dsApply(root, path ? `${path}/${p}` : p, asStr(sub['o']) || 'SET', sub['v'])
    }
    return
  }
  const r = resolveSegs(root, path)
  if (!r) return
  const h = r.holder as Record<string | number, unknown>
  const prev = h[r.key]
  if (op === 'APPEND') {
    if (typeof prev === 'string') h[r.key] = prev + (typeof value === 'string' ? value : String(value ?? ''))
    else if (Array.isArray(prev)) Array.isArray(value) ? prev.push(...value) : prev.push(value)
    else if (typeof prev === 'number' && typeof value === 'number') h[r.key] = prev + value
    else h[r.key] = value
  } else h[r.key] = value
}

export class DeepSeekParser implements StreamParser {
  readonly platform = 'deepseek' as const
  readonly sink: BlockSink
  readonly info: ParserInfo = {}
  private root: Json = { response: {} }
  private lastPath = ''
  private lastOp = 'APPEND'
  private sse: SseReader
  private ended = false

  constructor(ctx: ParserCtx) {
    this.sink = new BlockSink(ctx.prefix)
    this.sse = new SseReader((d, e) => this.onData(d, e))
    const body = ctx.body ? tryJson(ctx.body) : undefined
    const sid = isObj(body) ? asStr(body['chat_session_id']) : ''
    if (sid) {
      this.info.conversationId = sid
      this.info.nativeUrl = `${ctx.origin || 'https://chat.deepseek.com'}/a/chat/s/${sid}`
    }
  }

  feed(chunk: string): void {
    this.sse.push(chunk)
    this.render()
  }

  end(): void {
    this.sse.end()
    this.ended = true
    this.render()
  }

  pendingAsync(): boolean {
    return false
  }

  private onData(data: string, event: string): void {
    const obj = tryJson(data)
    if (!isObj(obj)) return
    if (event === 'title' || event === 'update_session' || event === 'close') return
    if (event === 'ready' || ('request_message_id' in obj && !('v' in obj))) return
    if ((asStr(obj['type']) === 'error' || (typeof obj['code'] === 'number' && obj['code'] !== 0 && 'msg' in obj)) && !('v' in obj)) {
      const msg = asStr(obj['content']) || asStr(obj['msg']) || asStr(obj['message']) || '生成失败'
      this.info.error = msg
      if (QUOTA_RE.test(msg) || /busy|繁忙/.test(msg)) this.info.quota = { text: msg }
      return
    }
    if (!('v' in obj)) return
    const v = obj['v']
    const hasP = typeof obj['p'] === 'string'
    const hasO = typeof obj['o'] === 'string'
    if (!hasP && isObj(v) && isObj(v['response'])) {
      this.root = { response: { ...(this.root['response'] as Json), ...v['response'] } }
      this.lastPath = ''
      return
    }
    const path = hasP ? (obj['p'] as string) : this.lastPath
    const op = hasO ? (obj['o'] as string) : hasP ? 'SET' : this.lastOp
    if (hasP) this.lastPath = path
    this.lastOp = hasO ? op : hasP ? (typeof v === 'string' ? 'APPEND' : 'SET') : this.lastOp
    if (hasP && !hasO && typeof v === 'string') {
      // 实测：带 p 不带 o 的字符串通常是续写（旧版 response/content）
      dsApply(this.root, path, 'APPEND', v)
      this.lastOp = 'APPEND'
      return
    }
    if (!path) return
    // 路径可能省略 response/ 前缀（BATCH 子项）
    const full = path.startsWith('response') ? path : `response/${path}`
    dsApply(this.root, full, op, v)
  }

  private render(): void {
    const resp = isObj(this.root['response']) ? this.root['response'] : {}
    const model = asStr(resp['model'])
    if (model) this.info.model = model
    else if (resp['thinking_enabled'] === true) this.info.model = 'DeepSeek（深度思考）'
    const entries: [string, BlockBody][] = []
    const results: LzCitation[] = []
    const byIndex = new Map<number, LzCitation>()
    const addResults = (arr: unknown[]): void => {
      for (const r of arr) {
        if (!isObj(r)) continue
        const url = asStr(r['url'])
        if (!/^https?:/.test(url)) continue
        const c: LzCitation = { url, title: asStr(r['title']) || hostOf(url) }
        const sn = asStr(r['snippet'])
        if (sn) c.snippet = sn.slice(0, 600)
        const src = asStr(r['site_name'])
        if (src) c.source = src
        const fav = asStr(r['site_icon'])
        if (/^https?:/.test(fav)) c.favicon = fav
        const ci = asNum(r['cite_index'])
        if (ci !== undefined) {
          c.index = ci
          byIndex.set(ci, c)
        }
        if (!results.some((x) => x.url === url)) results.push(c)
      }
    }
    const frags = asArr(resp['fragments'])
    for (const f of frags) if (isObj(f) && /SEARCH/.test(asStr(f['type']))) addResults(asArr(f['results']))
    addResults(asArr(resp['search_results']))

    const fixText = (t: string): string => {
      let out = t.replace(/\[citation:(\d+)\]/g, (_m, n: string) => {
        const c = byIndex.get(Number(n))
        return c ? `[${n}](${c.url})` : `[${n}]`
      })
      if (!this.ended) out = holdBackPartial(out, ['[citation:'])
      return out.replace(/\[citation:\d*$/, '')
    }

    if (frags.length) {
      frags.forEach((f, i) => {
        if (!isObj(f)) return
        const type = asStr(f['type'])
        const id = asNum(f['id']) ?? i
        const content = asStr(f['content'])
        if (type === 'THINK') {
          const sec = asNum(f['elapsed_secs'])
          entries.push([`th-${id}`, { kind: 'thinking', text: content, ...(sec !== undefined ? { seconds: Math.round(sec) } : {}) }])
        } else if (type === 'RESPONSE') {
          const text = fixText(content)
          if (text) entries.push([`md-${id}`, { kind: 'markdown', text, fidelity: 'structured' }])
        } else if (/SEARCH/.test(type)) {
          const q = asArr(f['queries']).map((x) => (isObj(x) ? asStr(x['query']) : asStr(x))).filter(Boolean).join(' · ')
          entries.push([`search-${id}`, { kind: 'search', ...(q ? { query: q } : {}), results: results.length ? results : [] }])
        } else if (type.startsWith('TOOL')) {
          entries.push([`tool-${id}`, { kind: 'tool', name: type.replace(/^TOOL_?/, '').toLowerCase() || 'tool', input: content || JSON.stringify(f).slice(0, 2000), status: this.ended ? 'done' : 'running' }])
        } else if (content) {
          entries.push([`md-${id}`, { kind: 'markdown', text: fixText(content), fidelity: 'structured' }])
        }
      })
    } else {
      const th = asStr(resp['thinking_content'])
      if (th) {
        const sec = asNum(resp['thinking_elapsed_secs'])
        entries.push(['th', { kind: 'thinking', text: th, ...(sec !== undefined ? { seconds: Math.round(sec) } : {}) }])
      }
      if (results.length) entries.push(['search', { kind: 'search', results }])
      const c = fixText(asStr(resp['content']))
      if (c) entries.push(['md', { kind: 'markdown', text: c, fidelity: 'structured' }])
    }
    if (this.info.error && !entries.some((e) => e[1].kind === 'markdown')) entries.push(['err', { kind: 'error', message: this.info.error }])
    this.sink.sync(entries)
    this.sink.meta({ ...(this.info.model ? { model: this.info.model } : {}), ...(this.info.nativeUrl ? { nativeUrl: this.info.nativeUrl } : {}) })
  }
}

export function isDeepSeekGeneration(method: string, url: string): 'new' | 'resume' | null {
  if (method !== 'POST') return null
  if (/\/api\/v0\/chat\/resume_stream(\?|$)/.test(url)) return 'resume'
  if (/\/api\/v0\/chat\/(completion|regenerate|edit_message|continue)(\?|$)/.test(url)) return 'new'
  return null
}
