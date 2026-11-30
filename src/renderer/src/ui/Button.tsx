import type { ButtonHTMLAttributes, Ref } from 'react'
import { cn } from '@/lib/cn'

const VARIANTS = {
  /** 每个界面一个：发送、创建、保存 */
  primary: 'bg-status-online font-semibold text-white hover:brightness-95 disabled:opacity-35',
  /** 浅色胶囊：其余操作 */
  secondary: 'bg-hover text-ink hover:bg-active disabled:opacity-35',
  ghost: 'text-ink-secondary hover:bg-hover hover:text-ink disabled:opacity-35',
  danger: 'text-status-error-ink hover:bg-status-error/10 disabled:opacity-35',
  /** 危险操作的确认态 */
  'danger-confirm': 'bg-status-error/10 text-status-error-ink hover:bg-status-error/15'
} as const

const SIZES = {
  sm: 'h-7 gap-1.5 px-3 text-[12px] [&_svg]:size-3.5',
  md: 'h-9 gap-2 px-4 text-[14px] [&_svg]:size-4',
  lg: 'h-9 gap-2 px-4 text-[14px] [&_svg]:size-4'
} as const

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANTS
  size?: keyof typeof SIZES
  ref?: Ref<HTMLButtonElement>
}

/** 胶囊按钮，按下有弹簧缩放 */
export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'no-drag press inline-flex shrink-0 items-center justify-center rounded-full font-medium whitespace-nowrap disabled:pointer-events-none',
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...props}
    />
  )
}
