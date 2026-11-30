import { useEffect } from 'react'
import { create } from 'zustand'

/**
 * 账号原网页是原生 WebContentsView，叠在渲染层之上，DOM 浮层（菜单、对话框）会被它挡住。
 * 浮层打开时在这里登记，原网页视图在有浮层时临时隐藏。
 */
export const useOverlayStore = create<{ count: number }>()(() => ({ count: 0 }))

export function useOverlayLock(active: boolean): void {
  useEffect(() => {
    if (!active) return
    useOverlayStore.setState((s) => ({ count: s.count + 1 }))
    return () => useOverlayStore.setState((s) => ({ count: Math.max(0, s.count - 1) }))
  }, [active])
}
