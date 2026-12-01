/**
 * 主进程日志：每行加本地时间戳，同时写 stdout（保持 /tmp/lizhipro-run.log 照旧）与
 * userData/lizhi/logs/lizhi-YYYY-MM-DD.log（按天轮转，保留 30 天；FIXPLAN #37 P2-11）。
 */
import { format } from 'node:util'
import { DayFiles, localStamp } from './dayFiles'

let installed = false

export function installLogTee(dir: string): void {
  if (installed) return
  installed = true
  const files = new DayFiles(dir, 'lizhi-', '.log', 30)
  const wrap = (level: 'log' | 'info' | 'warn' | 'error'): void => {
    const orig = console[level].bind(console)
    console[level] = (...args: unknown[]): void => {
      const now = Date.now()
      const tag = level === 'log' || level === 'info' ? '' : ` ${level.toUpperCase()}`
      const line = `[${localStamp(now)}]${tag} ${format(...args)}`
      orig(line)
      try {
        files.append(`${line}\n`, now)
      } catch {
        /* 磁盘问题不影响运行 */
      }
    }
  }
  wrap('log')
  wrap('info')
  wrap('warn')
  wrap('error')
}
