/**
 * 栏宽拖动条：贴在栏内侧边缘的 6px 透明命中区，悬停 / 拖动 / 键盘聚焦时显示 1px 细线。
 * 拖动用 Pointer Capture，指针移动按 rAF 合并；双击复位默认宽度；获焦后 ←/→ 每次 16px（Shift 64px），Home/End 到最小 / 最大。
 * 拖动期间给 body 加 col-resize 光标与 user-select:none，并通过 onDragging 让栏关掉宽度过渡。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { cn } from '@/lib/cn'
import { dragWidth, keyStep, type Range } from './panelWidth'

interface Props {
  /** 拖动条在栏的哪一侧：right = 栏右边缘（侧栏），left = 栏左边缘（任务中心） */
  side: 'left' | 'right'
  label: string
  /** 当前实际宽度 */
  value: number
  range: Range
  defaultValue: number
  /** 宽度变化（拖动中按帧调用） */
  onChange(width: number): void
  /** 一次调节结束（松手、双击、键盘停顿）：写设置 */
  onCommit(width: number): void
  onDragging?(dragging: boolean): void
}

const KEY_COMMIT_DELAY = 400

export function ResizeHandle({ side, label, value, range, defaultValue, onChange, onCommit, onDragging }: Props) {
  const grow: 1 | -1 = side === 'right' ? 1 : -1
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ pointerId: number; startX: number; startW: number; x: number; raf: number; last: number } | null>(null)
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 回调与范围放进 ref，拖动中组件重渲染不影响正在进行的手势
  const live = useRef({ range, onChange, onCommit, onDragging, grow })
  live.current = { range, onChange, onCommit, onDragging, grow }

  const setBodyDragging = (on: boolean) => {
    const b = document.body.style
    b.cursor = on ? 'col-resize' : ''
    b.userSelect = on ? 'none' : ''
  }

  const finish = (commit: boolean) => {
    const d = drag.current
    if (!d) return
    cancelAnimationFrame(d.raf)
    const w = dragWidth(d.startW, d.startX, d.x, live.current.grow, live.current.range)
    drag.current = null
    setBodyDragging(false)
    setDragging(false)
    live.current.onDragging?.(false)
    live.current.onChange(w)
    if (commit) live.current.onCommit(w)
  }

  // 卸载时（例如拖动中收起栏）收尾，不留 body 样式
  useEffect(
    () => () => {
      if (drag.current) {
        cancelAnimationFrame(drag.current.raf)
        drag.current = null
        setBodyDragging(false)
      }
      if (keyTimer.current) clearTimeout(keyTimer.current)
    },
    []
  )

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { pointerId: e.pointerId, startX: e.clientX, startW: value, x: e.clientX, raf: 0, last: value }
    setBodyDragging(true)
    setDragging(true)
    onDragging?.(true)
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.pointerId) return
    d.x = e.clientX
    if (d.raf) return
    d.raf = requestAnimationFrame(() => {
      const cur = drag.current
      if (!cur) return
      cur.raf = 0
      const w = dragWidth(cur.startW, cur.startX, cur.x, live.current.grow, live.current.range)
      if (w !== cur.last) {
        cur.last = w
        live.current.onChange(w)
      }
    })
  }

  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.pointerId) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    finish(true)
  }

  const onDoubleClick = () => {
    const w = Math.min(range.max, Math.max(range.min, defaultValue))
    onChange(w)
    onCommit(w)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = keyStep(value, e.key, e.shiftKey, grow, range)
    if (next === null) return
    e.preventDefault()
    onChange(next)
    if (keyTimer.current) clearTimeout(keyTimer.current)
    keyTimer.current = setTimeout(() => {
      keyTimer.current = null
      live.current.onCommit(next)
    }, KEY_COMMIT_DELAY)
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      title={`${label}（拖动调整宽度，双击复位）`}
      tabIndex={0}
      data-resize-handle={side}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={() => finish(true)}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      className={cn(
        'no-drag group/resize absolute top-0 bottom-0 z-30 w-[6px] cursor-col-resize touch-none outline-none select-none',
        side === 'right' ? 'right-0' : 'left-0'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-0 bottom-0 w-px bg-line-strong opacity-0 transition-opacity duration-150 group-hover/resize:opacity-100 group-focus-visible/resize:bg-status-online group-focus-visible/resize:opacity-100',
          side === 'right' ? 'right-0' : 'left-0',
          dragging && 'opacity-100'
        )}
      />
    </div>
  )
}
