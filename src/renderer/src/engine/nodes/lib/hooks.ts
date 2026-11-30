/** 渲染层通用 hooks */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'

/* ---------------- 深色模式：html 上的 .dark / data-theme="dark" ---------------- */

function readDark(): boolean {
  if (typeof document === 'undefined') return false
  const el = document.documentElement
  return el.classList.contains('dark') || el.getAttribute('data-theme') === 'dark'
}

const darkListeners = new Set<() => void>()
let darkObserver: MutationObserver | null = null

function subscribeDark(cb: () => void): () => void {
  darkListeners.add(cb)
  if (!darkObserver && typeof MutationObserver !== 'undefined') {
    darkObserver = new MutationObserver(() => darkListeners.forEach((l) => l()))
    darkObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  }
  return () => {
    darkListeners.delete(cb)
    if (!darkListeners.size && darkObserver) {
      darkObserver.disconnect()
      darkObserver = null
    }
  }
}

/** 应用是否处于深色模式（由 UI 模块在 <html> 上设置 class="dark" 或 data-theme="dark"） */
export function useIsDark(): boolean {
  return useSyncExternalStore(subscribeDark, readDark, () => false)
}

/* ---------------- 一闪而过的状态（复制成功等） ---------------- */

export function useFlash(ms = 1500): [boolean, () => void] {
  const [on, setOn] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const fire = useCallback(() => {
    setOn(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOn(false), ms)
  }, [ms])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return [on, fire]
}

/* ---------------- 节流后的值（流式时降低重型渲染频率） ---------------- */

export function useThrottled<T>(value: T, ms: number, enabled = true): T {
  const [v, setV] = useState(value)
  const last = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!enabled) {
      window.clearTimeout(timer.current)
      setV(value)
      return
    }
    const now = Date.now()
    const wait = ms - (now - last.current)
    if (wait <= 0) {
      last.current = now
      setV(value)
    } else {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => {
        last.current = Date.now()
        setV(value)
      }, wait)
    }
    return () => window.clearTimeout(timer.current)
  }, [value, ms, enabled])
  return enabled ? v : value
}

/* ---------------- 元素宽度 ---------------- */

/** 元素是否已进入视口附近（懒渲染重型组件） */
export function useInView<T extends HTMLElement>(margin = '400px'): [RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true)
          io.disconnect()
        }
      },
      { rootMargin: margin }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [margin, seen])
  return [ref, seen]
}
