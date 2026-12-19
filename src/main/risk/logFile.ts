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
  // console.log/info 写 stdout，console.warn/error 写 stderr。
  // 从终端 / 启动器启动后，对方的管道可能先关掉：这时再写会抛 / 触发 EPIPE
  // （未捕获 → Electron 弹「A JavaScript error occurred in the main process」）。
  // 哪个流坏了就不再写它（日志文件照写），别让日志把主进程带崩。
  const streamOk = { stdout: true, stderr: true }
  process.stdout?.on('error', () => {
    streamOk.stdout = false
  })
  process.stderr?.on('error', () => {
    streamOk.stderr = false
  })
  const wrap = (level: 'log' | 'info' | 'warn' | 'error'): void => {
    const orig = console[level].bind(console)
    const stream = level === 'warn' || level === 'error' ? 'stderr' : 'stdout'
    console[level] = (...args: unknown[]): void => {
      const now = Date.now()
      const tag = level === 'log' || level === 'info' ? '' : ` ${level.toUpperCase()}`
      const line = `[${localStamp(now)}]${tag} ${format(...args)}`
      if (streamOk[stream]) {
        try {
          orig(line)
        } catch {
          streamOk[stream] = false
        }
      }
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
