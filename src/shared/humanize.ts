/**
 * 拟人化输入（FIXPLAN #38，所有平台通用；纯函数，主进程与页面注入脚本共用、可单测）。
 *
 * 原则：不增加用户可感知的等待。增加的停顿与真人一致，且尽量与页面加载 / AI 回复并行：
 *  - 短消息（≤ typeMaxChars 字、无 Markdown 触发符）按字 / 词打字：英文等 ASCII 逐键（可信按键事件），
 *    中文等按 1–3 字一组提交（像输入法上屏），偶发小停顿；总时长上限 typeBudgetMs（约 1.5 秒），超了就把字合并成更大的组；
 *  - 长消息（或含 Markdown 行首符号 / 行内标记，逐字打会被编辑器自动转成列表 / 标题 / 粗体）按真人「粘贴」：一次可信粘贴，换行随文本；
 *    超过 pasteMaxChars 的超长文本（部分平台会把长粘贴转成附件）一次性插入；
 *  - 鼠标：贝塞尔曲线轨迹（多段移动、速度先快后慢、少量抖动），落点在目标内随机，按下 / 抬起间隔 50–150ms；
 *  - 页面刚加载完不立即发送（300–900ms「看一眼」，从加载完成算起，已经过去的时间不再等）。
 * 参数集中在 HUMANIZE（配置表），不写平台分支。
 */

export interface HumanizeProfile {
  /** 按字打字的最大字数；更长按粘贴 */
  typeMaxChars: number
  /** 打字总时长上限（毫秒） */
  typeBudgetMs: number
  /** ASCII 逐键间隔 */
  keyGap: [number, number]
  /** 中文等一组（1–3 字）上屏间隔 */
  imeGap: [number, number]
  /** 偶发小停顿：概率与时长 */
  pauseChance: number
  pauseGap: [number, number]
  /** 一次粘贴的最大字数；更长一次性插入（避免被平台转成附件） */
  pasteMaxChars: number
  /** 鼠标按下到抬起 */
  clickHold: [number, number]
  /** 鼠标轨迹总时长 */
  moveMs: [number, number]
  /** 页面加载完成后「看一眼」 */
  lookAfterLoad: [number, number]
  /** 点发送前停顿；偶发再多停一下 */
  beforeSend: [number, number]
  beforeSendExtraChance: number
  beforeSendExtra: [number, number]
}

export const HUMANIZE: HumanizeProfile = {
  typeMaxChars: 200,
  typeBudgetMs: 1500,
  keyGap: [45, 110],
  imeGap: [140, 300],
  pauseChance: 0.08,
  pauseGap: [120, 320],
  pasteMaxChars: 2500,
  clickHold: [50, 150],
  moveMs: [110, 300],
  lookAfterLoad: [300, 900],
  beforeSend: [80, 220],
  beforeSendExtraChance: 0.12,
  beforeSendExtra: [120, 320]
}

export type Rand = () => number

/** 随机整数 ∈ [a, b] */
export function between([a, b]: [number, number], rand: Rand = Math.random): number {
  return a + Math.floor(rand() * (b - a + 1))
}

/* ------------------------------------------------------------------ 输入计划 */

export type HumanStep =
  /** 一个可打印 ASCII 字符：可信按键（keydown / keypress / input / keyup） */
  | { kind: 'key'; ch: string }
  /** 一组文字：可信 insertText（像输入法上屏） */
  | { kind: 'text'; text: string }
  /** 换行：可信 Shift+Enter */
  | { kind: 'newline' }
  /** 一次可信粘贴（换行随文本） */
  | { kind: 'paste'; text: string }

export interface HumanInputPlan {
  mode: 'type' | 'paste' | 'insert'
  steps: HumanStep[]
  /** 第 i 步之后的停顿（毫秒），最后一步之后为 0 */
  delays: number[]
  /** 停顿合计（毫秒） */
  totalMs: number
}

