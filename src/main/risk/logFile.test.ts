import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const epipe = (): Error => Object.assign(new Error('EPIPE: broken pipe, write'), { code: 'EPIPE' })

describe('installLogTee', () => {
  const origConsole = globalThis.console
  afterEach(() => {
    globalThis.console = origConsole
    vi.resetModules()
  })

  it('console.warn 同步抛 EPIPE：不抛错、之后不再写 stderr，日志文件照写', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lz-logfile-'))
    const warn = vi.fn(() => {
      throw epipe()
    })
    globalThis.console = { ...origConsole, warn } as unknown as Console
    const { installLogTee } = await import('./logFile')
    installLogTee(dir)

    expect(() => console.warn('第一次写入')).not.toThrow()
    expect(() => console.warn('第二次写入')).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)

    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    const text = readFileSync(join(dir, files[0]), 'utf8')
    expect(text).toContain('第一次写入')
    expect(text).toContain('第二次写入')
  })

  it('stderr 的 EPIPE（异步 error 事件）不会成为未捕获异常', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lz-logfile-'))
    const warn = vi.fn()
    globalThis.console = { ...origConsole, warn } as unknown as Console
    const before = process.stderr.listenerCount('error')
    const { installLogTee } = await import('./logFile')
    installLogTee(dir)

    expect(process.stderr.listenerCount('error')).toBe(before + 1)
    expect(() => process.stderr.emit('error', epipe())).not.toThrow()
    expect(() => console.warn('stderr 坏了以后')).not.toThrow()
    expect(warn).not.toHaveBeenCalled()

    const files = readdirSync(dir)
    const text = readFileSync(join(dir, files[0]), 'utf8')
    expect(text).toContain('stderr 坏了以后')
  })
})
