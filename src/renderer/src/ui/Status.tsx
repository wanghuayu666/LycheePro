import { cn } from '@/lib/cn'

/** 通用连接状态：在线（就绪）/ 忙碌 / 需处理 / 离线 / 错误 */
export type ConnectionStatus = 'online' | 'busy' | 'attention' | 'offline' | 'error'

export const STATUS_LABEL: Record<ConnectionStatus, string> = {
  online: '就绪',
  busy: '忙碌',
  attention: '需要处理',
  offline: '离线',
  error: '错误'
}

const DOT: Record<ConnectionStatus, string> = {
  online: 'bg-status-online',
  busy: 'bg-status-busy',
  attention: 'bg-status-attention',
  offline: 'bg-status-offline',
  error: 'bg-status-error'
}

const BADGE: Record<ConnectionStatus, string> = {
  online: 'bg-status-online/10 text-status-online-ink',
  busy: 'bg-status-busy/12 text-status-busy-ink',
  attention: 'bg-status-attention/12 text-status-attention-ink',
  offline: 'bg-sunken text-status-offline-ink',
  error: 'bg-status-error/10 text-status-error-ink'
}

export function StatusDot({ status, className, pulse }: { status: ConnectionStatus; className?: string; pulse?: boolean }) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      className={cn('inline-block size-2 shrink-0 rounded-full', DOT[status], pulse && 'animate-pulse', className)}
    />
  )
}

/** 圆点 + 文字的胶囊，如「● 已完成」 */
export function StatusBadge({ status, label, className }: { status: ConnectionStatus; label?: string; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full px-2 text-caption font-medium', BADGE[status], className)}>
      <span className={cn('size-1.5 rounded-full', DOT[status], (status === 'busy' || status === 'attention') && 'animate-pulse')} />
      {label ?? STATUS_LABEL[status]}
    </span>
  )
}
