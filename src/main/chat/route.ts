/**
 * 路由：在 enabled 且可用的账号里挑一个（纯函数，便于单测）。
 *   - 自动轮询 / 平台组轮询：按会话轮询（同一会话沿用同一账号，新会话轮到下一个）
 *   - 忙闲：ready > loading / sleeping（发送时唤醒）> busy（排队越长越靠后）
 *   - 能力：需要生图时优先 ChatGPT / Gemini / Grok
 *   - 冷却已过的账号视为可用
 *   - 档位（FIXPLAN #34）：轮询时 热 > 暖 > 冷，同档内按原有轮询顺序；先在醒着（热 / 暖）的账号里轮，
 *     醒着的都轮过（只剩上一次那个）时继续用它，仍没有才唤醒冷账号
 *   - 自动使用（FIXPLAN #37 P1-7）：退出自动使用的账号（autoOff：出过风控信号 / 高风险平台默认）不参与轮询、广播、
 *     替补与会话沿用；只有用户在输入框明确指定它（且来源是用户）时才用
 */
import { ALL_GROUP, allAccountsOrdered, groupAccounts, pickRound, sanitizeGroups } from '../../shared/groups'
import type { AccountGroup, AccountInfo, Platform, SendRequest } from '@shared/types'

/** 档位排序：热 0 < 暖 1 < 冷 2；没有档位信息按暖算 */
export function tierRank(a: Pick<AccountInfo, 'tier'>): number {
  return a.tier === 'hot' ? 0 : a.tier === 'cold' ? 2 : 1
}

export const IMAGE_PLATFORMS: Platform[] = ['chatgpt', 'gemini', 'grok']
const IMAGE_INTENT = /(^|[，。！!,.\s])(帮我|请|给我)?(画|绘制|绘画)(一|个|张|幅|只|条|些)|(画|绘制|生成|做|来)(一|几|两|三|张|幅)[^，。]{0,8}(图|画|照片|插画|海报|头像|壁纸|logo)|生成(图片|图像|照片|插画|海报)|生图|文生图|draw|paint|illustrat|generate (an? )?(image|picture|photo)|create (an? )?(image|picture)/i

export function wantsImage(req: Pick<SendRequest, 'text' | 'options'>): boolean {
  return !!req.options?.image || IMAGE_INTENT.test(req.text)
}

export function availability(a: AccountInfo, now = Date.now()): { ok: boolean; reason?: string } {
  if (!a.enabled || a.status === 'disabled') return { ok: false, reason: '已停用' }
  if (a.status === 'needs_login') return { ok: false, reason: a.statusText || '需要登录' }
  if (a.status === 'error') return { ok: false, reason: a.statusText || '页面异常' }
  if (a.status === 'cooldown' && (!a.cooldownUntil || a.cooldownUntil > now)) return { ok: false, reason: a.statusText || '额度冷却中' }
  return { ok: true }
}

/** 账号是否可被「自动」选中（轮询 / 广播 / 替补 / 内部发送） */
export function autoUsable(a: Pick<AccountInfo, 'autoOff'>): boolean {
  return !a.autoOff
}

export function autoOffReason(a: Pick<AccountInfo, 'autoOff' | 'risk'>): string {
  if (a.autoOff === 'risk') return `已退出自动使用（${a.risk?.reason ?? '出现过风控信号'}），需在侧栏点「恢复自动使用」`
  if (a.autoOff === 'level') return '高风险平台默认不参与自动使用（可在侧栏点「恢复自动使用」放开）'
  return ''
}

export interface RouteInput {
  accounts: AccountInfo[]
  req: Pick<SendRequest, 'text' | 'options' | 'route' | 'strict'>
  /** 本会话已有原生会话的账号 */
  threads: Record<string, string>
  /** 各账号排队数（含正在处理的） */
  load: Record<string, number>
  /** 各账号最近使用时间 */
  lastUsed: Record<string, number>
  exclude?: Set<string>
  now?: number
  /** 平台分组（顺序、回答方式） */
  groups?: AccountGroup[]
  /** 各轮询池（平台组 id / __all）上一次轮到的成员 */
  groupLast?: Record<string, string>
  /** 本会话回复过的账号（新的在前）：按会话轮询时沿用 */
  recent?: string[]
  /** 自动来源（不是用户在输入框明确指定账号）：指定账号也必须可自动使用 */
  autoSource?: boolean
}

export interface RoutePick {
  account: AccountInfo
  switched?: string
  /** 这次是轮到的新成员（调用方据此记下轮询位置）；沿用会话里的账号时为空 */
  rotateKey?: string
}

/**
 * 按会话轮询：本会话已经用过且可用的成员 → 继续用它（原网页里有上下文）；
 * 否则从上次轮到的位置往后挑下一个可用成员；它正忙时换下一个空闲的（不回到上一次那个），都不空闲就排队等它。
 */
