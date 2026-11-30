/**
 * 任务单（```lizhi-task JSON）解析。纯函数，无 Electron 依赖。
 *
 * 容错：
 * - 代码块语言 lizhi-task / json / json5 / js / javascript / 无语言（后几种必须形似任务单才认）
 * - ``` 与 ~~~ 围栏、围栏未闭合、没有围栏但有一行 `lizhi-task` 后跟 JSON
 * - 尾逗号、注释、单引号、未加引号的键、字符串里的裸换行 / 未转义双引号、True/False/None、中文引号
 * - 单个对象、数组、{ "tasks": [...] }
 */
import type { LzMessage, TaskEnvelope } from '@shared/types'
import { EXAMPLE_TASKS, isPlaceholderCode } from '../../shared/taskcode'

export const TASK_FENCE_LANG = 'lizhi-task'

const STRONG_LANGS = new Set(['lizhi-task', 'lizhi_task', 'lizhitask', 'lizhi'])
const WEAK_LANGS = new Set(['', 'json', 'json5', 'jsonc', 'js', 'javascript', 'ts', 'typescript', 'text', 'plaintext'])

export interface FencedBlock {
  lang: string
  info: string
  body: string
  /** 在原文中的起止偏移（含围栏） */
  start: number
  end: number
}

/** 扫描 markdown 中的围栏代码块（支持 ``` / ~~~，未闭合时取到文末） */
export function scanFencedBlocks(md: string): FencedBlock[] {
  const out: FencedBlock[] = []
  const lines = md.split('\n')
  let offset = 0
  let i = 0
  const lineStarts: number[] = []
  for (const l of lines) {
    lineStarts.push(offset)
    offset += l.length + 1
  }
  while (i < lines.length) {
    const m = /^(\s{0,3}(?:>\s*)?)(`{3,}|~{3,})\s*([^`\n]*)$/.exec(lines[i])
    if (!m) {
      i++
      continue
    }
    const fence = m[2]
    const info = m[3].trim()
    const lang = (info.split(/\s+/)[0] || '').toLowerCase()
    const start = lineStarts[i]
    const body: string[] = []
    let j = i + 1
    let closed = false
    while (j < lines.length) {
      const c = /^\s{0,3}(?:>\s*)?(`{3,}|~{3,})\s*$/.exec(lines[j])
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) {
        closed = true
        break
      }
      body.push(lines[j])
      j++
    }
    const end = closed ? lineStarts[j] + lines[j].length : md.length
    out.push({ lang, info, body: body.join('\n'), start, end })
    i = closed ? j + 1 : lines.length
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 宽松 JSON                                                           */
/* ------------------------------------------------------------------ */

/** 把 JS 风格 / 有瑕疵的 JSON 转为合法 JSON 文本（尽力而为） */
export function looseToJson(src: string): string {
  let s = src.replace(/^\uFEFF/, '')
  let out = ''
  let i = 0
  const n = s.length
  const lastSig = () => {
    for (let k = out.length - 1; k >= 0; k--) if (!/\s/.test(out[k])) return out[k]
    return ''
  }
  const nextSig = (from: number) => {
    let k = from
    while (k < n) {
      if (/\s/.test(s[k])) k++
      else if (s[k] === '/' && s[k + 1] === '/') {
        while (k < n && s[k] !== '\n') k++
      } else if (s[k] === '/' && s[k + 1] === '*') {
        const e = s.indexOf('*/', k + 2)
        k = e === -1 ? n : e + 2
      } else return s[k]
    }
    return ''
  }
  while (i < n) {
    const ch = s[i]
    if (ch === '"' || ch === "'") {
      const q = ch
      let str = ''
      i++
      while (i < n) {
        const c = s[i]
        if (c === '\\') {
          const nx = s[i + 1]
          if (nx === "'" && q === "'") str += "'"
          else if (nx === undefined) str += '\\\\'
          else str += '\\' + nx
          i += 2
          continue
        }
        if (c === q) {
          // 双引号字符串里未转义的引号：后面不是 , } ] : 则视为内容
          if (q === '"') {
            const ns = nextSig(i + 1)
            if (ns && !',}]:'.includes(ns)) {
              str += '\\"'
              i++
              continue
            }
          }
          break
        }
        if (c === '"' && q === "'") str += '\\"'
        else if (c === '\n') str += '\\n'
        else if (c === '\r') str += '\\r'
        else if (c === '\t') str += '\\t'
        else str += c
        i++
      }
      i++
      out += '"' + str + '"'
      continue
    }
    if (ch === '/' && s[i + 1] === '/') {
      while (i < n && s[i] !== '\n') i++
      continue
    }
    if (ch === '/' && s[i + 1] === '*') {
      const e = s.indexOf('*/', i + 2)
      i = e === -1 ? n : e + 2
      continue
    }
    if (ch === ',') {
      const ns = nextSig(i + 1)
      if (ns === '}' || ns === ']' || ns === '') {
        i++
        continue
      }
      out += ch
      i++
      continue
    }
    if (/[A-Za-z_$\u4e00-\u9fa5]/.test(ch)) {
      let j = i
      while (j < n && /[\w$\-\u4e00-\u9fa5]/.test(s[j])) j++
      const word = s.slice(i, j)
      const prev = lastSig()
      if ((prev === '{' || prev === ',') && nextSig(j) === ':') out += JSON.stringify(word)
      else if (word === 'True' || word === 'False' || word === 'None' || word === 'undefined') out += word === 'True' ? 'true' : word === 'False' ? 'false' : 'null'
      else out += word
      i = j
      continue
    }
    out += ch
    i++
  }
  s = out
  return s
}

/** 截取第一个 { / [ 到与之配对的结束（忽略字符串里的括号） */
export function extractBalanced(s: string, from = 0): string | null {
  let start = -1
  for (let k = from; k < s.length; k++) {
    if (s[k] === '{' || s[k] === '[') {
      start = k
      break
    }
  }
  if (start === -1) return null
  const stack: string[] = []
  let q: string | null = null
  for (let k = start; k < s.length; k++) {
    const c = s[k]
    if (q) {
      if (c === '\\') k++
      else if (c === q) q = null
      continue
    }
    if (c === '"' || c === "'") q = c
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']')
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return s.slice(start, k + 1)
      if (!stack.length) return s.slice(start, k + 1)
    }
  }
  return s.slice(start)
}

/** 宽松解析；失败返回 undefined */
export function parseLooseJson(text: string): unknown {
  const t = text.trim()
  if (!t) return undefined
  const attempts: string[] = [t]
  const bal = extractBalanced(t)
  if (bal && bal !== t) attempts.push(bal)
  for (const a of [...attempts]) {
    if (!a.includes('"') && /[“”]/.test(a)) attempts.push(a.replace(/[“”]/g, '"'))
  }
  for (const a of attempts) {
    try {
      return JSON.parse(a)
    } catch {
      /* 继续 */
    }
    try {
      return JSON.parse(looseToJson(a))
    } catch {
      /* 继续 */
    }
    // 未闭合的数组 / 对象：补齐括号
    try {
      const fixed = looseToJson(closeBrackets(a))
      return JSON.parse(fixed)
    } catch {
      /* 继续 */
    }
  }
  return undefined
}

function closeBrackets(s: string): string {
  const stack: string[] = []
  let q: string | null = null
  for (let k = 0; k < s.length; k++) {
    const c = s[k]
    if (q) {
      if (c === '\\') k++
      else if (c === q) q = null
      continue
    }
    if (c === '"' || c === "'") q = c
    else if (c === '{') stack.push('}')
    else if (c === '[') stack.push(']')
    else if (c === '}' || c === ']') stack.pop()
  }
  return (q ? s + q : s) + stack.reverse().join('')
}

/* ------------------------------------------------------------------ */
/* 归一化                                                              */
/* ------------------------------------------------------------------ */

function str(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

function pick(o: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]
  return undefined
}

function toSteps(v: unknown): string[] | undefined {
  if (v == null) return undefined
  let arr: string[] = []
  if (Array.isArray(v)) {
    for (const s of v) {
      if (typeof s === 'string' || typeof s === 'number') arr.push(String(s).trim())
      else if (s && typeof s === 'object') {
        const o = s as Record<string, unknown>
        let t = str(pick(o, ['action', 'step', 'content', 'description', 'desc', 'title', 'name', 'task']))
        const cmd = str(pick(o, ['command', 'cmd']))
        if (cmd) t = t ? `${t}（命令：${cmd}）` : cmd
        const exp = str(pick(o, ['expected_output', 'expected']))
        if (exp) t += `（预期：${exp}）`
        if (t) arr.push(t)
      }
    }
  } else if (typeof v === 'string') {
    arr = v
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, '').trim())
      .filter(Boolean)
  }
  arr = arr.filter(Boolean)
  return arr.length ? arr : undefined
}

function toStrList(v: unknown): string[] | undefined {
  if (v == null || v === '') return undefined
  const arr = Array.isArray(v) ? v.map(str) : typeof v === 'string' ? v.split(/[,，、;；]/).map((x) => x.trim()) : typeof v === 'number' ? [String(v)] : []
  const r = arr.filter(Boolean)
  return r.length ? r : undefined
}

/** 把任意对象归一化为 TaskEnvelope；不像任务单返回 null */
export function normalizeEnvelope(raw: unknown): TaskEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  let goal = str(pick(o, ['goal', 'objective', 'description', 'desc', 'task', 'prompt', 'instruction', '目标']))
  let title = str(pick(o, ['title', 'name', 'summary', '标题']))
  if (!goal && !title) return null
  if (!title) title = goal.length > 40 ? goal.slice(0, 40) + '…' : goal
  if (!goal) goal = title
  const env: TaskEnvelope = { title, goal }
  const steps = toSteps(pick(o, ['steps', 'plan', '步骤']))
  if (steps) env.steps = steps
  const agent = str(pick(o, ['agent', 'agent_id', 'agentId', 'executor', 'assignee', 'to']))
  if (agent) env.agent = agent
  const cwd = str(pick(o, ['cwd', 'workdir', 'working_dir', 'workingDir', 'dir', 'directory']))
  if (cwd) env.cwd = cwd
  const acc = pick(o, ['acceptance', 'acceptance_criteria', 'acceptanceCriteria', 'expected', 'expected_output', 'done_when', '验收'])
  const accStr = Array.isArray(acc) ? acc.map(str).filter(Boolean).join('；') : str(acc)
  if (accStr) env.acceptance = accStr
  const deps = toStrList(pick(o, ['depends_on', 'dependsOn', 'depends', 'after', 'dependencies']))
  if (deps) env.depends_on = deps
  const tg = toStrList(pick(o, ['targets', 'target', 'files', 'paths']))
  if (tg) env.targets = tg
  const ro = pick(o, ['readonly', 'readOnly', 'read_only'])
  if (ro === true || ro === 'true') env.readonly = true
  return env
}

function flatten(v: unknown): unknown[] {
  if (Array.isArray(v)) return v.flatMap((x) => (Array.isArray(x) ? x : [x]))
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    for (const k of ['tasks', 'envelopes', 'lizhi_tasks', 'lizhi-task', 'items']) if (Array.isArray(o[k])) return o[k] as unknown[]
    if (o.task && typeof o.task === 'object' && !Array.isArray(o.task)) return [o.task]
    return [o]
  }
  return []
}

/** 弱匹配（json/js 代码块）必须明确像任务单：有 goal/objective，且有 title 或 steps */
function looksLikeTask(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  if (o.type === 'lizhi-task' || o.kind === 'lizhi-task') return true
  const hasGoal = typeof o.goal === 'string' || typeof o.objective === 'string'
  const hasMore = typeof o.title === 'string' || Array.isArray(o.steps) || o.depends_on !== undefined || typeof o.agent === 'string'
  return hasGoal && hasMore
}

/** AI 输出了空任务单（[] / {"tasks":[]}）：表示本轮不派单，静默忽略 */
const EMPTY = Symbol('empty')
function blockEnvelopes(body: string, strong: boolean): TaskEnvelope[] | null {
  const parsed = parseLooseJson(body)
  if (parsed === undefined) return null
  if (flatten(parsed).length === 0) return Object.assign([] as TaskEnvelope[], { [EMPTY]: true })
  const items = flatten(parsed)
  if (!strong && !items.some(looksLikeTask)) return null
  const out: TaskEnvelope[] = []
  for (const it of items) {
    if (!strong && !looksLikeTask(it)) continue
    const e = normalizeEnvelope(it)
    if (e) out.push(e)
  }
  return out
}

export interface ParseResult {
  envelopes: TaskEnvelope[]
  /** 明确是任务单代码块但解析失败的原因 */
  errors: string[]
  /** 去掉任务单代码块后的正文 */
  clean: string
  /** 指定任务码时：缺少任务码 / 任务码不符而被忽略的任务单块数（占位符示例不计） */
  missingCode: number
  wrongCode: number
  /**
   * 指定任务码时：AI 自己写的、但首行把任务码写成占位符（#任务码 / #本轮6位码 / #K7P2QX …）的任务单块数。
   * 回显 / 照抄的协议示例不计（见 echoExample），仍静默。
   */
  placeholderCode: number
  /** 上述占位符任务单里解析出的任务（不自动派发；用户点「确认派单」后才派） */
  placeholderEnvelopes: TaskEnvelope[]
  /** 首行是占位符、内容就是协议示例的块数（回显，静默丢弃） */
  echoExample: number
}

export interface ParseOptions {
  /** 本轮一次性任务码：给了就只接受第一行写着 #code 的任务单 */
  code?: string
  /** 用户确认派单：把 AI 自写的占位符任务单当作写了本轮码（协议示例回显仍不算） */
  placeholderAsCode?: boolean
}

/** 解析出的任务是不是协议示例（AI 回显 / 原样照抄示例） */
export function isExampleEnvelopes(envs: TaskEnvelope[]): boolean {
  if (!envs.length) return false
  const key = (t: string) => t.replace(/\s+/g, '').toLowerCase()
  const titles = new Set(EXAMPLE_TASKS.map((e) => key(e.title)))
  const goals = new Set(EXAMPLE_TASKS.map((e) => key(e.goal)))
  return envs.every((e) => titles.has(key(e.title)) || goals.has(key(e.goal)))
}

/** 任务单块里写的任务码：围栏信息里的 #XXXX / 正文第一行 #XXXX；返回码与去掉码行后的正文 */
function splitCode(info: string, body: string): { code: string | null; body: string } {
  const fromInfo = /lizhi[-_]?task\s+#?\s*([^\s`]{1,16})/i.exec(info)
  const lines = body.split('\n')
  let i = 0
  while (i < lines.length && !lines[i].trim()) i++
  const first = lines[i]?.trim() ?? ''
  const m = /^#\s*([^\s{\[]{1,16})\s*$/.exec(first)
  if (m) return { code: m[1], body: lines.slice(i + 1).join('\n') }
  return { code: fromInfo ? fromInfo[1].replace(/^#/, '') : null, body }
}

function isPlaceholder(code: string): boolean {
  return isPlaceholderCode(code)
}

/** 解析并返回详情（任务单、错误、去掉任务单后的正文） */
export function parseTaskEnvelopesDetailed(markdown: string, opts: ParseOptions = {}): ParseResult {
  const md = (markdown ?? '').replace(/\r\n/g, '\n')
  const want = opts.code?.toUpperCase()
  const envelopes: TaskEnvelope[] = []
  const errors: string[] = []
  const cuts: [number, number][] = []
  let missingCode = 0
  let wrongCode = 0
  let placeholderCode = 0
  let echoExample = 0
  const placeholderEnvelopes: TaskEnvelope[] = []
  /** 首行是占位符的任务单：区分「协议示例回显」（静默）和「AI 自写」（记下来，等用户确认）；返回是否认作任务单 */
  const onPlaceholder = (body: string, strong: boolean): boolean => {
    const r = blockEnvelopes(body, strong)
    if (!r || !r.length) return strong
    if (isExampleEnvelopes(r)) {
      echoExample++
      return true
    }
    placeholderCode++
    placeholderEnvelopes.push(...r)
    return true
  }
  /** 任务码检查：通过返回去掉码行的正文，不通过返回 null（cut 表示虽不通过但仍是任务单，要从正文里去掉） */
  let cutWeak = false
  const gate = (info: string, body: string, strong: boolean): string | null => {
    cutWeak = false
    if (!want) return body
    const r = splitCode(info, body)
    if (r.code && r.code.toUpperCase() === want) return r.body
    if (r.code && isPlaceholder(r.code)) {
      // 弱匹配（无语言 / json 代码块）也认：网页可能把 lizhi-task 语言标记渲染丢了
      if (onPlaceholder(r.body, strong) && !strong) cutWeak = true
      return null
    }
    if (!strong) return null
    if (!r.code) missingCode++
    else wrongCode++
    return null
  }
  const blocks = scanFencedBlocks(md)
  for (const b of blocks) {
    const strong = STRONG_LANGS.has(b.lang) || /lizhi[-_]?task/i.test(b.info)
    if (!strong && !WEAK_LANGS.has(b.lang)) continue
    const body = gate(b.info, b.body, strong)
    if (body === null) {
      if (strong || cutWeak) cuts.push([b.start, b.end])
      continue
    }
    const r = blockEnvelopes(body, strong || !!want)
    if (r && r.length) {
      envelopes.push(...r)
      cuts.push([b.start, b.end])
    } else if (r && (r as unknown as Record<symbol, boolean>)[EMPTY]) {
      cuts.push([b.start, b.end])
    } else if (strong) {
      errors.push(r ? '任务单里没有可执行的任务（缺少 title / goal）' : '任务单 JSON 解析失败')
      cuts.push([b.start, b.end])
    }
  }
  // 没有围栏：一行 `lizhi-task` 后直接跟 JSON（网页渲染后围栏丢失时，中间可能夹着反引号和任务码行）
  if (!blocks.some((b) => STRONG_LANGS.has(b.lang) || /lizhi[-_]?task/i.test(b.info))) {
    const re = /(^|\n)\s*`?lizhi[-_]?task`?\s*[:：]?\s*\n?/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(md))) {
      const from = m.index + m[0].length
      if (cuts.some(([s, e]) => from >= s && from <= e)) continue
      const bal = extractBalanced(md, from)
      if (!bal) continue
      const at = md.indexOf(bal, from)
      const gap = md.slice(from, at)
      const g = /^[\s`]*(?:#\s*([^\s`{\[]{1,16})[ \t]*\n)?[\s`]*$/.exec(gap)
      if (!g) continue
      if (want) {
        const code = g[1]
        if (!code || code.toUpperCase() !== want) {
          if (!code) missingCode++
          else if (!isPlaceholder(code)) wrongCode++
          else if (onPlaceholder(bal, true)) {
            const s = m.index + (m[1] ? m[1].length : 0)
            cuts.push([s, at + bal.length])
            re.lastIndex = at + bal.length
          }
          continue
        }
      }
      const r = blockEnvelopes(bal, true)
      if (r && r.length) {
        envelopes.push(...r)
        const s = m.index + (m[1] ? m[1].length : 0)
        cuts.push([s, at + bal.length])
        re.lastIndex = at + bal.length
      }
    }
  }
  // 任务码锚点：网页把围栏 / 语言标记渲染丢了（写成正文段落、无语言代码块、代码块标题变成一行文字），
  // 只要单独一行写着 #本轮任务码、后面紧跟 JSON，就认作任务单。任务码每轮随机，不会误伤普通对话。
  if (want) {
    const re = new RegExp(`(^|\\n)[ \\t>]*#[ \\t]*${want}[ \\t]*(?=\\n|$)`, 'gi')
    let m: RegExpExecArray | null
    while ((m = re.exec(md))) {
      const lineStart = m.index + (m[1] ? m[1].length : 0)
      const from = m.index + m[0].length
      if (cuts.some(([s, e]) => lineStart >= s && lineStart < e)) continue
      const bal = extractBalanced(md, from)
      const at = bal ? md.indexOf(bal, from) : -1
      if (!bal || !/^[\s`]*$/.test(md.slice(from, at))) {
        // 只有一行「#本轮码」、后面不是 JSON（没收到协议的 AI 把码当成了回复格式）：不报错，只去掉这一行；
        // 后面紧跟的是 { / [ 开头但解析不了的 JSON，才算写坏了的任务单
        const next = /^[\s`]*(\S)?/.exec(md.slice(from))?.[1]
        if (next === '{' || next === '[') errors.push('写了本轮任务码，但后面没有 JSON 任务单')
        cuts.push([lineStart, from])
        continue
      }
      const r = blockEnvelopes(bal, true)
      let start = lineStart
      let end = at + bal.length
      // 连同包着它的无语言围栏一起去掉
      const before = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n`]*\n[\s]*$/.exec(md.slice(0, lineStart))
      if (before) start = before.index + (before[1] ? before[1].length : 0)
      const after = /^[ \t]*\n?[ \t]{0,3}(`{3,}|~{3,})[ \t]*(?=\n|$)/.exec(md.slice(end))
      if (after) end += after[0].length
      if (r && r.length) envelopes.push(...r)
      else if (r && (r as unknown as Record<symbol, boolean>)[EMPTY]) {
        /* 空任务单：不派单 */
      } else errors.push(r ? '任务单里没有可执行的任务（缺少 title / goal）' : '任务单 JSON 解析失败')
      cuts.push([start, end])
      re.lastIndex = end
    }
  }
  cuts.sort((a, b) => a[0] - b[0])
  let clean = ''
  let pos = 0
  for (const [s, e] of cuts) {
    if (s < pos) continue
    clean += md.slice(pos, s)
    pos = e
  }
  clean += md.slice(pos)
  if (opts.placeholderAsCode && placeholderEnvelopes.length) envelopes.push(...placeholderEnvelopes)
  return {
    envelopes,
    errors,
    clean: clean.replace(/\n{3,}/g, '\n\n').trim(),
    missingCode,
    wrongCode,
    placeholderCode,
    placeholderEnvelopes,
    echoExample
  }
}

/** 从回复 markdown 中解析任务单 */
export function parseTaskEnvelopes(markdown: string): TaskEnvelope[] {
  return parseTaskEnvelopesDetailed(markdown).envelopes
}

/** 去掉任务单代码块（渲染时可用） */
export function stripTaskEnvelopes(markdown: string): string {
  return parseTaskEnvelopesDetailed(markdown).clean
}

/** 把 assistant 消息的 markdown / code 块拼回 markdown，用于解析任务单 */
export function messageToMarkdown(msg: Pick<LzMessage, 'blocks'>): string {
  const parts: string[] = []
  for (const b of msg.blocks ?? []) {
    if (b.kind === 'markdown') parts.push(b.text)
    else if (b.kind === 'code') parts.push('```' + (b.lang || '') + '\n' + b.code + '\n```')
    else if (b.kind === 'artifact' && (b.type === 'code' || b.type === 'markdown') && /lizhi[-_]?task|json/i.test(b.lang ?? '')) {
      parts.push('```' + (b.lang || '') + '\n' + b.source + '\n```')
    }
  }
  return parts.join('\n\n')
}
