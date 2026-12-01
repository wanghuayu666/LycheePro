/**
 * 可信输入的分段计划（纯函数，可单测；FIXPLAN #36 ③）。
 * 每段 20–60 个字符（按码点切，不拆 emoji / 代理对），段间 30–120ms 随机；
 * 长文本（如协作前言）段数封顶约 40 段：每段至少 ⌈长度 / 40⌉ 字，避免几千字打上几分钟。
 *
 * 多行文字：换行不随 insertText 一起插入（ProseMirror / Quill / Lexical 对 IME 提交的 "\n" 处理不一致，
 * Quill 甚至会当成回车发送），而是拆成「行文字 → 可信 Shift+Enter → 行文字」；
 * Shift+Enter 在 textarea、ProseMirror、Quill、Lexical 里都是「换行不发送」。
 */

export interface TypingPlan {
  segments: string[]
  /** 第 i 段之后的停顿（毫秒），最后一段之后为 0 */
  delays: number[]
}

export type TypingStep = { kind: 'text'; text: string } | { kind: 'newline' }

export interface TypingSteps {
  steps: TypingStep[]
  /** 第 i 步之后的停顿（毫秒），最后一步之后为 0 */
  delays: number[]
}

export const SEG_MIN = 20
export const SEG_MAX = 60
export const GAP_MIN = 30
export const GAP_MAX = 120
/** 换行（Shift+Enter）之后的停顿 */
export const NL_GAP_MIN = 20
export const NL_GAP_MAX = 60
export const MAX_SEGMENTS = 40

/** 按码点切段；floor 为每段最少字数 */
function segmentChars(chars: string[], floor: number, rand: () => number): string[] {
  const out: string[] = []
  for (let i = 0; i < chars.length; ) {
    const size = Math.max(SEG_MIN + Math.floor(rand() * (SEG_MAX - SEG_MIN + 1)), floor)
    let end = Math.min(chars.length, i + size)
    // 不把 \r\n 拆开
    if (end < chars.length && chars[end - 1] === '\r' && chars[end] === '\n') end++
    out.push(chars.slice(i, end).join(''))
    i = end
  }
  return out
}

/** 单行（或不关心换行时）的分段计划；rand() ∈ [0, 1) */
export function planTyping(text: string, rand: () => number = Math.random): TypingPlan {
  const chars = Array.from(text)
  const segments = segmentChars(chars, Math.ceil(chars.length / MAX_SEGMENTS), rand)
  const delays: number[] = []
  for (let i = 0; i < segments.length; i++) delays.push(i === segments.length - 1 ? 0 : GAP_MIN + Math.floor(rand() * (GAP_MAX - GAP_MIN + 1)))
  return { segments, delays }
}

/** 文字是否含换行（\n / \r\n / \r） */
export function hasNewline(text: string): boolean {
  return /[\r\n]/.test(text)
}

/**
 * 多行输入计划：按行拆开，行内按 20–60 字分段，行与行之间插入一次 newline（可信 Shift+Enter）。
 * 连续空行保留为连续 newline；段数上限按全文（不含换行）计：文字段数 ≤ MAX_SEGMENTS + 行数。
 */
export function planTypingSteps(text: string, rand: () => number = Math.random): TypingSteps {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n')
  const total = lines.reduce((n, l) => n + Array.from(l).length, 0)
  const floor = Math.ceil(total / MAX_SEGMENTS)
  const steps: TypingStep[] = []
  lines.forEach((line, i) => {
    if (i > 0) steps.push({ kind: 'newline' })
    for (const seg of segmentChars(Array.from(line), floor, rand)) steps.push({ kind: 'text', text: seg })
  })
  const delays = steps.map((s, i) => {
    if (i === steps.length - 1) return 0
    return s.kind === 'newline' ? NL_GAP_MIN + Math.floor(rand() * (NL_GAP_MAX - NL_GAP_MIN + 1)) : GAP_MIN + Math.floor(rand() * (GAP_MAX - GAP_MIN + 1))
  })
  return { steps, delays }
}

/** 随机整数 ∈ [min, max] */
export function jitter(min: number, max: number, rand: () => number = Math.random): number {
  return min + Math.floor(rand() * (max - min + 1))
}

/* ------------------------------------------------------------------ 可信按键（DevTools 协议 Input.dispatchKeyEvent） */

export interface CdpKeyEvent {
  type: 'rawKeyDown' | 'keyDown' | 'keyUp' | 'char'
  key: string
  code: string
  windowsVirtualKeyCode: number
  nativeVirtualKeyCode: number
  modifiers: number
  text?: string
  unmodifiedText?: string
}

/** CDP 修饰键位：Alt=1 Ctrl=2 Meta=4 Shift=8 */
export const CDP_SHIFT = 8

const KEY_TABLE: Record<string, { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Escape: { code: 'Escape', vk: 27 },
  Tab: { code: 'Tab', vk: 9 },
  Backspace: { code: 'Backspace', vk: 8 }
}

/** 一次按键的 CDP 事件（按下 / 抬起），shift 时带 Shift 修饰；不认识的键返回 null */
export function cdpKeyEvents(key: string, shift = false): { down: CdpKeyEvent; up: CdpKeyEvent } | null {
  const k = KEY_TABLE[key]
  if (!k) return null
  const modifiers = shift ? CDP_SHIFT : 0
  const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers }
  const down: CdpKeyEvent = k.text ? { type: 'keyDown', ...base, text: k.text, unmodifiedText: k.text } : { type: 'rawKeyDown', ...base }
  return { down, up: { type: 'keyUp', ...base } }
}

/** 发送前估计可信输入的耗时上限（毫秒）：页面等主进程回应用 */
export function typingBudgetMs(text: string): number {
  const lines = (String(text).match(/\r\n|\r|\n/g) || []).length
  return 15_000 + Math.min(text.length, 200_000) / 20 + Math.min(lines, 2000) * 200
}
