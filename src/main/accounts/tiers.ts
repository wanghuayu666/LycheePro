/**
 * 账号「热 / 暖 / 冷」三档状态机（纯函数，便于单测；FIXPLAN #30、#33、#34，取代 residency.ts）。
 *
 *  - 热：正在显示原网页，或正在回复（忙碌 / 回合未收尾 / 截图中 / 刚有捕获活动 / 正在为发送唤醒）。永远有网页，不受任何上限限制。
 *  - 暖：网页活着，但已空闲节流、从窗口摘下（idle.ts / mount.ts 负责）。默认最多 4 个；
 *        内存压力 warn 时最多 2 个、critical 时 0 个；设置里的手动常驻上限（> 0）再从中扣掉热账号数。
 *  - 冷：没有网页（销毁 WebContentsView），只留分区里的登录数据。
 *
 * 规则：
 *  1. 闲置 10 分钟（最近活动 = 最近使用 / 最近捕获活动 / 唤醒时间 / 用户意图预热的最大值）的暖账号降为冷。
 *  2. 冷账号只在两种情况下变暖：用户意图预热（输入框 @ 选中 / 侧栏选中，10 分钟内有效）或登录态检查；
 *     被上限挤下去的账号不会在压力恢复后自动回暖（避免来回翻）。
 *  3. 同平台、同出口 IP 的账号只暖 1 个（同平台且代理配置相同视为同出口；都没配代理的同平台账号视为同一出口）；
 *     热账号不占这个名额。
 *  4. 暖名额按「最近活动（含意图）新的在前，创建早的在前」分配。
 *  5. 冷→暖（创建视图并加载）受预热并发 2 限制，多出的排队；冷→热（发送 / 显示）不排队。
 *  6. 登录态检查中的账号临时有网页，不占暖名额、不受同出口限制，检查完由宿主立即回冷。
 */
import type { PressureLevel } from './pressure'

export type Tier = 'hot' | 'warm' | 'cold'

export const WARM_IDLE_MS = 10 * 60_000
export const INTENT_TTL_MS = 10 * 60_000
export const DEFAULT_WARM_LIMIT = 4
export const WARN_WARM_LIMIT = 2
export const PREWARM_CONCURRENCY = 2

export interface TierAccount {
  id: string
  platform: string
  enabled: boolean
  createdAt: number
  proxy?: string
}

export interface TierInput {
  accounts: ReadonlyArray<TierAccount>
  now: number
  /** 正在主窗口显示原网页的账号 */
  shownId?: string | null
  /** 忙碌 / 回合未收尾 / 截图中 / 刚有捕获活动 / 正在为发送唤醒（钉住）的账号 */
  busy?: ReadonlySet<string>
  /** 当前有网页（视图）的账号 */
  resident: ReadonlySet<string>
  /** 有网页但首次加载还没完成的账号（正在唤醒） */
  warming?: ReadonlySet<string>
  /** 用户意图预热：账号 → 请求时间 */
  intent?: ReadonlyMap<string, number>
  /** 最近活动时间 */
  lastActive?: ReadonlyMap<string, number>
  /** 登录态检查中的账号 */
  checking?: ReadonlySet<string>
  pressure: PressureLevel
  /** 暖账号上限；未设 = 4 */
  warmLimit?: number
  /** 手动常驻上限（热 + 暖）；0 / 未设 = 不限 */
  maxResident?: number
}

export interface TierPlan {
  /** 每个账号的目标档位（排队中的预热账号仍记为冷，queued 里单列） */
  tier: Map<string, Tier>
  /** 现在就要创建视图的账号 */
  create: string[]
  /** 想变暖但在等预热并发的账号（按优先级） */
  queued: string[]
  /** 要销毁视图（回冷）的账号 */
  destroy: string[]
  /** 本次的暖名额 */
  warmCap: number
}

/** 同出口分组键：平台 + 代理配置（未配代理 = 空，即同平台直连账号同一组） */
export function egressKey(a: Pick<TierAccount, 'platform' | 'proxy'>): string {
  return `${a.platform}|${(a.proxy ?? '').trim()}`
}

/** 暖名额：设置上限 → 压力档 → 手动常驻上限扣掉热账号数 */
export function warmCapFor(pressure: PressureLevel, warmLimit: number | undefined, maxResident: number | undefined, hotCount: number): number {
  const lim = warmLimit === undefined || !Number.isFinite(warmLimit) ? DEFAULT_WARM_LIMIT : Math.max(0, Math.floor(warmLimit))
  let cap = pressure === 'critical' ? 0 : pressure === 'warn' ? Math.min(lim, WARN_WARM_LIMIT) : lim
  const max = Math.floor(Number(maxResident) || 0)
  if (max > 0) cap = Math.min(cap, Math.max(0, max - hotCount))
  return cap
}

