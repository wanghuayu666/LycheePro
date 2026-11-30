/** 侧栏 / 任务中心实际宽度（随窗口宽度、收起状态、偏好宽度变化） */
import { useEffect, useMemo, useState } from 'react'
import { useUi } from '@/store/stores'
import { layoutPanels, type LayoutResult } from './panelWidth'

function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    let raf = 0
    const on = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        setW(window.innerWidth)
      })
    }
    window.addEventListener('resize', on)
    return () => {
      window.removeEventListener('resize', on)
      cancelAnimationFrame(raf)
    }
  }, [])
  return w
}

export function usePanelLayout(): LayoutResult {
  const windowWidth = useWindowWidth()
  const sidebarWidth = useUi((s) => s.sidebarWidth)
  const taskCenterWidth = useUi((s) => s.taskCenterWidth)
  const sidebarCollapsed = useUi((s) => s.sidebarCollapsed)
  const taskCenterOpen = useUi((s) => s.taskCenterOpen)
  const taskCenterVisible = useUi((s) => s.view === 'chat')
  return useMemo(
    () => layoutPanels({ windowWidth, sidebarWidth, taskCenterWidth, sidebarCollapsed, taskCenterOpen, taskCenterVisible }),
    [windowWidth, sidebarWidth, taskCenterWidth, sidebarCollapsed, taskCenterOpen, taskCenterVisible]
  )
}
