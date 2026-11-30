/** 错误提示条；带 notice 的是原网页提示卡（如限额：图标 + 粗体标题 + 灰色说明 + 按钮），样式贴近原网页卡片 */
import { memo } from 'react'
import { CircleX, Gauge } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { useUi } from '@/store/stores'

type ErrorBlk = Extract<LzBlock, { kind: 'error' }>

function hhmm(at: number): string {
  const d = new Date(at)
  const pad = (n: number): string => String(n).padStart(2, '0')
  const sameDay = new Date().toDateString() === d.toDateString()
  return `${sameDay ? '' : `${d.getMonth() + 1}月${d.getDate()}日 `}${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 原网页提示卡（限额）：卡片 + 图标 + 粗体标题 + 灰色说明 + 胶囊按钮 */
function NoticeCard({ block }: { block: ErrorBlk }) {
  const link = block.link
  const open = (): void => {
    if (link?.accountId) useUi.getState().showNative(link.accountId, link.url)
  }
  return (
    <div
      role="alert"
      title={block.message}
      className="flex items-start gap-3 rounded-2xl border px-4 py-3"
      style={{ borderColor: 'var(--lz-border)', background: 'var(--lz-surface)', color: 'var(--lz-text)' }}
    >
      <Gauge size={20} className="mt-0.5 flex-none" style={{ color: 'var(--lz-text)' }} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold leading-6">{block.title || block.message}</div>
        {block.detail ? (
          <div className="whitespace-pre-wrap text-[14px] leading-[22px]" style={{ color: 'var(--lz-text-2)' }}>
            {block.detail}
          </div>
        ) : null}
        {block.until ? (
          <div className="mt-1 text-[12px] leading-4" style={{ color: 'var(--lz-text-2)' }}>
            荔枝Pro已让该账号冷却，预计 {hhmm(block.until)} 恢复（期间自动轮询会跳过它）
          </div>
        ) : null}
      </div>
      {link?.accountId ? (
        <button
          type="button"
          onClick={open}
          title={link.hint || link.label}
          className="flex-none self-center rounded-full px-4 py-1.5 text-[14px] font-medium"
          style={{ background: 'var(--lz-text)', color: 'var(--lz-surface)' }}
        >
          {link.label}
        </button>
      ) : null}
    </div>
  )
}

export const ErrorBlock = memo(function ErrorBlock({ block }: { block: ErrorBlk }) {
  if (block.notice) return <NoticeCard block={block} />
  return (
    <div className="lz-error" role="alert">
      <CircleX size={16} />
      <span>{block.message}</span>
    </div>
  )
})
