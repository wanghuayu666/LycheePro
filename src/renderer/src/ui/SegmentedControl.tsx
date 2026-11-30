import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface SegmentedOption<T extends string = string> {
  value: T
  label: ReactNode
  icon?: ReactNode
  disabled?: boolean
}

const ITEM_SIZES = {
  xs: 'h-[26px] px-2.5 text-[11.5px] gap-1',
  sm: 'h-[30px] px-3 text-[12px] gap-1.5',
  md: 'h-[34px] px-3.5 text-[13px] gap-1.5'
} as const

/** 分段选择（滑块样式）：选中项为白色浮起胶囊 */
export function SegmentedControl<T extends string = string>({
  value,
  onValueChange,
  options,
  size = 'sm',
  fullWidth = false,
  className,
  'aria-label': ariaLabel
}: {
  value: T
  onValueChange: (v: T) => void
  options: ReadonlyArray<SegmentedOption<T>>
  size?: keyof typeof ITEM_SIZES
  fullWidth?: boolean
  className?: string
  'aria-label'?: string
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn('no-drag relative inline-flex items-center gap-0.5 rounded-[11px] bg-hover p-0.5 select-none', fullWidth && 'flex w-full', className)}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            onClick={() => onValueChange(opt.value)}
            className={cn(
              'press relative inline-flex min-w-0 items-center justify-center rounded-[9px] font-medium tracking-tight whitespace-nowrap outline-none',
              'disabled:pointer-events-none disabled:opacity-35',
              fullWidth && 'flex-1 justify-start',
              ITEM_SIZES[size],
              active ? 'bg-surface text-ink shadow-float' : 'text-ink-secondary hover:text-ink'
            )}
          >
            {opt.icon && <span className="flex shrink-0 items-center [&_svg]:size-3.5">{opt.icon}</span>}
            <span className="truncate">{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}
