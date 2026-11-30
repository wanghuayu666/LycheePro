/** 设置页通用小部件：卡片、开关行、标题、提示条 */
import type { ReactNode } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { cn } from '@/lib/cn'
import { SwitchPill } from '@/ui/Controls'

export function Card({ title, children, className }: { title?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-3.5 rounded-2xl border border-line bg-surface p-4 shadow-soft', className)}>
      {title && <h3 className="text-[13px] font-semibold text-ink">{title}</h3>}
      {children}
    </div>
  )
}

export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink">{label}</p>
        {hint && <p className="text-[11.5px] text-ink-muted">{hint}</p>}
      </div>
      <SwitchPill checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled} />
    </div>
  )
}

export function PanelHeader({ title, desc, right }: { title: string; desc?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-[18px] font-semibold tracking-tight text-ink">{title}</h2>
        {desc && <p className="mt-0.5 text-[13px] text-ink-secondary">{desc}</p>}
      </div>
      {right && <div className="flex items-center gap-2">{right}</div>}
    </div>
  )
}

export function Notice({ tone, children }: { tone: 'ok' | 'error' | 'warn'; children: ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px] [overflow-wrap:anywhere]',
        tone === 'ok' && 'border-status-online/30 bg-status-online/8 text-status-online-ink',
        tone === 'error' && 'border-status-error/30 bg-status-error/8 text-status-error',
        tone === 'warn' && 'border-status-attention/30 bg-status-attention/8 text-status-attention-ink'
      )}
    >
      {tone === 'ok' && <CheckCircle2 className="mt-px size-4 shrink-0" />}
      <span>{children}</span>
    </div>
  )
}