export function planTiers(i: TierInput): TierPlan {
  const tier = new Map<string, Tier>()
  const create: string[] = []
  const queued: string[] = []
  const destroy: string[] = []
  const busy = i.busy ?? new Set<string>()
  const checking = i.checking ?? new Set<string>()
  const intentAt = (id: string): number | undefined => {
    const t = i.intent?.get(id)
    return t !== undefined && i.now - t < INTENT_TTL_MS ? t : undefined
  }
  const active = (id: string): number => Math.max(i.lastActive?.get(id) ?? 0, intentAt(id) ?? 0)

  const enabled = i.accounts.filter((a) => a.enabled)
  for (const a of i.accounts) {
    if (a.enabled) continue
    tier.set(a.id, 'cold')
    if (i.resident.has(a.id)) destroy.push(a.id)
  }

  // 1) 热：显示中 / 忙碌，永远有网页
  const hot = new Set<string>()
  for (const a of enabled) {
    if (a.id === i.shownId || busy.has(a.id)) {
      hot.add(a.id)
      tier.set(a.id, 'hot')
      if (!i.resident.has(a.id)) create.push(a.id)
    }
  }

  // 正在唤醒（首次加载未完成）且不是热的：占预热并发
  let inflight = 0
  for (const id of i.warming ?? []) if (!hot.has(id) && i.resident.has(id)) inflight++

  // 2) 登录态检查：临时有网页，不占暖名额
  const checkNow: string[] = []
  for (const a of enabled) {
    if (hot.has(a.id) || !checking.has(a.id)) continue
    tier.set(a.id, 'warm')
    if (!i.resident.has(a.id)) checkNow.push(a.id)
  }

  // 3) 暖候选：有网页且 10 分钟内有活动，或有有效的意图预热
  const cands = enabled.filter((a) => {
    if (hot.has(a.id) || checking.has(a.id)) return false
    if (intentAt(a.id) !== undefined) return true
    return i.resident.has(a.id) && i.now - active(a.id) < WARM_IDLE_MS
  })
  cands.sort((a, b) => active(b.id) - active(a.id) || a.createdAt - b.createdAt)

  // 同出口只暖 1 个
  const seen = new Set<string>()
  const deduped: TierAccount[] = []
  for (const a of cands) {
    const k = egressKey(a)
    if (seen.has(k)) continue
    seen.add(k)
    deduped.push(a)
  }

  const warmCap = warmCapFor(i.pressure, i.warmLimit, i.maxResident, hot.size)
  const warm = deduped.slice(0, warmCap)
  for (const a of warm) {
    tier.set(a.id, 'warm')
  }

  // 4) 预热并发：检查优先于意图预热（检查是一次性的、很快回冷）
  for (const id of checkNow) {
    if (inflight < PREWARM_CONCURRENCY) {
      create.push(id)
      inflight++
    } else {
      tier.set(id, 'cold')
      queued.push(id)
    }
  }
  for (const a of warm) {
    if (i.resident.has(a.id)) continue
    if (inflight < PREWARM_CONCURRENCY) {
      create.push(a.id)
      inflight++
    } else {
      // 还没网页：排队期间仍是冷
      tier.set(a.id, 'cold')
      queued.push(a.id)
    }
  }

  // 5) 其余都是冷；有网页的销毁
  for (const a of enabled) {
    if (!tier.has(a.id)) tier.set(a.id, 'cold')
    if (tier.get(a.id) === 'cold' && i.resident.has(a.id)) destroy.push(a.id)
  }
  return { tier, create, queued, destroy, warmCap }
}

/** 选号排序用：热 0 < 暖 1 < 冷 2（未知按暖算，兼容旧数据） */
export const TIER_RANK: Record<Tier, number> = { hot: 0, warm: 1, cold: 2 }

/**
 * 登录态检查轮换：从冷账号里挑最久没检查过的一个（没检查过的按创建早的优先）；没有可挑的返回 null。
 */
export function pickColdCheck(
  accounts: ReadonlyArray<Pick<TierAccount, 'id' | 'enabled' | 'createdAt'>>,
  tierOf: (id: string) => Tier,
  lastChecked: ReadonlyMap<string, number>
): string | null {
  const cold = accounts.filter((a) => a.enabled && tierOf(a.id) === 'cold')
  if (!cold.length) return null
  cold.sort((a, b) => (lastChecked.get(a.id) ?? 0) - (lastChecked.get(b.id) ?? 0) || a.createdAt - b.createdAt)
  return cold[0]!.id
}
