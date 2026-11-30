/**
 * ChatGPT GenUI（正文里的 JSX 风格组件：<box>/<row>/<badge>/<title>/<Chart>/<Cite> …）的切分与解析。
 * 页面注入脚本用 splitGenui 把正文切成「Markdown 段 / 组件段」；渲染进程用 parseGenui 把组件段解析成树再还原。
 * 解析是容错的：流式中未闭合的标签自动闭合，不认识的属性原样保留。
 */

export type GenuiProps = Record<string, unknown>
export type GenuiNode = { t: 'el'; tag: string; props: GenuiProps; children: GenuiNode[] } | { t: 'md'; text: string }

/** 已知的 GenUI 标签（小写为布局 / 文字组件，大写为数据组件） */
export const GENUI_TAGS = new Set([
  'box',
  'row',
  'col',
  'stack',
  'grid',
  'grid-item',
  'badge',
  'title',
  'text',
  'icon',
  'divider',
  'spacer',
  'image',
  'button',
  'list',
  'list-item',
  'table',
  'table-row',
  'table-cell',
  'progress',
  'Chart',
  'Cite',
  'Image',
  'Callout'
])

const TAG_RE = /<\/?([A-Za-z][A-Za-z0-9-]*)/y

function isKnown(tag: string): boolean {
  return GENUI_TAGS.has(tag)
}

/** 行内徽章的占位（渲染端把以它开头的行内代码画成徽章） */
export const INLINE_BADGE_MARK = '\u2063badge:'

/**
 * 夹在一行文字中间的 <badge>（例如「- <badge color="success">较暖</badge> 12月1日…」）改成行内占位，
 * 让它和这行文字一起按 Markdown 排版；独占一行的 <badge> 仍是组件。代码围栏内不处理。
 */
export function inlineBadges(src: string): string {
  if (!src.includes('<badge')) return src
  let inFence = false
  return src
    .split('\n')
    .map((line) => {
      if (/^ {0,3}(```|~~~)/.test(line)) {
        inFence = !inFence
        return line
      }
      if (inFence || !line.includes('<badge')) return line
      const re = /<badge\b([^>]*)>([^<]*)<\/badge>/g
      const rest = line.replace(re, '').replace(/<[^>]*>/g, '').trim()
      if (!rest) return line
      return line.replace(re, (_m, attrs: string, label: string) => {
        const c = /color\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1] ?? 'secondary'
        return '`' + INLINE_BADGE_MARK + c + ':' + label.replace(/`/g, "'") + '`'
      })
    })
    .join('\n')
}

/** 读取一个开始标签，返回 { tag, props, selfClose, end }；不是合法标签返回 null（可能未写完：partial=true） */
function readOpenTag(src: string, at: number): { tag: string; props: GenuiProps; selfClose: boolean; end: number } | { partial: true } | null {
  TAG_RE.lastIndex = at
  const m = TAG_RE.exec(src)
  if (!m || src[at + 1] === '/') return null
  const tag = m[1]!
  let i = at + m[0].length
  const props: GenuiProps = {}
  for (;;) {
    while (i < src.length && /\s/.test(src[i]!)) i++
    if (i >= src.length) return { partial: true }
    const ch = src[i]!
    if (ch === '/' && src[i + 1] === '>') return { tag, props, selfClose: true, end: i + 2 }
    if (ch === '/' && i + 1 >= src.length) return { partial: true }
    if (ch === '>') return { tag, props, selfClose: false, end: i + 1 }
    const nm = /^[A-Za-z_:][A-Za-z0-9_:.-]*/.exec(src.slice(i, i + 80))
    if (!nm) return null
    const name = nm[0]
    i += name.length
    while (i < src.length && /\s/.test(src[i]!)) i++
    if (src[i] !== '=') {
      props[name] = true
      continue
    }
    i++
    while (i < src.length && /\s/.test(src[i]!)) i++
    if (i >= src.length) return { partial: true }
    const q = src[i]!
    if (q === '"' || q === "'") {
      const close = src.indexOf(q, i + 1)
      if (close < 0) return { partial: true }
      props[name] = src.slice(i + 1, close)
      i = close + 1
    } else if (q === '{') {
      const close = matchBrace(src, i)
      if (close < 0) return { partial: true }
      props[name] = parseExpr(src.slice(i + 1, close))
      i = close + 1
    } else {
      const v = /^[^\s/>]+/.exec(src.slice(i))
      if (!v) return null
      props[name] = v[0]
      i += v[0].length
    }
  }
}

