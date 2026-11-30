/**
 * ACP（Agent Client Protocol v1）编解码：stdio 上逐行 JSON-RPC 2.0。
 * 纯函数 / 无 Electron 依赖，便于单测。
 */
import { StringDecoder } from 'node:string_decoder'
import type { ExecutorEvent } from '../../contracts'

export type RpcId = number | string

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

export interface RpcRequest {
  jsonrpc: '2.0'
  id: RpcId
  method: string
  params?: any
}
export interface RpcNotification {
  jsonrpc: '2.0'
  method: string
  params?: any
}
export interface RpcResponse {
  jsonrpc: '2.0'
  id: RpcId | null
  result?: any
  error?: RpcError
}
export type RpcMessage = RpcRequest | RpcNotification | RpcResponse

export const ACP_PROTOCOL_VERSION = 1

/** 标准 JSON-RPC 错误码 */
export const RPC_ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603
} as const

/** 一条消息 = 一行 JSON（不允许内嵌换行，JSON.stringify 默认即无换行） */
export function encodeMessage(msg: RpcMessage): string {
  return JSON.stringify(msg) + '\n'
}

export function makeRequest(id: RpcId, method: string, params?: unknown): RpcRequest {
  return params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params }
}
export function makeNotification(method: string, params?: unknown): RpcNotification {
  return params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }
}
export function makeResult(id: RpcId, result: unknown): RpcResponse {
  return { jsonrpc: '2.0', id, result: result === undefined ? null : result }
}
export function makeError(id: RpcId | null, code: number, message: string, data?: unknown): RpcResponse {
  return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } }
}

export type MessageKind = 'request' | 'notification' | 'response' | 'invalid'

export function classify(msg: unknown): MessageKind {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return 'invalid'
  const m = msg as Record<string, unknown>
  const hasId = 'id' in m && (typeof m.id === 'number' || typeof m.id === 'string')
  if (typeof m.method === 'string') return hasId ? 'request' : 'notification'
  if ('id' in m && ('result' in m || 'error' in m)) return 'response'
  return 'invalid'
}

/** 按行切分 stdout，跨 chunk 的半行与多字节 UTF-8 字符都能正确拼接 */
export class LineDecoder {
  private buf = ''
  private readonly decoder = new StringDecoder('utf8')
  /** 非 JSON 行（某些 Agent 会在 stdout 打日志） */
  onInvalidLine?: (line: string) => void

  push(chunk: Buffer | string): unknown[] {
    this.buf += typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    const out: unknown[] = []
    let idx: number
    while ((idx = this.buf.indexOf('\n')) !== -1) {
      const line = this.buf.slice(0, idx).replace(/\r$/, '')
      this.buf = this.buf.slice(idx + 1)
      this.parseLine(line, out)
    }
    return out
  }

  /** 流结束时把最后一行（无换行结尾）也解析掉 */
  end(): unknown[] {
    this.buf += this.decoder.end()
    const out: unknown[] = []
    const line = this.buf
    this.buf = ''
    this.parseLine(line, out)
    return out
  }

  private parseLine(line: string, out: unknown[]): void {
    const t = line.trim()
    if (!t) return
    try {
      out.push(JSON.parse(t))
    } catch {
      this.onInvalidLine?.(t)
    }
  }
}

/** 把 JSON-RPC 错误变成可读的中文错误 */
export function rpcErrorText(method: string, err: RpcError | undefined): string {
  const e = err || { code: 0, message: '未知错误' }
  let detail = ''
  const d = e.data as any
  if (d && typeof d === 'object') detail = String(d.details ?? d.message ?? '')
  else if (typeof d === 'string') detail = d
  return `ACP ${method} 失败：${e.message || '未知错误'}` + (detail ? `（${detail}）` : '')
}

/* ------------------------------------------------------------------ */
/* 内容块                                                              */
/* ------------------------------------------------------------------ */

