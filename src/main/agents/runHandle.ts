/**
 * ExecutorRun 的通用实现：事件分发（订阅前的事件会缓存）、权限等待、取消、完成。
 */
import { randomUUID } from 'node:crypto'
import type { ExecutorEvent, ExecutorRun } from '../contracts'

export interface RunResult {
  ok: boolean
  summary: string
}

export class RunHandle implements ExecutorRun {
  readonly done: Promise<RunResult>
  private resolveDone!: (r: RunResult) => void
  private readonly listeners: ((ev: ExecutorEvent) => void)[] = []
  private backlog: ExecutorEvent[] = []
  private readonly pendingPerms = new Map<string, (allow: boolean) => void>()
  private settled = false
  private cancelled = false
  /** 由执行器设置：真正的取消动作 */
  cancelHook?: () => void

  constructor() {
    this.done = new Promise<RunResult>((res) => (this.resolveDone = res))
  }

  get isCancelled(): boolean {
    return this.cancelled
  }
  get isSettled(): boolean {
    return this.settled
  }

  onEvent(cb: (ev: ExecutorEvent) => void): void {
    this.listeners.push(cb)
    if (this.backlog.length) {
      const b = this.backlog
      this.backlog = []
      for (const ev of b) this.safeCall(cb, ev)
    }
  }

  emit(ev: ExecutorEvent): void {
    if (this.settled) return
    if (!this.listeners.length) {
      this.backlog.push(ev)
      if (this.backlog.length > 5000) this.backlog.shift()
      return
    }
    for (const l of this.listeners) this.safeCall(l, ev)
  }

  private safeCall(cb: (ev: ExecutorEvent) => void, ev: ExecutorEvent): void {
    try {
      cb(ev)
    } catch {
      /* 订阅者异常不影响执行 */
    }
  }

  /** 发出 permission 事件并等待 respond；取消 / 结束时视为拒绝 */
  askPermission(title: string, options?: { id: string; label: string; kind?: string }[]): Promise<boolean> {
    if (this.settled || this.cancelled) return Promise.resolve(false)
    const id = randomUUID()
    const opts = options?.length
      ? options
      : [
          { id: 'allow', label: '允许一次', kind: 'allow_once' },
          { id: 'reject', label: '拒绝', kind: 'reject_once' }
        ]
    return new Promise<boolean>((resolve) => {
      this.pendingPerms.set(id, resolve)
      this.emit({ type: 'permission', id, title, options: opts })
    })
  }

  get pendingPermissionCount(): number {
    return this.pendingPerms.size
  }

  respond(permissionId: string, allow: boolean): void {
    const f = this.pendingPerms.get(permissionId)
    if (!f) return
    this.pendingPerms.delete(permissionId)
    f(allow)
  }

  private rejectAllPerms(): void {
    for (const [id, f] of this.pendingPerms) {
      this.pendingPerms.delete(id)
      f(false)
    }
  }

  cancel(): void {
    if (this.settled || this.cancelled) return
    this.cancelled = true
    this.rejectAllPerms()
    try {
      this.cancelHook?.()
    } catch {
      /* ignore */
    }
  }

  finish(ok: boolean, summary: string): void {
    if (this.settled) return
    this.rejectAllPerms()
    this.settled = true
    this.resolveDone({ ok, summary })
  }
}

/** 简单信号量：控制同一执行器的并发会话数 */
export class Semaphore {
  private active = 0
  private readonly waiters: (() => void)[] = []
  constructor(private limit: number) {}

  setLimit(n: number): void {
    this.limit = Math.max(1, n)
    this.drain()
  }

  get running(): number {
    return this.active
  }
  get waiting(): number {
    return this.waiters.length
  }

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.active++
        let released = false
        resolve(() => {
          if (released) return
          released = true
          this.active--
          this.drain()
        })
      }
      if (this.active < this.limit) grant()
      else this.waiters.push(grant)
    })
  }

  private drain(): void {
    while (this.active < this.limit && this.waiters.length) this.waiters.shift()!()
  }
}
