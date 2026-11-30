/**
 * 原网页占位区：把某个账号的 WebContentsView 摆到这个 div 的位置上（accounts.show）。
 * 跟随尺寸 / 滚动变化（按 rAF 合并，拖动栏宽时每帧最多一次 IPC）；有 DOM 浮层（菜单、对话框）时临时隐藏；卸载时隐藏。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Loader2 } from 'lucide-react'
import { lz } from '@/lib/bridge'
import { cn } from '@/lib/cn'
import { useOverlayStore } from '@/lib/overlay'

export function NativeView({ accountId, className }: { accountId: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const overlay = useOverlayStore((s) => s.count > 0)

  const sync = useCallback(() => {
    const api = lz()
    const el = ref.current
    if (!api || !el) return
    if (overlay) {
      void api.accounts.show(accountId, null).catch(() => undefined)
      return
    }
    const r = el.getBoundingClientRect()
    if (r.width < 4 || r.height < 4) return
    void api.accounts
      .show(accountId, { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) })
      .catch(() => undefined)
  }, [accountId, overlay])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    sync()
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync()
      })
    }
    const ro = new ResizeObserver(schedule)
    ro.observe(el)
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, true)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, true)
    }
  }, [sync])

  useEffect(() => {
    return () => {
      void lz()?.accounts.show(accountId, null).catch(() => undefined)
    }
  }, [accountId])

  return (
    <div ref={ref} aria-label="原网页" className={cn('overflow-hidden rounded-2xl border border-line bg-sunken/45', className)}>
      <div className="grid h-full place-items-center text-[12px] text-ink-muted">
        <span className="inline-flex items-center gap-1.5">
          <Loader2 className="size-3.5 animate-spin" aria-hidden /> 正在载入网页…
        </span>
      </div>
    </div>
  )
}
