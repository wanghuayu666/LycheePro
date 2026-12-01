/**
 * 账号分区独占（FIXPLAN #36 ⑥）：同一个账号（同一份登录数据）不得被两个程序同时使用。
 *
 *  - 自己的锁：userData/Partitions/lz-<id>/.lock 写 {pid, startedAt}；已有锁且持有进程还活着（pid 未被复用）→ 冲突。
 *  - 别的程序：荔枝Pro 的分区是从旧荔枝克隆来的，账号 id 相同。扫描 appData 下其它应用目录里的同名分区
 *    （…/Partitions/lz-<id>），用 lsof 看是否有 Electron / 荔枝进程正打开其中的 Cookies 数据库。
 * 冲突的账号置为 error「另一程序正在使用此账号」，不加载网页。
 *
 * 判定逻辑是纯函数（decideLock / parseLock / isAppProcess / parseLsofFields），系统调用集中在 PartitionLocks。
 */
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export interface LockInfo {
  pid: number
  /** 进程启动时间（毫秒时间戳） */
  startedAt: number
}

export interface ProcProbe {
  alive(pid: number): boolean
  /** 进程启动时间；拿不到返回 null */
  startedAt(pid: number): number | null
}

/** 启动时间允许的误差（ps 的 lstart 只到秒） */
const START_SLACK_MS = 5_000

export const LOCK_FILE = '.lock'
export const CONFLICT_TEXT = '另一程序正在使用此账号'

export function parseLock(text: string | null | undefined): LockInfo | null {
  if (!text) return null
  try {
    const j = JSON.parse(text) as Partial<LockInfo>
    if (typeof j.pid === 'number' && j.pid > 0 && typeof j.startedAt === 'number' && Number.isFinite(j.startedAt)) return { pid: j.pid, startedAt: j.startedAt }
  } catch {
    /* 损坏的锁文件视为无锁 */
  }
  return null
}

/** 已有锁 → 能否拿到：无锁 / 自己 / 持有者已退出 / pid 被别的进程复用 → acquire；否则 conflict */
export function decideLock(existing: LockInfo | null, self: LockInfo, probe: ProcProbe): 'acquire' | 'conflict' {
  if (!existing) return 'acquire'
  if (existing.pid === self.pid) return 'acquire'
  if (!probe.alive(existing.pid)) return 'acquire'
  const real = probe.startedAt(existing.pid)
  if (real !== null && Math.abs(real - existing.startedAt) > START_SLACK_MS) return 'acquire'
  return 'conflict'
}

/** lsof -F pn 的输出（p<pid> 行后跟 n<文件> 行）→ 账号 → pid 列表（排除 selfPid） */
export function parseLsofFields(out: string, fileToId: ReadonlyMap<string, string>, selfPid: number): Map<string, number[]> {
  const res = new Map<string, number[]>()
  let pid = 0
  for (const line of String(out || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1)) || 0
    else if (line.startsWith('n') && pid && pid !== selfPid) {
      const id = fileToId.get(line.slice(1))
      if (!id) continue
      const list = res.get(id) ?? []
      if (!list.includes(pid)) list.push(pid)
      res.set(id, list)
    }
  }
  return res
}

/** 进程命令名是否像 Electron 应用（荔枝 / 旧荔枝 / 其 Helper） */
export function isAppProcess(comm: string): boolean {
  return /electron|荔枝|lizhi/i.test(comm)
}

/** 分区目录名（Electron：persist:lz-<id> → Partitions/lz-<id>） */
export function partitionDirName(id: string): string {
  return `lz-${id}`
}

/* ------------------------------------------------------------------ 系统调用 */

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function procStartedAt(pid: number): number | null {
  if (process.platform === 'win32') return null
  const r = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 1500 })
  const t = Date.parse(String(r.stdout || '').trim())
  return Number.isFinite(t) ? t : null
}

