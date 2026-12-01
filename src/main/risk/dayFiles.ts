/**
 * 按天分文件的追加写 + 保留期清理（发送账本、日志共用；FIXPLAN #37 P2-11）。
 * 文件名 <prefix>YYYY-MM-DD<suffix>，日期按本机时区。
 */
import { appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

export function localDay(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 本地时间戳 YYYY-MM-DD HH:mm:ss.SSS */
export function localStamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${localDay(ms)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

/** 该删的旧文件：文件名里的日期早于 now - keepDays 天（纯函数） */
export function expiredFiles(names: string[], prefix: string, suffix: string, now: number, keepDays: number): string[] {
  const cutoff = localDay(now - keepDays * 86_400_000)
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d{4}-\\d{2}-\\d{2})${suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
  return names.filter((n) => {
    const m = re.exec(n)
    return !!m && m[1]! < cutoff
  })
}

export class DayFiles {
  private lastPrune = ''
  constructor(
    private readonly dir: string,
    private readonly prefix: string,
    private readonly suffix: string,
    private readonly keepDays = 30
  ) {
    mkdirSync(dir, { recursive: true })
  }

  fileFor(ms: number): string {
    return join(this.dir, `${this.prefix}${localDay(ms)}${this.suffix}`)
  }

  append(text: string, now = Date.now()): void {
    const day = localDay(now)
    if (day !== this.lastPrune) {
      this.lastPrune = day
      this.prune(now)
    }
    appendFileSync(this.fileFor(now), text, { mode: 0o600 })
  }

  prune(now = Date.now()): void {
    try {
      for (const n of expiredFiles(readdirSync(this.dir), this.prefix, this.suffix, now, this.keepDays)) {
        try {
          unlinkSync(join(this.dir, n))
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }
}