/**
 * 逐字打字会被富文本编辑器（ProseMirror / Quill / Lexical）的输入规则改写的内容：
 * 行首列表 / 标题 / 引用 / 编号 / 代码块 / 分隔线，以及行内 Markdown 标记（* _ ` ~）。这类内容按粘贴处理，保证原文不变。
 */
const MD_TRIGGER = /(?:^|\n)[ \t]*(?:[-*+>#]|\d+[.)、]|```|---|___)|[*_`~]/

export function hasMarkdownTrigger(text: string): boolean {
  return MD_TRIGGER.test(text)
}

/** 可打印 ASCII（含空格），可以用可信按键逐个打出 */
export function isKeyChar(ch: string): boolean {
  return ch.length === 1 && ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0x7e
}

/** 一行里的打字单元：ASCII 逐字；其它（中文、emoji 等）按 1–3 字一组 */
function lineUnits(line: string, rand: Rand): HumanStep[] {
  const chars = Array.from(line)
  const out: HumanStep[] = []
  for (let i = 0; i < chars.length; ) {
    const ch = chars[i]!
    if (isKeyChar(ch)) {
      out.push({ kind: 'key', ch })
      i++
      continue
    }
    const size = 1 + Math.floor(rand() * 3)
    let j = i
    while (j < chars.length && j - i < size && !isKeyChar(chars[j]!)) j++
    out.push({ kind: 'text', text: chars.slice(i, j).join('') })
    i = j
  }
  return out
}

/** 单元过多时（总时长会超预算）把一行的文字合并成最多 n 组 */
function chunkLine(line: string, n: number): HumanStep[] {
  const chars = Array.from(line)
  if (!chars.length) return []
  const size = Math.max(1, Math.ceil(chars.length / Math.max(1, n)))
  const out: HumanStep[] = []
  for (let i = 0; i < chars.length; i += size) {
    const t = chars.slice(i, i + size).join('')
    out.push(t.length === 1 && isKeyChar(t) ? { kind: 'key', ch: t } : { kind: 'text', text: t })
  }
  return out
}

function gapFor(step: HumanStep, prev: HumanStep | undefined, rand: Rand, p: HumanizeProfile): number {
  let g: number
  if (step.kind === 'newline') g = between([80, 200], rand)
  else if (step.kind === 'key') g = between(p.keyGap, rand)
  else g = between(p.imeGap, rand)
  // 词尾 / 标点后略慢；偶发小停顿（想一下）
  if (step.kind === 'key' && /[ ,.;:!?]/.test(step.ch)) g += between([10, 60], rand)
  if (prev && rand() < p.pauseChance) g += between(p.pauseGap, rand)
  return g
}

/**
 * 输入计划。短消息打字（总停顿 ≤ typeBudgetMs）；长消息 / 含 Markdown 触发符 → 一次粘贴；超长 → 一次性插入。
 * 打字模式下换行用 Shift+Enter；粘贴 / 插入模式换行随文本（插入模式由执行方决定换行怎么处理）。
 */
export function planHumanInput(text: string, rand: Rand = Math.random, p: HumanizeProfile = HUMANIZE): HumanInputPlan {
  const norm = String(text).replace(/\r\n?/g, '\n')
  const len = Array.from(norm).length
  if (!len) return { mode: 'type', steps: [], delays: [], totalMs: 0 }
  if (len > p.pasteMaxChars) return { mode: 'insert', steps: [{ kind: 'paste', text: norm }], delays: [0], totalMs: 0 }
  if (len > p.typeMaxChars || hasMarkdownTrigger(norm)) return { mode: 'paste', steps: [{ kind: 'paste', text: norm }], delays: [0], totalMs: 0 }

  const lines = norm.split('\n')
  const build = (maxUnits: number | null): HumanStep[] => {
    const steps: HumanStep[] = []
    lines.forEach((line, i) => {
      if (i > 0) steps.push({ kind: 'newline' })
      steps.push(...(maxUnits === null ? lineUnits(line, rand) : chunkLine(line, Math.max(1, Math.round((maxUnits * Array.from(line).length) / Math.max(1, len))))))
    })
    return steps
  }
  let steps = build(null)
  let delays = steps.map((s, i) => (i === steps.length - 1 ? 0 : gapFor(steps[i + 1]!, s, rand, p)))
  let total = delays.reduce((a, b) => a + b, 0)
  if (total > p.typeBudgetMs) {
    // 单元太多：合并成更大的组（平均每组约 90ms）
    const maxUnits = Math.max(1, Math.floor(p.typeBudgetMs / 90))
    steps = build(maxUnits)
    delays = steps.map((s, i) => (i === steps.length - 1 ? 0 : gapFor(steps[i + 1]!, s, rand, p)))
    total = delays.reduce((a, b) => a + b, 0)
  }
  if (total > p.typeBudgetMs) {
    // 仍超：等比例压缩（保留节奏起伏），每步至少 12ms
    const k = p.typeBudgetMs / total
    delays = delays.map((d, i) => (i === delays.length - 1 ? 0 : Math.max(12, Math.floor(d * k))))
    total = delays.reduce((a, b) => a + b, 0)
    if (total > p.typeBudgetMs) {
      const over = total - p.typeBudgetMs
      const n = Math.max(1, delays.length - 1)
      delays = delays.map((d, i) => (i === delays.length - 1 ? 0 : Math.max(0, d - Math.ceil(over / n))))
      total = delays.reduce((a, b) => a + b, 0)
    }
  }
  return { mode: 'type', steps, delays, totalMs: total }
}

/* ------------------------------------------------------------------ 可信按键（US 键盘布局） */

export interface KeyInfo {
  key: string
  code: string
  /** windowsVirtualKeyCode */
  vk: number
  shift: boolean
}

const SHIFTED_DIGITS = ')!@#$%^&*('
const PUNCT: Record<string, [string, number, string]> = {
  // 字符: [code, vk, shift 时的字符]
  '-': ['Minus', 189, '_'],
  '=': ['Equal', 187, '+'],
  '[': ['BracketLeft', 219, '{'],
  ']': ['BracketRight', 221, '}'],
  '\\': ['Backslash', 220, '|'],
  ';': ['Semicolon', 186, ':'],
  "'": ['Quote', 222, '"'],
  ',': ['Comma', 188, '<'],
  '.': ['Period', 190, '>'],
  '/': ['Slash', 191, '?'],
  '`': ['Backquote', 192, '~']
}

/** 可打印 ASCII → 按键信息（US 布局）；不认识返回 null */
export function keyInfoOf(ch: string): KeyInfo | null {
  if (!isKeyChar(ch)) return null
  if (ch === ' ') return { key: ' ', code: 'Space', vk: 32, shift: false }
  if (/[a-z]/.test(ch)) return { key: ch, code: `Key${ch.toUpperCase()}`, vk: ch.toUpperCase().charCodeAt(0), shift: false }
  if (/[A-Z]/.test(ch)) return { key: ch, code: `Key${ch}`, vk: ch.charCodeAt(0), shift: true }
  if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), shift: false }
  const di = SHIFTED_DIGITS.indexOf(ch)
  if (di >= 0) return { key: ch, code: `Digit${di}`, vk: 48 + di, shift: true }
  for (const [base, [code, vk, shifted]] of Object.entries(PUNCT)) {
    if (ch === base) return { key: ch, code, vk, shift: false }
    if (ch === shifted) return { key: ch, code, vk, shift: true }
  }
  return null
}

