/**
 * 网页 AI 平台分组（固定 5 个，组名 = 平台名）的纯函数（主进程与渲染层共用，可单测）。
 * 设置里按平台存：回答方式、是否折叠、组内顺序（members，账号 id；不在里面的账号按创建时间排在后面）。
 */
import { PLATFORMS, PLATFORM_LABEL, type AccountGroup, type AccountInfo, type GroupMode, type Platform } from './types'

export const GROUP_MODE_LABEL: Record<GroupMode, string> = { round: '轮询回答', all: '同时回答' }
export const GROUP_MODE_SHORT: Record<GroupMode, string> = { round: '轮询回答', all: '同时回答' }

/** 「全部账号」的伪分组 id（自动轮询 / 同时对话的轮询记录与回复记录用） */
export const ALL_GROUP = '__all'

function isPlatform(x: unknown): x is Platform {
  return typeof x === 'string' && (PLATFORMS as readonly string[]).includes(x)
}

/** 清洗：永远返回 5 个平台组（按固定顺序）；旧的自定义分组丢弃 */
export function sanitizeGroups(raw: unknown): AccountGroup[] {
  const arr = Array.isArray(raw) ? raw : []
  return PLATFORMS.map((p) => {
    const r = arr.find((g) => g && typeof g === 'object' && (g as AccountGroup).id === p) as Partial<AccountGroup> | undefined
    const members: string[] = []
    for (const m of Array.isArray(r?.members) ? r!.members : []) if (typeof m === 'string' && m && !members.includes(m)) members.push(m)
    return { id: p, name: PLATFORM_LABEL[p], mode: r?.mode === 'all' ? 'all' : 'round', collapsed: r?.collapsed === true, members }
  })
}

export function groupPlatform(groupId: string): Platform | undefined {
  return isPlatform(groupId) ? groupId : undefined
}

/** 组内账号（按设置里的顺序，其余按创建时间） */
export function groupAccounts<T extends Pick<AccountInfo, 'id' | 'platform' | 'createdAt'>>(group: Pick<AccountGroup, 'id' | 'members'> | undefined, accounts: T[], platform?: Platform): T[] {
  const p = platform ?? (group ? groupPlatform(group.id) : undefined)
  if (!p) return []
  const order = group?.members ?? []
  const rank = (id: string): number => {
    const i = order.indexOf(id)
    return i < 0 ? Number.MAX_SAFE_INTEGER : i
  }
  return accounts.filter((a) => a.platform === p).sort((a, b) => rank(a.id) - rank(b.id) || a.createdAt - b.createdAt)
}

/** 全部账号（平台固定顺序，组内按各组顺序）：自动轮询 / 同时对话用 */
export function allAccountsOrdered<T extends Pick<AccountInfo, 'id' | 'platform' | 'createdAt'>>(groups: AccountGroup[], accounts: T[]): T[] {
  const gs = sanitizeGroups(groups)
  return PLATFORMS.flatMap((p) => groupAccounts(gs.find((g) => g.id === p), accounts, p))
}

/** 组内拖动排序：把 id 移到 beforeId 前面（beforeId 为空：移到最后） */
export function reorderMember(groups: AccountGroup[], accounts: Pick<AccountInfo, 'id' | 'platform' | 'createdAt'>[], id: string, beforeId: string | null): AccountGroup[] {
  const a = accounts.find((x) => x.id === id)
  if (!a) return groups
  return sanitizeGroups(groups).map((g) => {
    if (g.id !== a.platform) return g
    const ids = groupAccounts(g, accounts).map((x) => x.id).filter((x) => x !== id)
    const i = beforeId ? ids.indexOf(beforeId) : -1
    if (i < 0) ids.push(id)
    else ids.splice(i, 0, id)
    return { ...g, members: ids }
  })
}

/**
 * 轮询挑选：从上一次选中的成员之后开始，按顺序找第一个可用且本次未失败的成员。
 * ok(id) 判断成员是否可用；没有可用成员返回 undefined。
 */
export function pickRound(members: string[], last: string | undefined, ok: (id: string) => boolean): string | undefined {
  if (!members.length) return undefined
  const start = last ? members.indexOf(last) + 1 : 0
  for (let i = 0; i < members.length; i++) {
    const id = members[(start + i) % members.length]!
    if (ok(id)) return id
  }
  return undefined
}