/** 从 ACP ContentBlock / ToolCallContent（可嵌套、可为数组）中提取纯文本 */
export function contentText(c: unknown): string {
  if (c == null) return ''
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(contentText).join('')
  if (typeof c === 'object') {
    const o = c as Record<string, any>
    if (o.type === 'text') return typeof o.text === 'string' ? o.text : ''
    if (o.type === 'resource' && o.resource && typeof o.resource.text === 'string') return o.resource.text
    if (o.type === 'resource_link') return o.uri ? `[${o.name || o.uri}](${o.uri})` : ''
    if (o.type === 'diff' || o.type === 'terminal') return ''
    if ('content' in o) return contentText(o.content)
  }
  return ''
}

/* ------------------------------------------------------------------ */
/* session/update → ExecutorEvent                                      */
/* ------------------------------------------------------------------ */

export interface ToolTrack {
  title: string
  kind?: string
  status: 'pending' | 'running' | 'done' | 'error'
  /** 已上报过的 diff（path + 新内容长度 + 头尾）用于去重 */
  diffs: Set<string>
}

/** 每个会话一份，跨多次 update 记住工具标题等 */
export interface SessionMapState {
  tools: Map<string, ToolTrack>
  /** 累积的 agent 正文，用于最终汇报 */
  message: string
  thinking: string
}

export function newSessionMapState(): SessionMapState {
  return { tools: new Map(), message: '', thinking: '' }
}

export function mapToolStatus(s: unknown): ToolTrack['status'] | undefined {
  switch (s) {
    case 'pending':
      return 'pending'
    case 'in_progress':
      return 'running'
    case 'completed':
      return 'done'
    case 'failed':
      return 'error'
    default:
      return undefined
  }
}

function diffKey(path: string, newText: string): string {
  return `${path}\u0000${newText.length}\u0000${newText.slice(0, 64)}\u0000${newText.slice(-64)}`
}

/** 从 rawInput 里找出命令 / 路径之类的可读摘要 */
export function rawInputSummary(raw: unknown): string {
  if (raw == null) return ''
  if (typeof raw === 'string') return raw
  if (typeof raw !== 'object') return String(raw)
  const o = raw as Record<string, any>
  const cmd = o.command ?? o.cmd ?? o.script
  if (typeof cmd === 'string') return cmd
  if (Array.isArray(cmd)) return cmd.map(String).join(' ')
  const p = o.path ?? o.file_path ?? o.filePath ?? o.abs_path ?? o.pattern ?? o.url ?? o.query
  if (typeof p === 'string') return p
  try {
    return JSON.stringify(o).slice(0, 500)
  } catch {
    return ''
  }
}

/** 权限请求 / 工具调用里的命令文本（用于危险命令识别） */
export function toolCallCommandText(toolCall: unknown): string {
  if (!toolCall || typeof toolCall !== 'object') return ''
  const tc = toolCall as Record<string, any>
  const parts: string[] = []
  const raw = rawInputSummary(tc.rawInput)
  if (raw) parts.push(raw)
  if (typeof tc.title === 'string') parts.push(tc.title)
  return parts.join('\n')
}

/**
 * 把一条 session/update 映射成执行器事件。
 * agent_message_chunk → message，agent_thought_chunk → thinking，tool_call/tool_call_update → tool（及 diff），plan → plan。
 */
