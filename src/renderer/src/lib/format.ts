/** 毫秒 → 「1.2 秒」「1 分 50 秒」 */
export function formatDuration(ms: number | undefined | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  const s = ms / 1000
  if (s < 10) return `${s.toFixed(1)} 秒`
  if (s < 60) return `${Math.round(s)} 秒`
  const m = Math.floor(s / 60)
  const rs = Math.round(s % 60)
  if (m < 60) return rs ? `${m} 分 ${rs} 秒` : `${m} 分`
  const h = Math.floor(m / 60)
  return `${h} 小时 ${m % 60} 分`
}

/** 时间戳 → 「刚刚」「5 分钟前」「11-27 14:03」 */
export function formatRelative(ts: number, now = Date.now()): string {
  const d = now - ts
  if (d < 60_000) return '刚刚'
  if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
  const date = new Date(ts)
  const today = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (date.toDateString() === today.toDateString()) return hm
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`
}

/** 主进程抛出的错误去掉 Electron 前缀 */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 气泡时间（精确到秒）：今天 13:52:07；今年 11-28 13:52:07；跨年 2025-11-28 13:52:07 */
export function formatMsgTime(ts: number, now = Date.now()): string {
  const d = new Date(ts)
  const n = new Date(now)
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  if (d.getFullYear() !== n.getFullYear()) return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`
  if (d.getMonth() !== n.getMonth() || d.getDate() !== n.getDate()) return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`
  return hm
}

/** 悬停用完整时间：2026-11-29 13:52:07 */
export function formatFullTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}
