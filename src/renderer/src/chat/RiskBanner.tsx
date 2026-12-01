/**
 * 风控横幅（FIXPLAN #37 P0-1）：有账号出现封号 / 禁言（已永久停用）或风控挑战 / 验证码 / 限流（暂停 24 小时）时，
 * 在对话区顶部显示，直到用户点「知道了」（只是收起横幅，锁与停用状态不变）。所有平台同一套。
 */
import { PLATFORM_LABEL, type AccountInfo } from '@shared/types'
import { lz } from '@/lib/bridge'
import { useAccounts, useUi } from '@/store/stores'
import { Button } from '@/ui/Button'

function fmt(ms: number): string {
  const d = new Date(ms)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 需要弹横幅的账号（有风控锁、还没点过「知道了」） */
export function riskBannerAccounts(accounts: AccountInfo[]): AccountInfo[] {
  return accounts.filter((a) => a.risk && !a.risk.ackAt)
}

export function riskBannerText(a: AccountInfo): string {
  const r = a.risk!
  const who = `${PLATFORM_LABEL[a.platform]} · ${a.label}`
  if (r.level === 'ban') {
    return `${who} 已停用：${r.reason}${r.until ? `（平台标注到期 ${fmt(r.until)}，到期后荔枝Pro也不会自动恢复）` : ''}。请勿在任何地方继续用这个账号发消息；确认恢复正常后再手动启用。${r.simulated ? '（本地模拟）' : ''}`
  }
  return `${who} 暂停自动使用${r.holdUntil ? `至 ${fmt(r.holdUntil)}` : ''}：${r.reason}。请先打开原网页处理（验证 / 等待），处理后在左侧点「恢复自动使用」。${r.simulated ? '（本地模拟）' : ''}`
}

export function RiskBanner() {
  const accounts = useAccounts((s) => s.accounts)
  const list = riskBannerAccounts(accounts)
  if (!list.length) return null
  return (
    <div role="alert" className="flex shrink-0 flex-col gap-1.5 border-b border-line bg-status-error/8 px-6 py-2.5">
      {list.map((a) => (
        <div key={a.id} className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-[13px] leading-5 text-status-error-ink [overflow-wrap:anywhere]">
            <span className="font-semibold">风控{a.risk!.level === 'ban' ? '停用' : '暂停'}</span> · {riskBannerText(a)}
            {a.risk!.evidence ? <span className="text-ink-secondary">（依据：{a.risk!.evidence}）</span> : null}
          </p>
          {a.enabled && (
            <Button size="sm" variant="secondary" onClick={() => useUi.getState().showNative(a.id)}>
              打开原网页
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void lz()?.accounts.ackRisk(a.id).catch(() => undefined)}>
            知道了
          </Button>
        </div>
      ))}
    </div>
  )
}
