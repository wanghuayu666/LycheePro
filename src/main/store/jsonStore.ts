/**
 * 简单 JSON 文件存储：原子写入（tmp + rename），写入节流合并。
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function dataDir(...parts: string[]): string {
  const dir = join(app.getPath('userData'), 'lizhi', ...parts)
  mkdirSync(dir, { recursive: true })
  return dir
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeJsonNow(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, file)
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()
const pendingValues = new Map<string, unknown>()

/** 合并写入（默认 300ms），进程退出前调用 flushAll() */
export function writeJson(file: string, value: unknown, delayMs = 300): void {
  pendingValues.set(file, value)
  if (timers.has(file)) return
  timers.set(
    file,
    setTimeout(() => {
      timers.delete(file)
      const v = pendingValues.get(file)
      pendingValues.delete(file)
      try {
        writeJsonNow(file, v)
      } catch (e) {
        console.error('[jsonStore] write failed', file, e)
      }
    }, delayMs)
  )
}

export function flushAll(): void {
  for (const [file, t] of timers) {
    clearTimeout(t)
    timers.delete(file)
    const v = pendingValues.get(file)
    pendingValues.delete(file)
    try {
      writeJsonNow(file, v)
    } catch {
      /* ignore */
    }
  }
}

/** 一个带内存缓存的 JSON 文档 */
export class JsonDoc<T> {
  private value: T
  constructor(
    readonly file: string,
    fallback: T
  ) {
    this.value = readJson(file, fallback)
  }
  get(): T {
    return this.value
  }
  set(v: T): void {
    this.value = v
    writeJson(this.file, v)
  }
  update(fn: (v: T) => T | void): T {
    const r = fn(this.value)
    if (r !== undefined) this.value = r as T
    writeJson(this.file, this.value)
    return this.value
  }
}
