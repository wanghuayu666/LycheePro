/**
 * 侧栏 / 任务中心宽度：范围、夹紧与键盘步进（纯函数，便于单测）。
 * 「偏好宽度」是用户拖出来、存进设置的值；「实际宽度」按当前窗口宽度夹紧后得出，偏好本身不因窗口缩小而改变。
 */

export interface Range {
  min: number
  max: number
}

export const SIDEBAR_WIDTH = { default: 305, min: 240, max: 480, collapsed: 68 } as const
export const TASK_CENTER_WIDTH = { default: 304, min: 300, max: 720, collapsed: 52, maxWindowRatio: 0.5 } as const
/** 中间主区最小宽度 */
export const MAIN_MIN_WIDTH = 480
/** 键盘步进：←/→ 每次 16px，按住 Shift 每次 64px */
export const KEY_STEP = 16
export const KEY_STEP_LARGE = 64

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 侧栏偏好宽度夹到 240–480；非法值用默认 305 */
export function clampSidebarWidth(w: unknown): number {
  return valid(w) ? Math.round(clamp(w, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max)) : SIDEBAR_WIDTH.default
}

/** 任务中心上限：720 与窗口 50% 取小，但不低于 300 */
export function taskCenterMax(windowWidth: number): number {
  const byWindow = valid(windowWidth) && windowWidth > 0 ? Math.floor(windowWidth * TASK_CENTER_WIDTH.maxWindowRatio) : TASK_CENTER_WIDTH.max
  return Math.max(TASK_CENTER_WIDTH.min, Math.min(TASK_CENTER_WIDTH.max, byWindow))
}

/** 任务中心偏好宽度夹到 300–min(720, 窗口 50%)；非法值用默认 304 */
export function clampTaskCenterWidth(w: unknown, windowWidth: number): number {
  const v = valid(w) ? w : TASK_CENTER_WIDTH.default
  return Math.round(clamp(v, TASK_CENTER_WIDTH.min, taskCenterMax(windowWidth)))
}

export interface LayoutInput {
  windowWidth: number
  sidebarWidth: number
  taskCenterWidth: number
  sidebarCollapsed: boolean
  /** 任务中心这一栏是否在界面上（设置页 / 画廊不显示任务中心） */
  taskCenterVisible: boolean
  taskCenterOpen: boolean
}

export interface LayoutResult {
  /** 侧栏实际宽度（收起时 68） */
  sidebar: number
  /** 任务中心实际宽度（收起时 52，不显示时 0） */
  taskCenter: number
  /** 拖动 / 键盘调节时允许的范围（已扣除另一栏与主区最小宽度） */
  sidebarRange: Range
  taskCenterRange: Range
}

/**
 * 按窗口宽度算两栏实际宽度：主区至少留 480px，不够时先缩任务中心（到 300），再缩侧栏（到 240）。
 * 窗口实在太窄时两栏停在最小值，主区只能少于 480。
 */
export function layoutPanels(i: LayoutInput): LayoutResult {
  const win = valid(i.windowWidth) && i.windowWidth > 0 ? i.windowWidth : 1412
  const sidebarOpen = !i.sidebarCollapsed
  const taskOpen = i.taskCenterVisible && i.taskCenterOpen
  let s = sidebarOpen ? clampSidebarWidth(i.sidebarWidth) : SIDEBAR_WIDTH.collapsed
  let t = !i.taskCenterVisible ? 0 : taskOpen ? clampTaskCenterWidth(i.taskCenterWidth, win) : TASK_CENTER_WIDTH.collapsed

  let over = s + t + MAIN_MIN_WIDTH - win
  if (over > 0 && taskOpen) {
    const d = Math.min(over, t - TASK_CENTER_WIDTH.min)
    t -= d
    over -= d
  }
  if (over > 0 && sidebarOpen) {
    const d = Math.min(over, s - SIDEBAR_WIDTH.min)
    s -= d
    over -= d
  }

  const sMax = Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, win - MAIN_MIN_WIDTH - t))
  const tMax = Math.max(TASK_CENTER_WIDTH.min, Math.min(taskCenterMax(win), win - MAIN_MIN_WIDTH - s))
  return {
    sidebar: s,
    taskCenter: t,
    sidebarRange: { min: SIDEBAR_WIDTH.min, max: sMax },
    taskCenterRange: { min: TASK_CENTER_WIDTH.min, max: tMax }
  }
}

/**
 * 键盘调节：grow = 1 表示 → 变宽（拖动条在栏右边缘，如侧栏）；grow = -1 表示 ← 变宽（拖动条在左边缘，如任务中心）。
 * Home / End 跳到最小 / 最大。其它键返回 null（不处理）。
 */
export function keyStep(value: number, key: string, shift: boolean, grow: 1 | -1, range: Range): number | null {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP
  let next: number
  if (key === 'ArrowRight') next = value + step * grow
  else if (key === 'ArrowLeft') next = value - step * grow
  else if (key === 'Home') next = range.min
  else if (key === 'End') next = range.max
  else return null
  return Math.round(clamp(next, range.min, range.max))
}

/** 拖动：起始宽度 + 指针位移（按方向）后夹到范围内 */
export function dragWidth(startWidth: number, startX: number, x: number, grow: 1 | -1, range: Range): number {
  return Math.round(clamp(startWidth + (x - startX) * grow, range.min, range.max))
}