export function mapSessionUpdate(update: unknown, st: SessionMapState): ExecutorEvent[] {
  if (!update || typeof update !== 'object') return []
  const u = update as Record<string, any>
  const kind = u.sessionUpdate
  const out: ExecutorEvent[] = []
  switch (kind) {
    case 'agent_message_chunk': {
      const t = contentText(u.content)
      if (t) {
        st.message += t
        out.push({ type: 'message', text: t })
      }
      break
    }
    case 'agent_thought_chunk': {
      const t = contentText(u.content)
      if (t) {
        st.thinking += t
        out.push({ type: 'thinking', text: t })
      }
      break
    }
    case 'tool_call':
    case 'tool_call_update': {
      const id = String(u.toolCallId ?? `tool-${st.tools.size + 1}`)
      let tr = st.tools.get(id)
      if (!tr) {
        tr = { title: '', status: 'pending', diffs: new Set() }
        st.tools.set(id, tr)
      }
      if (typeof u.title === 'string' && u.title) tr.title = u.title
      if (typeof u.kind === 'string' && u.kind) tr.kind = u.kind
      const s = mapToolStatus(u.status)
      if (s) tr.status = s
      else if (kind === 'tool_call' && !u.status) tr.status = 'pending'
      const detailParts: string[] = []
      const raw = rawInputSummary(u.rawInput)
      if (raw) detailParts.push(raw)
      const text = contentText(Array.isArray(u.content) ? u.content.filter((c: any) => c?.type !== 'diff') : u.content)
      if (text) detailParts.push(text)
      if (Array.isArray(u.locations) && u.locations.length) {
        detailParts.push(
          u.locations
            .map((l: any) => (l && typeof l.path === 'string' ? (l.line ? `${l.path}:${l.line}` : l.path) : ''))
            .filter(Boolean)
            .join('\n')
        )
      }
      const ro = u.rawOutput
      if (!text && ro != null && (tr.status === 'done' || tr.status === 'error')) {
        const r = typeof ro === 'string' ? ro : rawInputSummary(ro)
        if (r) detailParts.push(r)
      }
      const detail = detailParts.filter(Boolean).join('\n').slice(0, 4000)
      out.push({
        type: 'tool',
        id,
        title: tr.title || tr.kind || '工具调用',
        status: tr.status,
        ...(detail ? { detail } : {})
      })
      if (Array.isArray(u.content)) {
        for (const c of u.content) {
          if (c && c.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string') {
            const k = diffKey(c.path, c.newText)
            if (tr.diffs.has(k)) continue
            tr.diffs.add(k)
            out.push({
              type: 'diff',
              path: c.path,
              newText: c.newText,
              ...(typeof c.oldText === 'string' ? { oldText: c.oldText } : {})
            })
          }
        }
      }
      break
    }
    case 'plan': {
      const entries = Array.isArray(u.entries) ? u.entries : []
      out.push({
        type: 'plan',
        entries: entries.map((e: any) => ({
          content: String(e?.content ?? ''),
          ...(e?.status ? { status: String(e.status) } : {})
        }))
      })
      break
    }
    case 'user_message_chunk':
    case 'available_commands_update':
    case 'current_mode_update':
    case 'config_option_update':
    case 'config_options_update':
    case 'session_info_update':
    case 'usage_update':
      break
    default:
      break
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 权限                                                                */
/* ------------------------------------------------------------------ */

export interface PermissionOption {
  optionId: string
  name?: string
  kind?: string
}

/** 按决策挑选权限选项 id；找不到返回 undefined（调用方回复 cancelled） */
export function pickPermissionOption(
  options: PermissionOption[] | undefined,
  decision: 'allow_once' | 'allow_always' | 'reject'
): string | undefined {
  const opts = Array.isArray(options) ? options : []
  const byKind = (k: string) => opts.find((o) => o && o.kind === k)?.optionId
  if (decision === 'allow_once') return byKind('allow_once') ?? byKind('allow_always') ?? opts.find((o) => /allow|yes|approve/i.test(`${o.kind ?? ''} ${o.optionId}`))?.optionId
  if (decision === 'allow_always') return byKind('allow_always') ?? byKind('allow_once') ?? opts.find((o) => /allow|yes|approve/i.test(`${o.kind ?? ''} ${o.optionId}`))?.optionId
  return byKind('reject_once') ?? byKind('reject_always') ?? opts.find((o) => /reject|deny|no/i.test(`${o.kind ?? ''} ${o.optionId}`))?.optionId
}

/* ------------------------------------------------------------------ */
/* 会话配置项（session/set_config_option）                              */
/* ------------------------------------------------------------------ */

export interface ConfigValueOption {
  value: string
  name?: string
  description?: string
}
export interface ConfigOption {
  id: string
  name?: string
  category?: string
  type?: string
  currentValue?: string
  options?: (ConfigValueOption | { group?: string; name?: string; options?: ConfigValueOption[] })[]
}

/** 展开分组后的全部可选值 */
export function flattenConfigValues(opt: ConfigOption): ConfigValueOption[] {
  const out: ConfigValueOption[] = []
  for (const o of opt.options ?? []) {
    if (!o) continue
    if (Array.isArray((o as any).options)) {
      for (const x of (o as any).options as ConfigValueOption[]) if (x && x.value != null) out.push({ ...x, value: String(x.value) })
    } else if ((o as any).value != null) {
      out.push({ ...(o as ConfigValueOption), value: String((o as any).value) })
    }
  }
  return out
}

const REASONING_SYNONYMS: Record<'low' | 'medium' | 'high', string[]> = {
  low: ['low', 'minimal', 'min', 'light', 'fast', '低'],
  medium: ['medium', 'med', 'normal', 'default', 'standard', 'balanced', '中'],
  high: ['high', 'max', 'xhigh', 'maximum', 'deep', 'think', '高']
}
const OFF_VALUES = ['off', 'none', 'disabled', 'no', 'false', '关闭']

function findConfig(options: ConfigOption[], test: (o: ConfigOption) => boolean): ConfigOption | undefined {
  return (options || []).find((o) => o && typeof o.id === 'string' && test(o))
}

/** 找推理强度配置项并匹配取值；没有该配置项返回 null */
export function matchReasoningValue(
  options: ConfigOption[] | undefined,
  level: 'low' | 'medium' | 'high'
): { configId: string; value: string } | null {
  const opt =
    findConfig(options ?? [], (o) => o.category === 'thought_level') ??
    findConfig(options ?? [], (o) => /reason|effort|thought|thinking|思考|推理/i.test(`${o.id} ${o.name ?? ''}`))
  if (!opt) return null
  const values = flattenConfigValues(opt)
  if (!values.length) return { configId: opt.id, value: level }
  const norm = (s: string | undefined) => String(s ?? '').toLowerCase().trim()
  for (const syn of REASONING_SYNONYMS[level]) {
    const hit = values.find((v) => norm(v.value) === syn || norm(v.name) === syn)
    if (hit) return { configId: opt.id, value: hit.value }
  }
  // 按位置取：去掉「关闭」后，low=第一个，high=最后一个，medium=中间
  const on = values.filter((v) => !OFF_VALUES.includes(norm(v.value)))
  const pool = on.length ? on : values
  const idx = level === 'low' ? 0 : level === 'high' ? pool.length - 1 : Math.floor((pool.length - 1) / 2)
  return { configId: opt.id, value: pool[idx].value }
}

/**
 * 找模型配置项并匹配取值。model 可以是取值本身、显示名，或 provider/model 形式
 * （DeepSeek Harness 的取值是 JSON 数组字符串，如 ["deepseek","deepseek-chat"]）。
 */
export function matchModelValue(options: ConfigOption[] | undefined, model: string): { configId: string; value: string } | null {
  const m = model.trim()
  if (!m) return null
  const opt =
    findConfig(options ?? [], (o) => o.category === 'model') ?? findConfig(options ?? [], (o) => /^model$/i.test(o.id) || /model|模型/i.test(o.name ?? ''))
  if (!opt) return null
  const values = flattenConfigValues(opt)
  const lower = m.toLowerCase()
  const asSlash = (v: string): string | null => {
    try {
      const arr = JSON.parse(v)
      if (Array.isArray(arr) && arr.every((x) => typeof x === 'string')) return arr.join('/')
    } catch {
      /* 非 JSON */
    }
    return null
  }
  const exact = values.find((v) => v.value === m)
  if (exact) return { configId: opt.id, value: exact.value }
  const bySlash = values.find((v) => (asSlash(v.value) ?? '').toLowerCase() === lower)
  if (bySlash) return { configId: opt.id, value: bySlash.value }
  const byName = values.find((v) => (v.name ?? '').toLowerCase() === lower)
  if (byName) return { configId: opt.id, value: byName.value }
  const bySuffix = values.find((v) => {
    const s = (asSlash(v.value) ?? v.value).toLowerCase()
    return s.endsWith('/' + lower) || s === lower
  })
  if (bySuffix) return { configId: opt.id, value: bySuffix.value }
  if (!values.length) return { configId: opt.id, value: m }
  // 取值都是 JSON 数组形式时，按 provider/model 构造
  if (m.includes('/') && values.some((v) => asSlash(v.value) !== null)) {
    const i = m.indexOf('/')
    return { configId: opt.id, value: JSON.stringify([m.slice(0, i), m.slice(i + 1)]) }
  }
  return null
}
