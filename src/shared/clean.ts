/**
 * 对话框显示用的「减法」清理（纯函数，只影响显示，不改存储）。
 *
 * 网页 AI 的回合在原网页里同时包含「用户那一半」（荔枝发出去的协议、任务码提示、用户原话、回传原文）
 * 和 AI 的回复；L2 复核按整轮抓取，不收窄范围，以免漏掉 AI 的组件。这里只去掉能确认的东西：
 *   1. 荔枝自己发出去的原文（sentText，按顺序逐行比对，规范化空白与标点）；
 *   2. 回合顶部、紧挨着回显的页面标签（「你说：」、日期时间行）；
 *   3. 协议段（【荔枝 · … 】到「以下是用户消息】」）；
 *   4. 末尾的升级广告行；
 *   5. AI 写的 lizhi-task 任务单（由任务卡片代替显示）。
 * 认不出来的一律保留：宁可多显示，也不丢 AI 的内容。
 */
import type { LzBlock, LzMessage } from './types'
import { PLACEHOLDER_CODE_SOURCE } from './taskcode'

/** 比对用骨架：markdown 链接取文字，去掉一切非文字数字字符，小写 */
export function skel(s: string): string {
  return s
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^)\n]*\))*\)/g, '$1')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

const skelCache = new Map<string, string>()
function skelCached(s: string): string {
  let v = skelCache.get(s)
  if (v === undefined) {
    v = skel(s)
    if (skelCache.size > 64) skelCache.clear()
    skelCache.set(s, v)
  }
  return v
}

const CHROME: RegExp[] = [
  /^(今天|昨天|前天|周[一二三四五六日天]|星期[一二三四五六日天])?\s*\d{1,2}:\d{2}(:\d{2})?$/,
  /^\d{4}[年/.-]\d{1,2}[月/.-]\d{1,2}日?(\s+\d{1,2}:\d{2}(:\d{2})?)?$/,
  /^\d{1,2}月\d{1,2}日(\s+\d{1,2}:\d{2}(:\d{2})?)?$/,
  /^(你说|您说|you said|chatgpt\s*说|chatgpt said)\s*[:：]?$/i
]
/** 网页读屏用的说话人标签（「Gemini 说」「ChatGPT said」）：出现在回复最顶上时一律去掉 */
const SPEAKER = /^(你说|您说|you said|(chatgpt|gemini|claude|grok|deepseek)\s*(说|said))\s*[:：]?$/i
const UPSELL: RegExp[] = [/^使用\s*chatgpt.{0,24}(解锁|获取|获得)/i, /升级即可获得/, /^upgrade to chatgpt/i]
const PROTO_START = /^【荔枝\s*·/
const PROTO_END = /以下是用户消息】|【协议结束/
const CODE_LINE = /^【荔枝\s*·\s*(本轮任务码|任务码|本轮直接回答)/

