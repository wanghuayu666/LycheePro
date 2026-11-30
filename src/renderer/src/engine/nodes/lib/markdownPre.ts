/**
 * Markdown 预处理（纯函数，可单测）：
 * - 公式写法兼容：\( .. \) → $..$；\[ .. \] → $$..$$；独占一行的 $$..$$ → 块级
 * - 引用角标：[1] / 【1†source】 / ChatGPT 私有区字符 cite → [1](lz-cite:1)
 * - 流式稳定化：隐藏未闭合的 $$、半行表格、只有表头的表格、未写完的链接/图片
 * - 分段：把长回复按顶层块切开，便于逐段 memo（流式时只重渲染最后一段）
 *
 * 所有转换都会跳过代码（围栏代码块、行内代码）与已有公式。
 */

export interface Segment {
  /** code = 围栏代码块 / 行内代码；math = $..$ / $$..$$；text = 普通文本 */
  type: 'text' | 'code' | 'math'
  text: string
}

const FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/

/** 切出代码段（围栏代码块与行内代码），保留原文的每个字符 */
export function splitCode(src: string): Segment[] {
  const out: Segment[] = []
  let pos = 0
  let textStart = 0
  let inFence: { ch: string; len: number; start: number } | null = null
  while (pos <= src.length) {
    const nl = src.indexOf('\n', pos)
    const end = nl === -1 ? src.length : nl
    const line = src.slice(pos, end)
    const next = nl === -1 ? src.length + 1 : nl + 1
    if (!inFence) {
      const m = FENCE_RE.exec(line)
      if (m && !(m[2][0] === '`' && m[3].includes('`'))) {
        if (pos > textStart) pushInline(out, src.slice(textStart, pos))
        inFence = { ch: m[2][0], len: m[2].length, start: pos }
      }
    } else {
      const t = line.trim()
      if (t.length >= inFence.len && t[0] === inFence.ch && (inFence.ch === '`' ? /^`+$/.test(t) : /^~+$/.test(t))) {
        const stop = Math.min(next, src.length)
        out.push({ type: 'code', text: src.slice(inFence.start, stop) })
        inFence = null
        textStart = stop
      }
    }
    if (nl === -1) break
    pos = next
  }
  if (inFence) out.push({ type: 'code', text: src.slice(inFence.start) })
  else if (textStart < src.length) pushInline(out, src.slice(textStart))
  return out
}

/** 在文本段中切出行内代码 `..` */
function pushInline(out: Segment[], text: string) {
  let i = 0
  let start = 0
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '`') {
      let n = 0
      while (text[i + n] === '`') n++
      // 找同长度的闭合
      let j = i + n
      let found = -1
      while (j < text.length) {
        const k = text.indexOf('`', j)
        if (k === -1) break
        let m = 0
        while (text[k + m] === '`') m++
        if (m === n) {
          found = k
          break
        }
        j = k + m
      }
      if (found !== -1) {
        if (i > start) out.push({ type: 'text', text: text.slice(start, i) })
        out.push({ type: 'code', text: text.slice(i, found + n) })
        i = found + n
        start = i
        continue
      }
      i += n
      continue
    }
    i++
  }
  if (start < text.length) out.push({ type: 'text', text: text.slice(start) })
}

/** 在文本段中再切出公式（$$..$$ 与 $..$） */
export function splitMath(segs: Segment[]): Segment[] {
  const out: Segment[] = []
  for (const s of segs) {
    if (s.type !== 'text') {
      out.push(s)
      continue
    }
    const t = s.text
    let i = 0
    let start = 0
    while (i < t.length) {
      if (t[i] === '\\') {
        i += 2
        continue
      }
      if (t[i] === '$') {
        const dbl = t[i + 1] === '$'
        const open = dbl ? 2 : 1
        let j = i + open
        let close = -1
        while (j < t.length) {
          if (t[j] === '\\') {
            j += 2
            continue
          }
          if (!dbl && t[j] === '\n' && t[j + 1] === '\n') break
          if (t[j] === '$') {
            if (dbl ? t[j + 1] === '$' : t[j + 1] !== '$') {
              close = j
              break
            }
            if (!dbl) break
          }
          j++
        }
        if (close !== -1 && close > i + open) {
          if (i > start) out.push({ type: 'text', text: t.slice(start, i) })
          out.push({ type: 'math', text: t.slice(i, close + open) })
          i = close + open
          start = i
          continue
        }
        i += open
        continue
      }
      i++
    }
    if (start < t.length) out.push({ type: 'text', text: t.slice(start) })
  }
  return out
}

const join = (segs: Segment[]) => segs.map((s) => s.text).join('')

/* ------------------------------------------------------------------ */
/* 公式                                                                */
/* ------------------------------------------------------------------ */

/** 把 \( \) \[ \] 等写法统一为 remark-math 认识的 $ / $$ */
export function preprocessMath(src: string): string {
  if (!src) return src
  const segs = splitCode(src)
  for (const s of segs) {
    if (s.type !== 'text') continue
    let t = s.text
    // \[ ... \]（可跨行）→ 块级公式
    t = t.replace(/(^|[^\\])\\\[([\s\S]+?)\\\]/g, (_m, pre: string, body: string, offset: number, all: string) => {
      const lineStart = all.lastIndexOf('\n', offset + pre.length - 1) + 1
      const before = all.slice(lineStart, offset + pre.length)
      const indentMatch = /^[ \t>]*(?:[-*+] |\d+[.)] )?/.exec(before)
      const atLineStart = before.trim() === '' || (indentMatch !== null && indentMatch[0].length === before.length)
      const inner = body.trim()
      if (!atLineStart) return `${pre}$$${inner}$$`
      const indent = ' '.repeat(before.length)
      const lines = inner.split('\n').map((l) => indent + l.trim())
      return `${pre}$$\n${lines.join('\n')}\n${indent}$$`
    })
    // \( ... \) → 行内公式
    t = t.replace(/(^|[^\\])\\\(([\s\S]+?)\\\)/g, (_m, pre: string, body: string) => `${pre}$${body.trim()}$`)
    // 独占一行的 $$x$$ → 块级（各平台都按块级显示）
    t = t.replace(/^([ \t]*)\$\$([^\n$]+?)\$\$[ \t]*$/gm, (_m, ind: string, body: string) => `${ind}$$\n${ind}${body.trim()}\n${ind}$$`)
    s.text = t
  }
  return join(segs)
}

/* ------------------------------------------------------------------ */
/* 引用角标                                                             */
/* ------------------------------------------------------------------ */

export const CITE_SCHEME = 'lz-cite:'

const citeLink = (key: string | number) => `[${key}](${CITE_SCHEME}${key})`

/** ChatGPT 私有区标记中的引用 id（turn0search3）→ 序号（从 1 开始） */
export function citeKeyToIndex(key: string): number | null {
  const m = /(\d+)$/.exec(key)
  if (!m) return null
  return /turn\d+/.test(key) ? Number(m[1]) + 1 : Number(m[1])
}

/**
 * 引用角标转换。
 * @param enabled 消息里有来源时才转换裸的 [1]（避免把普通文本里的 [1] 误判为角标）；
 *                【1†source】与 ChatGPT 私有区标记总是转换。
 */
export function transformCitations(src: string, enabled: boolean): string {
  if (!src) return src
  const segs = splitMath(splitCode(src))
  for (const s of segs) {
    if (s.type !== 'text') continue
    let t = s.text
    // 【3†source】 / 【3:0†source】
    t = t.replace(/【(\d+)(?::\d+)?†[^】]*】/g, (_m, n: string) => citeLink(Number(n) + (Number(n) === 0 ? 1 : 0)))
    // ChatGPT：\ue200cite\ue202turn0search3\ue202turn0news1\ue201
    t = t.replace(/\ue200cite\ue202([^\ue201]*)\ue201/g, (_m, body: string) =>
      body
        .split('\ue202')
        .map((k) => citeKeyToIndex(k))
        .filter((n): n is number => n !== null)
        .map((n) => citeLink(n))
        .join('')
    )
    // 其它私有区标记（entity / navlist 等）直接去掉，避免显示乱码
    t = t.replace(/\ue200[^\ue201]*\ue201/g, '')
    if (enabled) {
      // [1] [1,2] [1, 2, 3] [1][2]；不处理 [1]: 定义、[1](url) 链接、![1]、arr[1]
      t = t.replace(/(^|[^\w\]\)!\\])((?:\[\d{1,3}(?:\s*[,，]\s*\d{1,3})*\])+)(?![(:\[])/g, (_m, pre: string, run: string) => {
        const nums = run.match(/\d{1,3}/g) ?? []
        return pre + nums.map((n) => citeLink(Number(n))).join('')
      })
    }
    s.text = t
  }
  return join(segs)
}

/* ------------------------------------------------------------------ */
/* 流式稳定化                                                           */
/* ------------------------------------------------------------------ */

/** 流式过程中隐藏「写了一半就会闪烁」的尾部结构 */
export function stabilizeStreaming(src: string): string {
  let t = src
  // 未闭合的 $$：从最后一个 $$ 截断
  const segs = splitCode(t)
  const lastSeg = segs[segs.length - 1]
  if (lastSeg && lastSeg.type === 'text') {
    const count = (lastSeg.text.match(/\$\$/g) || []).length
    const totalBefore = segs.slice(0, -1).filter((s) => s.type === 'text').reduce((a, s) => a + (s.text.match(/\$\$/g) || []).length, 0)
    if ((count + totalBefore) % 2 === 1) {
      const idx = t.lastIndexOf('$$')
      if (idx >= 0) t = t.slice(0, idx)
    }
  }
  // 代码块内部不做处理
  const segs2 = splitCode(t)
  const tail = segs2[segs2.length - 1]
  if (!tail || tail.type === 'code') return t
  let body = tail.text
  const head = t.slice(0, t.length - body.length)
  const lines = body.split('\n')
  // 末行未写完且是表格行
  if (lines.length && /^\s*\|/.test(lines[lines.length - 1]) && !/\|\s*$/.test(lines[lines.length - 1])) lines.pop()
  // 尾部只有表头、还没有分隔行 → 暂不显示
  let k = lines.length - 1
  while (k >= 0 && lines[k].trim() === '') k--
  if (k >= 0 && /^\s*\|/.test(lines[k])) {
    let s = k
    while (s - 1 >= 0 && /^\s*\|/.test(lines[s - 1])) s--
    const hasDelim = k > s && /^\s*\|?\s*:?-+/.test(lines[s + 1])
    if (!hasDelim) lines.splice(s, k - s + 1)
  }
  body = lines.join('\n')
  // 末尾未写完的链接 / 图片：[文字](htt 或 [文字
  body = body.replace(/!?\[[^\]\n]{0,200}\]\([^)\n]*$/, '').replace(/!?\[[^\]\n]{0,200}$/, '')
  // 末尾孤立的 ``` 前缀（还没写完语言名的围栏不会被识别为代码，先藏起来）
  body = body.replace(/\n`{1,2}$/, '\n')
  return head + body
}

/* ------------------------------------------------------------------ */
/* 分段                                                                 */
/* ------------------------------------------------------------------ */

/**
 * 把 markdown 按顶层块切成若干段。含脚注定义 / 链接引用定义时整体返回（跨段引用无法拆开）。
 * 规则：在围栏代码与 $$ 公式之外，遇到空行且下一个非空行不缩进时切开。
 */
export function splitChunks(src: string): string[] {
  if (/^\s{0,3}\[\^[^\]]+\]:/m.test(src) || /^\s{0,3}\[[^\]^][^\]]*\]:\s*\S/m.test(src)) return [src]
  const lines = src.split('\n')
  const chunks: string[] = []
  let cur: string[] = []
  let fence: { ch: string; len: number } | null = null
  let inMath = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (fence) {
      cur.push(line)
      const t = line.trim()
      if (t.length >= fence.len && t[0] === fence.ch && /^(`+|~+)$/.test(t)) fence = null
      continue
    }
    const m = FENCE_RE.exec(line)
    if (m && !(m[2][0] === '`' && m[3].includes('`'))) {
      fence = { ch: m[2][0], len: m[2].length }
      cur.push(line)
      continue
    }
    if (/^\s*\$\$\s*$/.test(line) || (/^\s*\$\$/.test(line) && !/\$\$.*\$\$/.test(line))) inMath = !inMath
    if (!inMath && line.trim() === '' && cur.length) {
      // 看下一个非空行
      let j = i + 1
      while (j < lines.length && lines[j].trim() === '') j++
      if (j < lines.length && /^\S/.test(lines[j])) {
        cur.push(line)
        chunks.push(cur.join('\n') + '\n')
        cur = []
        // 吞掉连续空行
        while (i + 1 < j) {
          i++
          chunks[chunks.length - 1] += '\n'
        }
        continue
      }
    }
    cur.push(line)
  }
  if (cur.length) chunks.push(cur.join('\n'))
  return chunks.length ? chunks : ['']
}

/** 预处理流水线（渲染前调用） */
export function prepareMarkdown(src: string, opts: { citations: boolean; streaming: boolean }): string {
  let t = src
  if (opts.streaming) t = stabilizeStreaming(t)
  t = preprocessMath(t)
  t = transformCitations(t, opts.citations)
  return t
}