function rotate(inp: RouteInput, key: string, members: string[], ok: (id: string) => boolean, byId: Map<string, AccountInfo>): RoutePick | undefined {
  const stick = (inp.recent ?? []).find((id) => members.includes(id) && !!inp.threads[id] && ok(id))
  if (stick) return { account: byId.get(stick)! }
  const last = inp.groupLast?.[key]
  const idle = (id: string): boolean => ok(id) && byId.get(id)!.status !== 'busy' && (inp.load[id] ?? 0) === 0
  const rank = (id: string): number => tierRank(byId.get(id)!)
  // 空闲成员按档位挑：热 → 暖（都跳过上一次那个，保持轮换）；醒着的只剩上一次那个时继续用它，不去唤醒冷账号
  let id: string | undefined
  for (const r of [0, 1]) {
    id ??= pickRound(members, last, (x) => x !== last && idle(x) && rank(x) === r)
  }
  if (!id) {
    const coldNext = pickRound(members, last, (x) => x !== last && idle(x))
    id = coldNext && last && idle(last) && rank(last) <= 1 ? last : coldNext
  }
  // 其余按原逻辑：轮到的成员空闲就用它，否则在它那里排队
  id ??= pickRound(members, last, ok)
  return id ? { account: byId.get(id)!, rotateKey: key } : undefined
}

export function pickAccount(inp: RouteInput): RoutePick {
  const now = inp.now ?? Date.now()
  const ex = inp.exclude ?? new Set<string>()
  const byId = new Map(inp.accounts.map((a) => [a.id, a]))
  // 自动挑选一律跳过退出自动使用的账号
  const ok = (id: string): boolean => {
    const a = byId.get(id)
    return !!a && !ex.has(id) && availability(a, now).ok && autoUsable(a)
  }
  const groups = sanitizeGroups(inp.groups ?? [])
  if (inp.req.route.kind === 'group') {
    const gid = inp.req.route.groupId
    const g = groups.find((x) => x.id === gid)
    if (!g) throw new Error('指定的分组不存在')
    const members = groupAccounts(g, inp.accounts).map((a) => a.id)
    const r = rotate(inp, gid, members, ok, byId)
    if (!r) throw new Error(`${g.name} 组里没有可用的网页 AI`)
    return r
  }
  let preferPlatform: Platform | undefined
  if (inp.req.route.kind === 'account') {
    const id = inp.req.route.accountId
    const a = byId.get(id)
    if (!a) {
      if (inp.req.strict) throw new Error('指定的账号不存在')
    } else {
      const av = availability(a, now)
      const autoBlocked = !!inp.autoSource && !autoUsable(a)
      if (av.ok && !ex.has(a.id) && !autoBlocked) return { account: a }
      if (inp.req.strict) throw new Error(`指定账号不可用：${ex.has(a.id) ? '本次发送已失败' : autoBlocked ? autoOffReason(a) : av.reason}`)
      preferPlatform = a.platform
    }
  }
  if (!inp.accounts.some((a) => ok(a.id))) {
    const off = inp.accounts.filter((a) => availability(a, now).ok && !autoUsable(a))
    if (off.length) throw new Error(`没有可自动使用的网页 AI 账号（${off.map((a) => `${a.label}：${autoOffReason(a)}`).join('；')}）；可在输入框直接指定账号发送`)
    throw new Error('没有可用的网页 AI 账号（请在左侧添加账号并登录）')
  }
  if (!preferPlatform) {
    // 自动轮询：全部账号按平台顺序轮流；要画图时只在能生图的平台里轮
    let members = allAccountsOrdered(groups, inp.accounts).map((a) => a.id)
    if (wantsImage(inp.req)) {
      const img = members.filter((id) => IMAGE_PLATFORMS.includes(byId.get(id)!.platform))
      if (img.some(ok)) members = img
    }
    const r = rotate(inp, ALL_GROUP, members, ok, byId)
    if (r) return r
  }
  // 指定账号不可用（非严格）：在同平台优先的前提下挑最合适的替补
  const img = wantsImage(inp.req)
  const cands = inp.accounts.filter((a) => ok(a.id))
  const score = (a: AccountInfo): number => {
    let s = 0
    if (inp.threads[a.id]) s += 100
    if (img && IMAGE_PLATFORMS.includes(a.platform)) s += 60
    if (preferPlatform && a.platform === preferPlatform) s += 40
    const load = inp.load[a.id] ?? 0
    if (a.status === 'ready' && load === 0) s += 30
    else if (a.status === 'loading' || a.status === 'sleeping') s += 15
    // 档位：热 / 暖优先（冷账号首条消息要先打开网页）
    s += (2 - tierRank(a)) * 8
    s -= load * 25
    // 越久没用越优先（最多 +10）
    const idle = now - (inp.lastUsed[a.id] ?? 0)
    s += Math.min(10, idle / 60_000)
    return s
  }
  const best = cands.reduce((b, a) => (score(a) > score(b) ? a : b))
  const out: RoutePick = { account: best }
  if (inp.req.route.kind === 'account' && best.id !== inp.req.route.accountId) out.switched = inp.req.route.accountId
  return out
}