function bare(line: string): string {
  return line.trim().replace(/^(?:[>#*\-\s]|\d+[.)])+/, '').replace(/[*_`]+/g, '').trim()
}

function isChrome(line: string): boolean {
  const t = bare(line)
  return !!t && CHROME.some((r) => r.test(t))
}

/**
 * 去掉块序列开头网页回显的「荔枝发出去的内容」。sent 为荔枝实际发出的整段文字；raw 为网络流里 AI 自己写的原文（可选，用于防误删）。
 * 没认出回显时原样返回（同一个数组）。
 */
export function stripEcho(blocks: LzBlock[], sent: string, raw?: string): LzBlock[] {
  if (!blocks.length) return blocks
  const sentSkel = sent ? skelCached(sent) : ''
  let cursor = 0
  let matched = false
  let inProto = false
  let stopped = false
  const out: LzBlock[] = []

  const consume = (line: string): boolean => {
    const t = line.trim()
    const s = skel(t)
    if (!s) return true
    if (inProto) {
      if (PROTO_END.test(t)) {
        inProto = false
        const k = sentSkel.indexOf('以下是用户消息', cursor)
        if (k >= 0) cursor = k + '以下是用户消息'.length
      }
      return true
    }
    if (CODE_LINE.test(bare(t))) {
      matched = true
      const k = sentSkel.indexOf(s, cursor)
      if (k >= 0) cursor = k + s.length
      return true
    }
    if (PROTO_START.test(bare(t)) && !sentSkel.slice(cursor).startsWith(s.slice(0, 12))) {
      // 旧消息没有 sentText：协议段按起止标记整段去掉
      if (protoHasEnd) {
        matched = true
        inProto = !PROTO_END.test(t)
        return true
      }
    }
    if (isChrome(t)) return true
    if (!sentSkel) return false
    const slack = matched ? 300 : 3
    const k = sentSkel.indexOf(s, cursor)
    if (k >= 0 && k - cursor <= slack) {
      cursor = k + s.length
      matched = true
      return true
    }
    if (s.length >= 24) {
      const h = s.slice(0, 12)
      const tl = s.slice(-12)
      const i1 = sentSkel.indexOf(h, cursor)
      if (i1 >= 0 && i1 - cursor <= slack) {
        const i2 = sentSkel.indexOf(tl, i1 + 12)
        if (i2 >= 0 && i2 - i1 <= s.length * 1.5 + 60) {
          cursor = i2 + tl.length
          matched = true
          return true
        }
      }
    }
    return false
  }

  // 旧消息的协议段：只有能找到结束标记才整段去掉
  let protoHasEnd = false
  for (const b of blocks) {
    if (b.kind === 'markdown' && PROTO_END.test(b.text)) {
      protoHasEnd = true
      break
    }
  }

  for (const b of blocks) {
    if (stopped) {
      out.push(b)
      continue
    }
    if (b.kind === 'markdown') {
      const lines = b.text.split('\n')
      let i = 0
      while (i < lines.length && consume(lines[i]!)) i++
      if (i < lines.length) {
        stopped = true
        const rest = lines.slice(i).join('\n')
        out.push(i === 0 ? b : { ...b, text: rest })
      }
      continue
    }
    if (b.kind === 'code') {
      if (matched && (inProto || consume(b.code))) continue
      stopped = true
      out.push(b)
      continue
    }
    if (b.kind === 'snapshot') {
      stopped = true
      out.push(b)
      continue
    }
    out.push(b)
  }

  if (!matched) return blocks
  // 去完什么文字都不剩（例如 AI 的回复和用户原话一模一样）：不动
  if (!out.some((b) => b.kind !== 'thinking' && b.kind !== 'error' && (b.kind !== 'markdown' || b.text.trim()))) return blocks
  // 防误删：网络流里 AI 原文的开头必须还在
  if (raw) {
    const head = skel(raw).slice(0, 24)
    if (head && textSkel(blocks).includes(head) && !textSkel(out).includes(head)) return blocks
  }
  return out
}

function textSkel(blocks: LzBlock[]): string {
  return skel(blocks.map((b) => (b.kind === 'markdown' ? b.text : b.kind === 'code' ? b.code : '')).join('\n'))
}

/** 去掉末尾的升级广告行 */
function stripUpsell(md: string): string {
  const lines = md.split('\n')
  let n = lines.length
  while (n > 0 && (!lines[n - 1]!.trim() || UPSELL.some((r) => r.test(bare(lines[n - 1]!))))) n--
  if (n === lines.length) return md
  // 只去广告，不去 AI 正文末尾的空行以外的内容
  const removed = lines.slice(n).some((l) => l.trim())
  return removed ? lines.slice(0, n).join('\n') : md
}

/** 从 from 起找配对的 JSON 结束位置（不含）；未闭合返回 s.length */
function balancedEnd(s: string, from: number): number {
  const stack: string[] = []
  let q: string | null = null
  for (let k = from; k < s.length; k++) {
    const c = s[k]!
    if (q) {
      if (c === '\\') k++
      else if (c === q) q = null
      continue
    }
    if (c === '"') q = c
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') {
      stack.pop()
      if (!stack.length) return k + 1
    }
  }
  return s.length
}

/** 去掉 markdown 里的 lizhi-task 任务单（有围栏 / 无围栏 / 网页渲染后只剩「lizhi-task」一行 + JSON） */
export function stripTaskBlocks(md: string): string {
  if (!/lizhi[-_]?task/i.test(md)) return md
  let s = md.replace(/(^|\n)[ \t]{0,3}(`{3,}|~{3,})[ \t]*lizhi[-_]?task[^\n]*(?:\n[\s\S]*?)?(?:\n[ \t]{0,3}\2[`~]*[ \t]*(?=\n|$)|$)/gi, '$1')
  const re = /(^|\n)[ \t]*`?lizhi[-_]?task`?[ \t]*[:：]?[ \t]*(?=\n|$)/gi
  const cuts: [number, number][] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const start = m.index + m[1]!.length
    let k = m.index + m[0].length
    const lead = /^[\s`]*(?:#[^\s`]{1,16}[ \t]*\n)?[\s`]*/.exec(s.slice(k))
    k += lead ? lead[0].length : 0
    if (k >= s.length) {
      cuts.push([start, s.length])
      break
    }
    const fence = /^(`{3,}|~{3,})[^\n]*\n?/.exec(s.slice(k))
    let end: number
    if (fence) {
      const close = s.indexOf('\n' + fence[1], k + fence[0].length - 1)
      end = close === -1 ? s.length : close + 1 + fence[1]!.length
    } else if (s[k] === '{' || s[k] === '[') {
      end = balancedEnd(s, k)
    } else continue
    while (end < s.length && s[end] === '`') end++
    cuts.push([start, end])
    re.lastIndex = end
  }
  if (cuts.length) {
    let r = ''
    let pos = 0
    for (const [a, b] of cuts) {
      r += s.slice(pos, a)
      pos = b
    }
    s = r + s.slice(pos)
  }
  return s.replace(/\n{3,}/g, '\n\n')
}

