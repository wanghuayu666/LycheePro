/**
 * 一次性任务码：每次允许派单的发送生成一个新码，附在本轮消息里告诉网页 AI。
 * 只有任务单第一行写着这个码，荔枝才会派发；协议示例永远只写占位符，因此回显的协议、回传原文都不可能被误派。
 */

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** 协议格式说明里举例用的码（永不发放；任务单里写它按占位符处理） */
export const EXAMPLE_TASK_CODE = 'K7P2QX'

/** 协议示例里出现过、或一眼像示例的码，永不发放；任务单首行写成这些码时按占位符处理（静默，不计「任务码不符」） */
const RESERVED = new Set(['ABC123', 'XXXXXX', 'AAAAAA', '123456', 'ABCDEF', EXAMPLE_TASK_CODE])

export function newTaskCode(rand: (n: number) => number = (n) => Math.floor(Math.random() * n)): string {
  for (;;) {
    let c = ''
    for (let i = 0; i < 6; i++) c += ALPHABET[rand(ALPHABET.length)]
    if (!RESERVED.has(c) && /\d/.test(c) && /[A-Z]/.test(c)) return c
  }
}

/** 是否保留码（示例码 / 一眼像示例的码） */
export function isReservedCode(code: string): boolean {
  return RESERVED.has(code.trim().toUpperCase())
}

/**
 * 每条允许派单的消息前附的一行：码 + 「如需派单：lizhi-task 代码块第一行写 #码」（真实码就在离请求最近的地方，避免 AI 照抄占位符；
 * 写明「如需派单 / lizhi-task 代码块」，没收到协议的 AI 也不会把「#码」当成回复格式），必须派单时写「必须派单」。规则全在协议里。
 */
export function taskCodeLine(code: string, intent: 'must' | 'judge' = 'judge'): string {
  return intent === 'must'
    ? `【荔枝 · 任务码 ${code} · 必须派单：lizhi-task 代码块第一行写 #${code}】`
    : `【荔枝 · 任务码 ${code} · 如需派单：lizhi-task 代码块第一行写 #${code}】`
}

/** 用户明确要 AI 直接回答时附的一行（本轮不发任务码） */
export const NO_TASK_LINE = '【荔枝 · 本轮直接回答】'

/** 协议示例代码块首行用的占位符（明显不是码） */
export const TASK_CODE_PLACEHOLDER = '本轮6位码'

/** 形如任务码的 token（不含 #） */
export function looksLikeCode(s: string): boolean {
  return /^[A-Z0-9]{6}$/i.test(s)
}

/**
 * 任务单首行写的「码」是不是占位符：不是 6 位字母数字（如「任务码」「本轮6位码」「（本轮6位码）」），
 * 或是保留的示例码（K7P2QX / XXXXXX …）。
 */
export function isPlaceholderCode(code: string): boolean {
  const c = code.trim().replace(/^#/, '')
  return !looksLikeCode(c) || isReservedCode(c)
}

/** 匹配「单独一行占位符码」用的正则片段（不含 #）：旧/新占位符、括号包着的占位符、保留码 */
export const PLACEHOLDER_CODE_SOURCE = `(?:[（(【\\[]?\\s*(?:本轮\\s*6\\s*位码|本轮六位码|本轮任务码|任务码|6\\s*位码)\\s*[）)】\\]]?|${[...RESERVED].join('|')})`

/** 协议示例里的任务（AI 回显 / 原样照抄示例时据此识别，静默不派） */
export const EXAMPLE_TASKS = [
  { title: '初始化项目', goal: '在 ~/Lizhi/workspace/demo 创建 Vite + React 项目并能启动' },
  { title: '添加首页', goal: '实现首页组件并通过构建' }
] as const

/** 未派单提示：AI 自写的任务单把任务码写成了占位符（界面据此前缀显示「确认派单」按钮） */
export const PLACEHOLDER_NOTICE_PREFIX = '任务单把任务码写成了占位符，未派单'

/** 生成占位符提示文案（带本轮码，便于界面定位消息） */
export function placeholderNotice(code: string, count: number, reason?: string): string {
  return `${PLACEHOLDER_NOTICE_PREFIX}（本轮任务码 ${code}，共 ${count} 个任务${reason ? `；判定：${reason}` : ''}；确认内容无误可点「确认派单」）`
}

/** 自动派单提示：AI 自写的任务单把任务码写成了占位符，已按本轮码自动派单（信息提示，不是错误，界面不显示按钮） */
export const AUTO_PLACEHOLDER_NOTICE_PREFIX = '任务码写成了占位符，已按本轮码自动派单'

/** 生成自动派单提示文案 */
export function autoPlaceholderNotice(code: string, count: number, reason?: string): string {
  return `${AUTO_PLACEHOLDER_NOTICE_PREFIX}（本轮任务码 ${code}，共 ${count} 个任务${reason ? `；判定：${reason}` : ''}）`
}

/** 是不是自动派单提示 */
export function isAutoPlaceholderNotice(message: string): boolean {
  return message.startsWith(AUTO_PLACEHOLDER_NOTICE_PREFIX)
}

/** 从提示文案（占位符未派单 / 自动派单）里取回本轮码 */
export function codeInNotice(message: string): string | null {
  const m = /本轮任务码\s*([A-Z0-9]{6})/i.exec(message)
  return m ? m[1]!.toUpperCase() : null
}

/** 从占位符提示文案里取回本轮码 */
export function codeFromPlaceholderNotice(message: string): string | null {
  if (!message.startsWith(PLACEHOLDER_NOTICE_PREFIX)) return null
  const m = /本轮任务码\s*([A-Z0-9]{6})/i.exec(message)
  return m ? m[1]!.toUpperCase() : null
}