/* ------------------------------------------------------------------ 鼠标 */

export interface Pt {
  x: number
  y: number
}

export interface PathPoint extends Pt {
  /** 到这一点之前的停顿（毫秒） */
  dt: number
}

/**
 * 从 from 到 to 的鼠标轨迹：三次贝塞尔曲线（两个控制点向一侧偏 8–28% 距离），smoothstep 缓动（先加速后减速），
 * 中间点 ±1px 抖动，最后一点精确落在 to。点数 6–22（按距离），总时长 moveMs 内（距离越远越久）。
 */
export function planMousePath(from: Pt, to: Pt, rand: Rand = Math.random, p: HumanizeProfile = HUMANIZE): PathPoint[] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dist = Math.hypot(dx, dy)
  if (dist < 2) return [{ x: Math.round(to.x), y: Math.round(to.y), dt: between([8, 20], rand) }]
  const steps = Math.max(6, Math.min(22, Math.round(dist / 28)))
  const total = Math.min(p.moveMs[1], Math.max(p.moveMs[0], Math.round(90 + dist * 0.35 + rand() * 50)))
  // 法向量（单位），控制点向同一侧偏移
  const nx = -dy / dist
  const ny = dx / dist
  const side = rand() < 0.5 ? -1 : 1
  const off1 = side * dist * (0.08 + rand() * 0.2)
  const off2 = side * dist * (0.04 + rand() * 0.14)
  const c1 = { x: from.x + dx * (0.25 + rand() * 0.15) + nx * off1, y: from.y + dy * (0.25 + rand() * 0.15) + ny * off1 }
  const c2 = { x: from.x + dx * (0.65 + rand() * 0.15) + nx * off2, y: from.y + dy * (0.65 + rand() * 0.15) + ny * off2 }
  const bez = (t: number, a: number, b: number, c: number, d: number): number => {
    const u = 1 - t
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d
  }
  const pts: PathPoint[] = []
  // 每段时长：起止慢、中间快（与缓动一致），加 ±25% 抖动后归一到 total
  const weights: number[] = []
  for (let i = 1; i <= steps; i++) {
    const mid = (i - 0.5) / steps
    weights.push((0.6 + 0.8 * Math.abs(mid - 0.5) * 2) * (0.75 + rand() * 0.5))
  }
  const wsum = weights.reduce((a, b) => a + b, 0)
  for (let i = 1; i <= steps; i++) {
    const s = i / steps
    const t = s * s * (3 - 2 * s)
    const last = i === steps
    const jx = last ? 0 : Math.round((rand() - 0.5) * 2)
    const jy = last ? 0 : Math.round((rand() - 0.5) * 2)
    pts.push({
      x: last ? Math.round(to.x) : Math.round(bez(t, from.x, c1.x, c2.x, to.x)) + jx,
      y: last ? Math.round(to.y) : Math.round(bez(t, from.y, c1.y, c2.y, to.y)) + jy,
      dt: Math.max(4, Math.round((weights[i - 1]! / wsum) * total))
    })
  }
  return pts
}

