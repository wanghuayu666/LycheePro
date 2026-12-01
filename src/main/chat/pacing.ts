/**
 * 发送节奏（FIXPLAN #36 ④，纯逻辑可单测）。FIXPLAN #38（用户 2026-12-01）：不做限额 / 排队，节奏只保留到不造成可感知等待：
 *  - 同平台两次发送之间至少随机 0.6–1.5 秒（广播到同平台多账号时错开，像人切标签）；
 *  - 同账号两条消息之间至少随机 0.8–2 秒（同一账号回复没结束本来也发不了，正常使用碰不到）；
 *  - 任意两次发送之间至少随机 0.15–0.5 秒（轮询 / 广播多账号时串行错开）。
 * reserve() 立即占好时间槽（先来先占），返回需要等待的毫秒数；并发调用自然排成串。
 */
import type { Platform } from '@shared/types'

export interface PacingRules {
  platformGap: [number, number]
  accountGap: [number, number]
  globalGap: [number, number]
}

export const DEFAULT_PACING: PacingRules = {
  platformGap: [600, 1500],
  accountGap: [800, 2000],
  globalGap: [150, 500]
}

export interface PaceSlot {
  /** 需要等待的毫秒数（0 = 立即） */
  wait: number
  /** 占到的发送时刻 */
  at: number
}

export class SendPacer {
  private platformNext = new Map<Platform, number>()
  private accountNext = new Map<string, number>()
  private globalNext = 0

  constructor(
    private readonly rules: PacingRules = DEFAULT_PACING,
    private readonly rand: () => number = Math.random,
    private readonly disabled = false
  ) {}

  private gap([a, b]: [number, number]): number {
    return Math.round(a + this.rand() * (b - a))
  }

  /** 为一次发送占时间槽 */
  reserve(platform: Platform, accountId: string, now = Date.now()): PaceSlot {
    if (this.disabled) return { wait: 0, at: now }
    const at = Math.max(now, this.platformNext.get(platform) ?? 0, this.accountNext.get(accountId) ?? 0, this.globalNext)
    this.platformNext.set(platform, at + this.gap(this.rules.platformGap))
    this.accountNext.set(accountId, at + this.gap(this.rules.accountGap))
    this.globalNext = at + this.gap(this.rules.globalGap)
    return { wait: at - now, at }
  }
}
