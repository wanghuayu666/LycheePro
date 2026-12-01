/**
 * 主窗口尺寸与位置（纯函数，便于单测）。
 * - 默认 1412×1008；用户调整过窗口大小后保存到 userData/lizhi/window-state.json，之后每次启动用用户的大小。
 * - 位置不保存：每次启动在主显示器工作区居中。
 * - 尺寸超过主显示器工作区时按比例缩到放得下（不低于最小尺寸），存的偏好本身不改。
 */

export interface Size {
  width: number
  height: number
}

export interface Rect extends Size {
  x: number
  y: number
}

export const DEFAULT_WINDOW_SIZE: Size = { width: 1412, height: 1008 }
export const MIN_WINDOW_SIZE: Size = { width: 1080, height: 680 }

const validNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

/** 读入保存的窗口大小：不合法返回 null（用默认）；小于最小尺寸的抬到最小尺寸 */
export function parseSavedSize(raw: unknown, min: Size = MIN_WINDOW_SIZE): Size | null {
  if (!raw || typeof raw !== 'object') return null
  const { width, height } = raw as Record<string, unknown>
  if (!validNum(width) || !validNum(height)) return null
  return { width: Math.max(min.width, Math.round(width)), height: Math.max(min.height, Math.round(height)) }
}

/** 超出工作区时按比例缩小到放得下；缩小后不低于最小尺寸（工作区比最小尺寸还小时以最小尺寸为准） */
export function fitToWorkArea(size: Size, workArea: Size, min: Size = MIN_WINDOW_SIZE): Size {
  let { width, height } = size
  if (validNum(workArea.width) && validNum(workArea.height) && (width > workArea.width || height > workArea.height)) {
    const scale = Math.min(workArea.width / width, workArea.height / height)
    width = Math.floor(width * scale)
    height = Math.floor(height * scale)
  }
  return { width: Math.max(min.width, Math.round(width)), height: Math.max(min.height, Math.round(height)) }
}

/** 在工作区内居中的左上角坐标（窗口比工作区大时贴工作区左上角，不跑到屏幕外） */
export function centerIn(size: Size, workArea: Rect): { x: number; y: number } {
  const x = workArea.x + Math.max(0, Math.round((workArea.width - size.width) / 2))
  const y = workArea.y + Math.max(0, Math.round((workArea.height - size.height) / 2))
  return { x, y }
}

/** 启动时的窗口矩形：保存的大小（或默认）→ 按主显示器工作区缩放 → 居中 */
export function initialWindowBounds(saved: unknown, workArea: Rect, min: Size = MIN_WINDOW_SIZE): Rect {
  const want = parseSavedSize(saved, min) ?? DEFAULT_WINDOW_SIZE
  const size = fitToWorkArea(want, workArea, min)
  return { ...centerIn(size, workArea), ...size }
}

/** 是否需要保存这次窗口大小：只存普通窗口状态，与已存值相同则不写 */
export function shouldSaveSize(next: Size, prev: Size | null, state: { maximized: boolean; fullScreen: boolean; minimized: boolean }): boolean {
  if (state.maximized || state.fullScreen || state.minimized) return false
  if (!validNum(next.width) || !validNum(next.height)) return false
  return !prev || prev.width !== Math.round(next.width) || prev.height !== Math.round(next.height)
}