function procComm(pid: number): string {
  if (process.platform === 'win32') return ''
  const r = spawnSync('/bin/ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 1500 })
  return String(r.stdout || '').trim()
}

const SYS_PROBE: ProcProbe = { alive, startedAt: procStartedAt }

export class PartitionLocks {
  private readonly self: LockInfo = { pid: process.pid, startedAt: Math.round(Date.now() - process.uptime() * 1000) }
  private readonly held = new Set<string>()
  /** 冲突结论缓存：id → {原因, 检查时间} */
  private readonly conflicts = new Map<string, { text: string; at: number }>()
  /** 别的程序是否正在用（lsof 结论）：id → pids */
  private foreign = new Map<string, number[]>()
  private foreignAt = 0
  private refreshing = false

  constructor(
    private readonly userData: string,
    private readonly appData: string,
    private readonly log: (text: string) => void = () => undefined,
    private readonly probe: ProcProbe = SYS_PROBE
  ) {}

  private lockPath(id: string): string {
    return join(this.userData, 'Partitions', partitionDirName(id), LOCK_FILE)
  }

  /** 其它应用目录里的同名分区（旧荔枝的克隆等） */
  private foreignDirs(id: string): string[] {
    const out: string[] = []
    const own = resolve(this.userData)
    let names: string[] = []
    try {
      names = readdirSync(this.appData)
    } catch {
      return out
    }
    for (const n of names) {
      const root = resolve(join(this.appData, n))
      if (root === own) continue
      const dir = join(root, 'Partitions', partitionDirName(id))
      if (existsSync(dir)) out.push(dir)
    }
    return out
  }

  /** 用 lsof 一次查完所有账号在其它应用目录里的 Cookies 是否被 Electron 进程打开（异步；启动时一次，之后定时刷新） */
  async refreshForeign(ids: string[]): Promise<void> {
    if (process.platform === 'win32' || this.refreshing) return
    this.refreshing = true
    try {
      const files = new Map<string, string>()
      for (const id of ids) {
        for (const dir of this.foreignDirs(id)) {
          for (const f of [join(dir, 'Cookies'), join(dir, 'Network', 'Cookies')]) if (existsSync(f)) files.set(f, id)
        }
      }
      const next = new Map<string, number[]>()
      if (files.size) {
        // lsof 没有匹配时退出码为 1，照样读 stdout
        const out = await new Promise<string>((res) => execFile('/usr/sbin/lsof', ['-F', 'pn', '--', ...files.keys()], { encoding: 'utf8', timeout: 8000 }, (_err, stdout) => res(String(stdout || ''))))
        for (const [id, pids] of parseLsofFields(out, files, process.pid)) {
          const app = pids.filter((p) => isAppProcess(procComm(p)))
          if (app.length) next.set(id, app)
        }
      }
      this.foreign = next
      this.foreignAt = Date.now()
      // 别的程序已经不用了：清掉旧结论（自己的锁文件冲突在下次 acquire 时重新判定）
      for (const id of [...this.conflicts.keys()]) if (!next.has(id)) this.conflicts.delete(id)
    } finally {
      this.refreshing = false
    }
  }

  get foreignCheckedAt(): number {
    return this.foreignAt
  }

  /** 尝试独占账号分区：成功返回 null，冲突返回原因（同时记日志） */
  acquire(id: string): string | null {
    if (this.held.has(id)) {
      const pids = this.foreign.get(id)
      if (!pids?.length) return null
      // 已持有但随后发现别的程序也在用
      return this.conflict(id, `${CONFLICT_TEXT}（进程 ${pids.join(', ')}）`)
    }
    const pids = this.foreign.get(id)
    if (pids?.length) return this.conflict(id, `${CONFLICT_TEXT}（进程 ${pids.join(', ')}）`)
    // 刚判过冲突：1 分钟内不重复查进程
    const recent = this.conflicts.get(id)
    if (recent && Date.now() - recent.at < 60_000) return recent.text
    const file = this.lockPath(id)
    let existing: LockInfo | null = null
    try {
      existing = parseLock(readFileSync(file, 'utf8'))
    } catch {
      /* 无锁 */
    }
    if (decideLock(existing, this.self, this.probe) === 'conflict') return this.conflict(id, `${CONFLICT_TEXT}（进程 ${existing!.pid}）`)
    try {
      mkdirSync(join(this.userData, 'Partitions', partitionDirName(id)), { recursive: true })
      writeFileSync(file, JSON.stringify(this.self), { mode: 0o600 })
    } catch (e) {
      this.log(`[分区锁] 写锁文件失败 ${id}：${String((e as Error)?.message || e)}`)
    }
    this.held.add(id)
    this.conflicts.delete(id)
    return null
  }

  private conflict(id: string, text: string): string {
    const prev = this.conflicts.get(id)
    if (!prev || prev.text !== text) this.log(`[分区锁] 账号 ${id.slice(0, 8)}：${text}，不加载网页`)
    this.conflicts.set(id, { text, at: Date.now() })
    return text
  }

  /** 最近一次的冲突结论（没有冲突返回 undefined） */
  conflictOf(id: string): string | undefined {
    return this.conflicts.get(id)?.text
  }

  release(id: string): void {
    if (!this.held.delete(id)) return
    const file = this.lockPath(id)
    try {
      if (parseLock(readFileSync(file, 'utf8'))?.pid === this.self.pid) unlinkSync(file)
    } catch {
      /* ignore */
    }
  }

  releaseAll(): void {
    for (const id of [...this.held]) this.release(id)
  }
}
