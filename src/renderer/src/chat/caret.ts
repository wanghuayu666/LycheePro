/**
 * 输入框 @ / 菜单的定位：
 *  - caretCoordinates：用「镜像 div」测量 textarea 里某个字符的位置（相对 textarea 边框左上角，未减滚动）
 *  - placeAtButton / placeAtCaret：纯几何计算，得出菜单相对输入框容器的位置，并夹在容器左右边界内
 * 不依赖任何第三方库；几何部分是纯函数，便于单测。
 */

/** 与 DOMRect 兼容的矩形（视口坐标） */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** 菜单与触发点之间的间距，与网页 AI / 执行 Agent 上拉菜单的 sideOffset 一致 */
export const MENU_GAP = 8

/** 镜像 div 需要复制的样式（决定换行与字宽的全部属性） */
export const MIRROR_PROPS = [
  'direction',
  'boxSizing',
  'width',
  'overflowX',
  'overflowY',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderStyle',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'fontSize',
  'fontSizeAdjust',
  'lineHeight',
  'fontFamily',
  'fontFeatureSettings',
  'fontVariationSettings',
  'textAlign',
  'textTransform',
  'textIndent',
  'textDecoration',
  'letterSpacing',
  'wordSpacing',
  'tabSize',
  'whiteSpace',
  'wordWrap',
  'wordBreak',
  'overflowWrap'
] as const

type StyleLike = Record<string, string>

/** 把源元素的排版样式复制到镜像（纯函数：只读 from、只写 to） */
export function copyMirrorStyles(from: StyleLike, to: StyleLike): void {
  for (const p of MIRROR_PROPS) {
    const v = from[p]
    if (v !== undefined) to[p] = v
  }
  // textarea 默认会换行：镜像必须同样按宽度折行
  to.whiteSpace = 'pre-wrap'
  if (!from.wordWrap && !from.overflowWrap) to.wordWrap = 'break-word'
}

function px(v: string | undefined): number {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) ? n : 0
}

/**
 * 第 index 个字符左上角相对 textarea 边框盒左上角的位置（不含 scrollTop / scrollLeft）。
 * height 为该行行高。
 */
export function caretCoordinates(el: HTMLTextAreaElement, index: number): { left: number; top: number; height: number } {
  const doc = el.ownerDocument
  const win = doc.defaultView ?? window
  const cs = win.getComputedStyle(el)
  const mirror = doc.createElement('div')
  const ms = mirror.style as unknown as StyleLike
  copyMirrorStyles(cs as unknown as StyleLike, ms)
  ms.position = 'absolute'
  ms.visibility = 'hidden'
  ms.top = '0'
  ms.left = '-9999px'
  ms.overflow = 'hidden'
  ms.height = 'auto'
  const i = Math.max(0, Math.min(index, el.value.length))
  mirror.textContent = el.value.slice(0, i)
  const marker = doc.createElement('span')
  // 空串时放一个占位字符，否则 span 没有尺寸
  marker.textContent = el.value.slice(i) || '.'
  mirror.appendChild(marker)
  doc.body.appendChild(mirror)
  const lineHeight = px(cs.lineHeight) || px(cs.fontSize) * 1.2
  const out = {
    left: marker.offsetLeft + px(cs.borderLeftWidth),
    top: marker.offsetTop + px(cs.borderTopWidth),
    height: lineHeight
  }
  doc.body.removeChild(mirror)
  return out
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi))
}

/**
 * 点按钮打开：菜单在按钮正上方，右缘与按钮右缘对齐；不越出容器左右边界。
 * 返回相对容器的 right / bottom（CSS absolute 用）。
 */
export function placeAtButton(container: Box, button: Box, menuWidth: number, gap = MENU_GAP): { right: number; bottom: number } {
  const width = container.right - container.left
  const right = clamp(container.right - button.right, 0, width - menuWidth)
  const bottom = container.bottom - button.top + gap
  return { right, bottom }
}

/**
 * 打字打开：菜单在光标所在行上方，左缘对齐触发字符（@ 或 /）的 x；左右夹在容器内。
 * caret 为 caretCoordinates 的结果，scroll 为 textarea 的滚动量。
 * 光标行被滚出可视区时，按可视区上 / 下沿计算。
 */
export function placeAtCaret(
  container: Box,
  field: Box,
  caret: { left: number; top: number },
  scroll: { left: number; top: number },
  menuWidth: number,
  gap = MENU_GAP
): { left: number; bottom: number } {
  const width = container.right - container.left
  const height = container.bottom - container.top
  const x = field.left - container.left + caret.left - scroll.left
  const left = clamp(x, 0, width - menuWidth)
  const fieldTop = field.top - container.top
  const fieldBottom = field.bottom - container.top
  const lineTop = clamp(fieldTop + caret.top - scroll.top, fieldTop, fieldBottom)
  return { left, bottom: height - lineTop + gap }
}