/** 从 { 开始找到配对的 }（跳过字符串）；找不到返回 -1 */
function matchBrace(src: string, at: number): number {
  let depth = 0
  let str: string | null = null
  for (let i = at; i < src.length; i++) {
    const c = src[i]!
    if (str) {
      if (c === '\\') i++
      else if (c === str) str = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') str = c
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** {表达式}：数字 / 布尔 / JSON（对象、数组、字符串）；其他原样返回字符串 */
function parseExpr(s: string): unknown {
  const t = s.trim()
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t)
  if (t === 'true') return true
  if (t === 'false') return false
  if (t === 'null') return null
  try {
    return JSON.parse(t)
  } catch {
    return t
  }
}

/** 一行是否在代码围栏内：返回围栏开关位置表 */
function fenceRanges(src: string): [number, number][] {
  const out: [number, number][] = []
  const re = /^ {0,3}(```|~~~)[^\n]*$/gm
  let open = -1
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    if (open < 0) open = m.index
    else {
      out.push([open, m.index + m[0].length])
      open = -1
    }
  }
  if (open >= 0) out.push([open, src.length])
  return out
}

function inRanges(r: [number, number][], i: number): number {
  for (const [a, b] of r) if (i >= a && i < b) return b
  return -1
}

/** 找到与 at 处开始标签配对的结束位置（结束标签之后）；未闭合返回 -1 */
function findElementEnd(src: string, at: number, fences: [number, number][]): number {
  const first = readOpenTag(src, at)
  if (!first || 'partial' in first) return -1
  if (first.selfClose) return first.end
  const stack: string[] = [first.tag]
  let i = first.end
  while (i < src.length) {
    const fe = inRanges(fences, i)
    if (fe >= 0) {
      i = fe
      continue
    }
    const lt = src.indexOf('<', i)
    if (lt < 0) return -1
    const fe2 = inRanges(fences, lt)
    if (fe2 >= 0) {
      i = fe2
      continue
    }
    if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>/.exec(src.slice(lt, lt + 60))
      if (m) {
        const k = stack.lastIndexOf(m[1]!)
        if (k >= 0) {
          stack.length = k
          if (!stack.length) return lt + m[0].length
        }
        i = lt + m[0].length
        continue
      }
      i = lt + 1
      continue
    }
    const o = readOpenTag(src, lt)
    if (o && !('partial' in o) && isKnown(o.tag)) {
      if (!o.selfClose) stack.push(o.tag)
      i = o.end
      continue
    }
    if (o && 'partial' in o) return -1
    i = lt + 1
  }
  return -1
}

export interface GenuiSegment {
  kind: 'md' | 'ui'
  text: string
  /** 组件段尚未写完（流式中） */
  partial?: boolean
}

/** 把正文切成 Markdown 段与顶层组件段（代码围栏内不识别组件；<Cite> 留在 Markdown 段里由调用方处理） */
export function splitGenui(src: string): GenuiSegment[] {
  const fences = fenceRanges(src)
  const out: GenuiSegment[] = []
  let md = ''
  let i = 0
  const flushMd = (): void => {
    if (md) out.push({ kind: 'md', text: md })
    md = ''
  }
  while (i < src.length) {
    const fe = inRanges(fences, i)
    if (fe >= 0) {
      md += src.slice(i, fe)
      i = fe
      continue
    }
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      md += src.slice(i)
      break
    }
    const fe2 = inRanges(fences, lt)
    if (fe2 >= 0) {
      md += src.slice(i, fe2)
      i = fe2
      continue
    }
    md += src.slice(i, lt)
    const o = readOpenTag(src, lt)
    if (o && 'partial' in o) {
      // 流式中写了一半的标签：先不显示
      flushMd()
      out.push({ kind: 'ui', text: src.slice(lt), partial: true })
      return out
    }
    if (!o || !isKnown(o.tag) || o.tag === 'Cite') {
      md += '<'
      i = lt + 1
      continue
    }
    const end = findElementEnd(src, lt, fences)
    flushMd()
    if (end < 0) {
      out.push({ kind: 'ui', text: src.slice(lt), partial: true })
      return out
    }
    out.push({ kind: 'ui', text: src.slice(lt, end) })
    i = end
  }
  flushMd()
  return out
}

/** 去掉共同缩进（组件内的 Markdown 通常缩进两格） */
export function dedent(s: string): string {
  const lines = s.split('\n')
  let min = Infinity
  for (const l of lines) {
    if (!l.trim()) continue
    const n = /^ */.exec(l)![0].length
    if (n < min) min = n
  }
  if (!Number.isFinite(min) || min === 0) return s
  return lines.map((l) => l.slice(Math.min(min, /^ */.exec(l)![0].length))).join('\n')
}

/** 把组件段解析成节点树（容错；未闭合的标签在末尾自动闭合） */
export function parseGenui(src: string): GenuiNode[] {
  const fences = fenceRanges(src)
  const root: GenuiNode = { t: 'el', tag: '#root', props: {}, children: [] }
  const stack: Extract<GenuiNode, { t: 'el' }>[] = [root as Extract<GenuiNode, { t: 'el' }>]
  let text = ''
  const flush = (): void => {
    const top = stack[stack.length - 1]!
    if (text.trim()) top.children.push({ t: 'md', text: dedent(text.replace(/^\n+|\s+$/g, '')) })
    text = ''
  }
  let i = 0
  while (i < src.length) {
    const fe = inRanges(fences, i)
    if (fe >= 0) {
      text += src.slice(i, fe)
      i = fe
      continue
    }
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      text += src.slice(i)
      break
    }
    const fe2 = inRanges(fences, lt)
    if (fe2 >= 0) {
      text += src.slice(i, fe2)
      i = fe2
      continue
    }
    text += src.slice(i, lt)
    if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>/.exec(src.slice(lt, lt + 60))
      if (m && isKnown(m[1]!)) {
        flush()
        let k = stack.length - 1
        while (k > 0 && (stack[k] as { tag: string }).tag !== m[1]) k--
        if (k > 0) stack.length = k
        i = lt + m[0].length
        continue
      }
      text += '<'
      i = lt + 1
      continue
    }
    const o = readOpenTag(src, lt)
    if (o && 'partial' in o) break
    if (!o || !isKnown(o.tag)) {
      text += '<'
      i = lt + 1
      continue
    }
    flush()
    const el: Extract<GenuiNode, { t: 'el' }> = { t: 'el', tag: o.tag, props: o.props, children: [] }
    stack[stack.length - 1]!.children.push(el)
    if (!o.selfClose) stack.push(el)
    i = o.end
  }
  flush()
  return (root as Extract<GenuiNode, { t: 'el' }>).children
}

/** 组件段里的纯文字（用于 DOM 复核的覆盖率判断与复制） */
export function genuiPlainText(src: string): string {
  const parts: string[] = []
  const walk = (ns: GenuiNode[]): void => {
    for (const n of ns) {
      if (n.t === 'md') parts.push(n.text)
      else {
        for (const v of Object.values(n.props)) if (typeof v === 'string' && !/^#|^\d/.test(v)) parts.push(v)
        if (n.tag === 'Chart') parts.push(JSON.stringify(n.props['content'] ?? ''))
        walk(n.children)
      }
    }
  }
  walk(parseGenui(src))
  return parts.join('\n')
}
