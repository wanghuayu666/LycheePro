/**
 * 永久停用的二次确认（FIXPLAN #38 误报修复，所有平台通用；纯逻辑，可单测）。
 *
 * 封号 / 禁言类信号（severity = ban）如果不是平台明确的风控错误码（definitive），单独一条不足以永久停用账号：
 * 需要同一账号在 RISK_CONFIRM_WINDOW_MS（10 分钟）内出现第二个「独立」信号才确认。
 * 独立 = 来源通道不同：另一个接口（按路径键区分，同一接口重复返回不算），或页面文案（page）对接口（net:…）。
 * 未确认的只记账本 + 提示「疑似」，不停用。
 */
import { RISK_CONFIRM_WINDOW_MS, type RiskKind } from '../../shared/riskProfile'

export interface RiskObservation {
  kind: RiskKind
  /** 来源通道：`net:<接口路径键>` 或 `page` */
  channel: string
  at: number
  reason: string
  until?: number
  evidence?: string
}

export type ConfirmResult =
  | { confirmed: false; seen: number }
  | {
      confirmed: true
      /** 两个信号里更重的类别（banned > muted） */
      kind: RiskKind
      reason: string
      until?: number
      /** 两个信号的证据与通道，供日志 / 账本复盘（只含字段名与接口路径） */
      evidence: string
    }

const rank = (k: RiskKind): number => (k === 'banned' ? 2 : k === 'muted' ? 1 : 0)

/** 信号来源通道：有接口路径用接口，否则按来源（page / net） */
export function riskChannel(endpoint: string | undefined, source: string | undefined): string {
  if (endpoint) return `net:${endpoint}`
  return source === 'net' ? 'net:?' : 'page'
}

export class RiskConfirmer {
  private readonly seen = new Map<string, RiskObservation[]>()
  constructor(private readonly windowMs: number = RISK_CONFIRM_WINDOW_MS) {}

  /** 记一条未确认的封号 / 禁言类信号；与窗口内另一通道的信号凑成两条即确认（确认后清空该账号的记录） */
  observe(accountId: string, o: RiskObservation): ConfirmResult {
    const list = (this.seen.get(accountId) ?? []).filter((x) => o.at - x.at <= this.windowMs && x.at <= o.at)
    const other = list.find((x) => x.channel !== o.channel)
    if (!other) {
      // 同一通道只保留最新一条
      const next = [...list.filter((x) => x.channel !== o.channel), o]
      this.seen.set(accountId, next)
      return { confirmed: false, seen: next.length }
    }
    this.seen.delete(accountId)
    const main = rank(o.kind) >= rank(other.kind) ? o : other
    const until = main.until ?? o.until ?? other.until
    const ev = (x: RiskObservation): string => `${x.evidence || x.kind}@${x.channel}`
    return {
      confirmed: true,
      kind: main.kind,
      reason: main.reason,
      ...(until ? { until } : {}),
      evidence: `${ev(other)} + ${ev(o)}`.slice(0, 200)
    }
  }

  /** 用户手动启用 / 恢复后清掉旧的未确认记录 */
  clear(accountId: string): void {
    this.seen.delete(accountId)
  }
}
