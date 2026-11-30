import { useEffect, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { useOverlayLock } from '@/lib/overlay'
import { Button } from './Button'

/** 确认对话框（删除前确认等） */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmText = '确认',
  danger = false,
  onConfirm,
  onCancel
}: {
  open: boolean
  title: string
  description?: ReactNode
  confirmText?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  useOverlayLock(open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key === 'Enter') onConfirm()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel, onConfirm])
  if (!open) return null
  return (
    <div className="no-drag fixed inset-0 z-[100] grid place-items-center bg-black/25 animate-scrim-in" onMouseDown={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
        className={cn('w-[min(420px,90vw)] rounded-2xl border-[0.5px] border-line-strong bg-main p-5 shadow-dialog animate-dialog-rise')}
      >
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {description && <div className="mt-1.5 text-[13px] leading-5 text-ink-secondary">{description}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onCancel}>
            取消
          </Button>
          <Button size="sm" variant={danger ? 'danger-confirm' : 'primary'} onClick={onConfirm} autoFocus>
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  )
}
