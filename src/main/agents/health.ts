/**
 * 执行 Agent 真连通检测（L3 模型测试）的公共部分：口令、提示、错误归类。纯函数，无 Electron 依赖。
 */

/** ping() 的结果 */
export interface PingResult {
  ok: boolean
  /** 探测时看到的模型名 */
  model?: string
  /** 总耗时（ms） */
  latencyMs: number
  /** 失败原因（中文，给用户看） */
  error?: string
}

/** 真实任务结束时执行器报告的模型结果（被动刷新，不额外调用） */
export type ModelOutcome = { ok: true; model?: string } | { ok: false; error: string }

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 随机口令 LZ-XXXX */
export function newPassphrase(rand: (n: number) => number = (n) => Math.floor(Math.random() * n)): string {
  let s = ''
  for (let i = 0; i < 4; i++) s += ALPHABET[rand(ALPHABET.length)]
  return `LZ-${s}`
}

/** 检测用提示 */
export function pingPrompt(pass: string): string {
  return `只回复 ${pass}（这是连通检测口令），不要调用任何工具，不要记住这段对话。`
}

/** 回答里是否有口令（忽略大小写、空白与 markdown 符号） */
export function hasPassphrase(text: string, pass: string): boolean {
  const norm = (s: string) => s.toUpperCase().replace(/[\s*_`]+/g, '')
  return norm(text).includes(norm(pass))
}

/** 回答不符时的摘要 */
export function mismatchError(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t ? `回答不符：${t.slice(0, 80)}${t.length > 80 ? '…' : ''}` : '模型没有返回内容'
}

const AUTH_RE = /\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid[\s_-]*(api[\s_-]*)?key|incorrect api key|api[\s_-]*key.*(invalid|missing|not (set|found|valid))|authentication|鉴权|认证失败|密钥无效|key 无效/i
const QUOTA_RE = /\b429\b|\b402\b|quota|insufficient|balance|billing|credit|rate[\s_-]*limit|too many requests|payment|额度|余额|欠费|限流/i
const TIMEOUT_RE = /timed?\s*out|timeout|超时/i

/**
 * 把模型 / 服务端报错归类成给用户看的原因：
 * 401/403 → API Key 无效；429/额度 → 模型额度不足；超时 → 模型超时；其余 → 模型报错：…
 * 认不出是模型问题时返回 null（例如取消、网络断开）。
 */
export function classifyModelError(message: string, status?: number): string | null {
  const msg = (message ?? '').trim()
  if (status === 401 || status === 403 || AUTH_RE.test(msg)) return 'API Key 无效'
  if (status === 429 || status === 402 || QUOTA_RE.test(msg)) return '模型额度不足'
  if (TIMEOUT_RE.test(msg)) return '模型超时'
  if (status !== undefined && status >= 400) return `模型报错：${msg.slice(0, 160) || `HTTP ${status}`}`
  return null
}

/** 失败原因加上服务端原文（便于排查；不含任何密钥） */
export function withDetail(reason: string, detail: string): string {
  const d = detail.replace(/\s+/g, ' ').trim().slice(0, 160)
  return d && !reason.includes(d) ? `${reason}（${d}）` : reason
}