function isTaskLang(lang?: string): boolean {
  return /^lizhi[-_]?task$/i.test((lang ?? '').trim())
}

const CODE_LABEL = /^(代码段|代码|code|json|json5|text|plaintext|lizhi[-_ ]?task)$/i

/**
 * 按本轮任务码去掉任务单：网页把围栏 / 语言标记渲染丢了时（Grok 写成正文段落、Gemini 无语言代码块、
 * 代码块标题变成一行「代码段 / Lizhi-task」），单独一行 #任务码 后面紧跟的 JSON 连同包着它的围栏与标题一起去掉。
 */
export function stripCodeTask(md: string, code?: string): string {
  if (!code || !md.includes(code) && !md.toUpperCase().includes(code.toUpperCase())) return md
  const re = new RegExp(`(^|\\n)[ \\t>]*#[ \\t]*${code}[ \\t]*(?=\\n|$)`, 'gi')
  let s = md
  for (let guard = 0; guard < 20; guard++) {
    const m = re.exec(s)
    if (!m) break
    let start = m.index + (m[1] ? m[1].length : 0)
    let k = m.index + m[0].length
    while (k < s.length && /[\s`]/.test(s[k]!)) k++
    let end = s[k] === '{' || s[k] === '[' ? balancedEnd(s, k) : m.index + m[0].length
    const before = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n`]*\n\s*$/.exec(s.slice(0, start))
    if (before) start = before.index + (before[1] ? before[1].length : 0)
    const label = /(^|\n)([^\n]{1,20})\n\s*$/.exec(s.slice(0, start))
    if (label && CODE_LABEL.test(label[2]!.trim())) start = label.index + (label[1] ? label[1].length : 0)
    const after = /^[ \t]*\n?[ \t]{0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/.exec(s.slice(end))
    if (after) end += after[0].length
    s = s.slice(0, start) + s.slice(end)
    re.lastIndex = start
  }
  return s.replace(/\n{3,}/g, '\n\n')
}

/** 单独一行的占位符任务码（#任务码 / #本轮6位码 / #K7P2QX …） */
const PLACEHOLDER_LINE = new RegExp(`(^|\\n)[ \\t>]*#[ \\t]*${PLACEHOLDER_CODE_SOURCE}[ \\t]*(?=\\n|$)`, 'gi')
/** 代码块正文以占位符任务码开头、后面紧跟 JSON */
const PLACEHOLDER_CODE_BLOCK = new RegExp(`^\\s*#[ \\t]*${PLACEHOLDER_CODE_SOURCE}[ \\t]*\\n\\s*[\\[{]`, 'i')

/**
 * 去掉 AI 把任务码写成占位符的任务单（单独一行 #占位符，后面紧跟 JSON）：它们不派单，由「未派单」提示卡代替显示。
 * 只有占位符行后面紧跟 JSON 才去掉，正文里提到占位符的句子不动。
 */
export function stripPlaceholderTask(md: string): string {
  if (!/#/.test(md)) return md
  const re = new RegExp(PLACEHOLDER_LINE.source, 'gi')
  let s = md
  for (let guard = 0; guard < 20; guard++) {
    const m = re.exec(s)
    if (!m) break
    let start = m.index + (m[1] ? m[1].length : 0)
    let k = m.index + m[0].length
    while (k < s.length && /[\s`]/.test(s[k]!)) k++
    if (s[k] !== '{' && s[k] !== '[') {
      re.lastIndex = m.index + m[0].length
      continue
    }
    let end = balancedEnd(s, k)
    const before = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n`]*\n\s*$/.exec(s.slice(0, start))
    if (before) start = before.index + (before[1] ? before[1].length : 0)
    const label = /(^|\n)([^\n]{1,20})\n\s*$/.exec(s.slice(0, start))
    if (label && CODE_LABEL.test(label[2]!.trim())) start = label.index + (label[1] ? label[1].length : 0)
    const after = /^[ \t]*\n?[ \t]{0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/.exec(s.slice(end))
    if (after) end += after[0].length
    s = s.slice(0, start) + s.slice(end)
    re.lastIndex = start
  }
  return s === md ? md : s.replace(/\n{3,}/g, '\n\n')
}

/**
 * 本轮标记行（AI 照抄时不显示）：【荔枝 · 本轮直接回答】【荔枝 · 任务码 XXXXXX · 如需派单：lizhi-task 代码块第一行写 #XXXXXX】
 * 【荔枝 · 任务码 XXXXXX · 必须派单：…】，以及旧版「任务单第一行写 #XXXXXX · 必须派单」等行文
 */
const MARK_LINE = /(^|\n)[ \t>*]*【荔枝\s*·\s*(本轮直接回答|任务码[^】\n]{0,100}|本轮任务码[^】\n]{0,100})】[ \t*]*(?=\n|$)/g
/** 同上，但标记后面同一行还接着 AI 的正文（Grok 照抄时出现过）：只去掉行首的标记 */
const MARK_PREFIX = /(^|\n)([ \t>]*)\**【荔枝\s*·\s*(?:本轮直接回答|任务码[^】\n]{0,100}|本轮任务码[^】\n]{0,100})】\**[ \t]*(?=\S)/g

/**
 * 对话框里 assistant 消息实际显示的块：去回显、去广告、去任务单。没有变化时返回原数组（便于 memo）。
 * fallbackSent：旧消息没有 sentText 时，用它前面那条用户消息的原文代替。
 */
export function displayBlocks(m: Pick<LzMessage, 'blocks' | 'sentText' | 'rawText'> & { taskCode?: string }, fallbackSent?: string): LzBlock[] {
  const sent = m.sentText ?? fallbackSent ?? ''
  let blocks = stripEcho(m.blocks, sent, m.rawText)
  let changed = blocks !== m.blocks
  const fi = blocks.findIndex((b) => b.kind === 'markdown')
  if (fi >= 0 && blocks.slice(0, fi).every((b) => b.kind === 'thinking' || b.kind === 'search')) {
    const fb = blocks[fi] as Extract<LzBlock, { kind: 'markdown' }>
    const lines = fb.text.split('\n')
    let k = 0
    while (k < lines.length && (!lines[k]!.trim() || SPEAKER.test(bare(lines[k]!)))) k++
    if (k > 0 && lines.slice(0, k).some((l) => l.trim()) && k < lines.length) {
      blocks = [...blocks]
      blocks[fi] = { ...fb, text: lines.slice(k).join('\n') }
      changed = true
    }
  }
  const out: LzBlock[] = []
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!
    if (
      b.kind === 'code' &&
      (isTaskLang(b.lang) || (m.taskCode && new RegExp(`^\\s*#\\s*${m.taskCode}\\s*(\\n|$)`, 'i').test(b.code)) || PLACEHOLDER_CODE_BLOCK.test(b.code))
    ) {
      changed = true
      continue
    }
    if (b.kind === 'markdown') {
      // AI 照抄了荔枝给它的本轮标记（【荔枝 · 本轮直接回答】【荔枝 · 任务码 XXXXXX】）：不显示
      let t = stripPlaceholderTask(stripCodeTask(stripTaskBlocks(b.text), m.taskCode)).replace(MARK_LINE, '$1').replace(MARK_PREFIX, '$1$2')
      // 去掉标记后开头留下的空行
      if (t !== b.text) t = t.replace(/^(?:[ \t]*\n)+/, '')
      if (i === blocks.length - 1 || !blocks.slice(i + 1).some((x) => x.kind === 'markdown')) t = stripUpsell(t)
      if (t !== b.text) {
        changed = true
        if (!t.trim()) continue
        out.push({ ...b, text: t })
        continue
      }
    }
    out.push(b)
  }
  if (!changed) return m.blocks
  blocks = out
  return blocks
}