/** 没有上一次鼠标位置时的起点：目标下方 / 侧方一段距离（像手从别处移过来），限制在视口内 */
export function mouseStartNear(to: Pt, rand: Rand = Math.random, viewport?: { w: number; h: number }): Pt {
  const ang = (-0.15 + rand() * 1.3) * Math.PI // 大多从下方 / 两侧来
  const r = 120 + rand() * 260
  let x = to.x + Math.cos(ang) * r
  let y = to.y + Math.abs(Math.sin(ang)) * r * (rand() < 0.75 ? 1 : -1)
  if (viewport) {
    x = Math.min(viewport.w - 2, Math.max(1, x))
    y = Math.min(viewport.h - 2, Math.max(1, y))
  } else {
    x = Math.max(1, x)
    y = Math.max(1, y)
  }
  return { x: Math.round(x), y: Math.round(y) }
}

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 目标内的随机落点：横向 25–75%、纵向 30–70%（两次随机取平均，偏向中间但不是正中心）；
 * 很高的元素（多行输入框）纵向只在前 48px 里取，避免点到空白下半部。
 */
export function pickClickPoint(r: RectLike, rand: Rand = Math.random): Pt {
  const mid = (a: number, b: number): number => a + ((rand() + rand()) / 2) * (b - a)
  const h = Math.min(r.height, 48)
  const x = r.left + r.width * mid(0.25, 0.75)
  const y = r.top + h * mid(0.3, 0.7)
  return { x: Math.round(x), y: Math.round(y) }
}

