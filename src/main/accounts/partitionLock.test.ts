import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFLICT_TEXT, decideLock, isAppProcess, LOCK_FILE, parseLock, parseLsofFields, PartitionLocks, partitionDirName, type ProcProbe } from './partitionLock'

const probe = (alive: Record<number, number | null>): ProcProbe => ({
  alive: (pid) => pid in alive,
  startedAt: (pid) => alive[pid] ?? null
})

const self = { pid: 100, startedAt: 1_000_000 }

describe('decideLock', () => {
  it('无锁 → acquire', () => {
    expect(decideLock(null, self, probe({}))).toBe('acquire')
  })
  it('自己的锁 → acquire', () => {
    expect(decideLock({ pid: 100, startedAt: 5 }, self, probe({ 100: 1_000_000 }))).toBe('acquire')
  })
  it('持有进程已退出 → acquire', () => {
    expect(decideLock({ pid: 200, startedAt: 900_000 }, self, probe({}))).toBe('acquire')
  })
  it('pid 被别的进程复用（启动时间对不上）→ acquire', () => {
    expect(decideLock({ pid: 200, startedAt: 900_000 }, self, probe({ 200: 2_000_000 }))).toBe('acquire')
  })
  it('持有进程活着且启动时间一致（秒级误差内）→ conflict', () => {
    expect(decideLock({ pid: 200, startedAt: 900_000 }, self, probe({ 200: 902_000 }))).toBe('conflict')
  })
  it('活着但拿不到启动时间 → 保守判 conflict', () => {
    expect(decideLock({ pid: 200, startedAt: 900_000 }, self, probe({ 200: null }))).toBe('conflict')
  })
})

describe('parseLock', () => {
  it('合法 / 损坏 / 缺字段', () => {
    expect(parseLock('{"pid":12,"startedAt":34}')).toEqual({ pid: 12, startedAt: 34 })
    expect(parseLock('{oops')).toBeNull()
    expect(parseLock('{"pid":0,"startedAt":1}')).toBeNull()
    expect(parseLock('{"pid":3}')).toBeNull()
    expect(parseLock('')).toBeNull()
    expect(parseLock(null)).toBeNull()
  })
})

describe('parseLsofFields', () => {
  const files = new Map([
    ['/A/荔枝/Partitions/lz-a1/Cookies', 'a1'],
    ['/A/荔枝/Partitions/lz-b2/Network/Cookies', 'b2']
  ])
  it('p 行后跟 n 行，按账号归并 pid，去重并排除自己', () => {
    const out = ['p501', 'n/A/荔枝/Partitions/lz-a1/Cookies', 'n/A/荔枝/Partitions/lz-b2/Network/Cookies', 'p502', 'n/A/荔枝/Partitions/lz-a1/Cookies', 'n/A/荔枝/Partitions/lz-a1/Cookies', 'p100', 'n/A/荔枝/Partitions/lz-b2/Network/Cookies', ''].join('\n')
    const r = parseLsofFields(out, files, 100)
    expect(r.get('a1')).toEqual([501, 502])
    expect(r.get('b2')).toEqual([501])
  })
  it('不相关文件、空输出、无 pid 前缀的 n 行忽略', () => {
    expect(parseLsofFields('', files, 1).size).toBe(0)
    expect(parseLsofFields('n/A/荔枝/Partitions/lz-a1/Cookies', files, 1).size).toBe(0)
    expect(parseLsofFields('p9\nn/tmp/other\nf12', files, 1).size).toBe(0)
  })
})

describe('isAppProcess', () => {
  it.each(['Electron', 'Electron Helper (Renderer)', '/Applications/荔枝.app/Contents/MacOS/荔枝', 'lizhi-helper'])('是：%s', (c) => {
    expect(isAppProcess(c)).toBe(true)
  })
  it.each(['Google Chrome', 'sqlite3', 'mds_stores', 'Finder', ''])('否：%s', (c) => {
    expect(isAppProcess(c)).toBe(false)
  })
})

describe('PartitionLocks（临时目录）', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })
  const mk = () => {
    const root = mkdtempSync(join(tmpdir(), 'lzlock-'))
    dirs.push(root)
    const userData = join(root, '荔枝Pro')
    mkdirSync(userData, { recursive: true })
    return { root, userData }
  }

  it('拿锁写锁文件，release 删除', () => {
    const { root, userData } = mk()
    const locks = new PartitionLocks(userData, root, () => undefined, probe({}))
    expect(locks.acquire('a1')).toBeNull()
    const f = join(userData, 'Partitions', partitionDirName('a1'), LOCK_FILE)
    expect(parseLock(readFileSync(f, 'utf8'))?.pid).toBe(process.pid)
    locks.release('a1')
    expect(existsSync(f)).toBe(false)
  })

  it('别的活进程持有锁 → 冲突文字', () => {
    const { root, userData } = mk()
    const dir = join(userData, 'Partitions', partitionDirName('a1'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ pid: 4242, startedAt: 1000 }))
    const logs: string[] = []
    const locks = new PartitionLocks(userData, root, (t) => logs.push(t), probe({ 4242: 1000 }))
    expect(locks.acquire('a1')).toContain(CONFLICT_TEXT)
    expect(locks.conflictOf('a1')).toContain('4242')
    expect(logs.length).toBe(1)
  })
})
