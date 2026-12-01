/**
 * 会话按日期收纳（纯函数，可单测）：置顶在最上；今天一组（可折叠，默认展开）；之前每天一组（按最后一次消息的日期）。
 */
export interface DayGroup<T> {
  /** YYYY-MM-DD（本地日期） */
  key: string
  label: string
  items: T[]
}

export function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 「昨天 · 11月28日」「11月27日」「2025年12月30日」 */
export function dayLabel(key: string, now: number): string {
  const [y, m, d] = key.split('-').map(Number) as [number, number, number]
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const md = `${m}月${d}日`
  if (key === dayKey(yesterday.getTime())) return `昨天 · ${md}`
  return y === new Date(now).getFullYear() ? md : `${y}年${md}`
}

export function groupByDay<T extends { id: string; updatedAt: number }>(
  sorted: T[],
  isPinned: (c: T) => boolean,
  now: number
): { pinned: T[]; today: T[]; days: DayGroup<T>[] } {
  const today = dayKey(now)
  const out = { pinned: [] as T[], today: [] as T[], days: [] as DayGroup<T>[] }
  const map = new Map<string, DayGroup<T>>()
  for (const c of sorted) {
    if (isPinned(c)) {
      out.pinned.push(c)
      continue
    }
    const k = dayKey(c.updatedAt)
    // 今天（以及时钟偏差导致的「未来」）归入「今天」组
    if (k >= today) {
      out.today.push(c)
      continue
    }
    let g = map.get(k)
    if (!g) {
      g = { key: k, label: dayLabel(k, now), items: [] }
      map.set(k, g)
      out.days.push(g)
    }
    g.items.push(c)
  }
  out.days.sort((a, b) => (a.key < b.key ? 1 : -1))
  for (const g of out.days) g.items.sort((a, b) => b.updatedAt - a.updatedAt)
  return out
}

/** 距下一个本地零点的毫秒数（跨天自动收纳用） */
export function msToMidnight(now: number): number {
  const d = new Date(now)
  d.setHours(24, 0, 0, 0)
  return d.getTime() - now + 50
}

/** 「今天」组展开状态（localStorage 原值）：只有明确存了 "0" 才是收起，其它（没存过 / 损坏）都按默认展开 */
export function parseTodayOpen(raw: string | null | undefined): boolean {
  return raw !== '0'
}