/* ------------------------------------------------------------------ 发送前停顿 */

/** 页面加载完成后还要等多久才发送（已经过去的时间不再等）；sinceLoadMs = 距离加载完成的毫秒数 */
export function lookDelay(sinceLoadMs: number, rand: Rand = Math.random, p: HumanizeProfile = HUMANIZE): number {
  if (!(sinceLoadMs >= 0) || sinceLoadMs >= p.lookAfterLoad[1]) return 0
  return Math.max(0, between(p.lookAfterLoad, rand) - Math.floor(sinceLoadMs))
}

/** 点发送前的停顿：通常 80–220ms，偶发再多 120–320ms */
export function beforeSendDelay(rand: Rand = Math.random, p: HumanizeProfile = HUMANIZE): number {
  let d = between(p.beforeSend, rand)
  if (rand() < p.beforeSendExtraChance) d += between(p.beforeSendExtra, rand)
  return d
}

/* ------------------------------------------------------------------ 滚动 */

/**
 * 把纵向位移拆成若干次滚轮（每次 60–140px，间隔 16–45ms），用于真实 wheel 事件滚动；最多 14 次。
 * 正数 = 向下滚（与 DOM WheelEvent.deltaY 一致）。
 */
export function planWheel(deltaY: number, rand: Rand = Math.random): { dy: number; dt: number }[] {
  const out: { dy: number; dt: number }[] = []
  let left = Math.round(deltaY)
  const sign = left < 0 ? -1 : 1
  while (Math.abs(left) > 0 && out.length < 14) {
    const step = Math.min(Math.abs(left), 60 + Math.floor(rand() * 81))
    out.push({ dy: sign * step, dt: 16 + Math.floor(rand() * 30) })
    left -= sign * step
  }
  return out
}

/* ------------------------------------------------------------------ 窗口尺寸（outerWidth 等） */

export interface WinMetrics {
  outerWidth: number
  outerHeight: number
  screenX: number
  screenY: number
}

export interface ScreenLike {
  availWidth: number
  availHeight: number
  availLeft?: number
  availTop?: number
}

/** macOS 上 Chrome 窗口顶部（标签栏 + 工具栏）的高度；与停车窗口实测（outerHeight − innerHeight = 85）一致 */
export const CHROME_TOP_PX = 85

/**
 * 原生窗口尺寸是否自洽：outer ≥ inner（视图摘下时 Electron 给 0 × 0，不自洽）。
 */
export function nativeWindowOk(native: WinMetrics, inner: { w: number; h: number }): boolean {
  return native.outerWidth >= inner.w && native.outerHeight >= inner.h && native.outerWidth > 0 && native.outerHeight > 0
}

/**
 * 视图摘下时给的窗口尺寸：与 innerWidth / innerHeight 及 screen 一致（宽 = inner，高 = inner + 顶栏，窗口在可用区域居中），
 * 与挂在停车窗口时的原生值同一公式。
 */
export function plausibleWindow(inner: { w: number; h: number }, scr: ScreenLike): WinMetrics {
  const outerWidth = Math.max(0, Math.round(inner.w))
  const outerHeight = Math.max(0, Math.round(inner.h + CHROME_TOP_PX))
  const screenX = Math.max(0, Math.floor((scr.availWidth - outerWidth) / 2)) + (scr.availLeft ?? 0)
  const screenY = Math.max(0, Math.floor((scr.availHeight - outerHeight) / 2)) + (scr.availTop ?? 0)
  return { outerWidth, outerHeight, screenX, screenY }
}
