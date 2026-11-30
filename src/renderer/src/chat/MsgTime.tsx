/** 气泡发送时间（小灰字，悬停看完整时间） */
import { cn } from '@/lib/cn'
import { formatFullTime, formatMsgTime } from '@/lib/format'

export function MsgTime({ ts, className, title }: { ts: number; className?: string; title?: string }) {
  if (!ts) return null
  return (
    <time dateTime={new Date(ts).toISOString()} title={title ?? formatFullTime(ts)} className={cn('text-[12px] text-ink-secondary tabular-nums', className)}>
      {formatMsgTime(ts)}
    </time>
  )
}
