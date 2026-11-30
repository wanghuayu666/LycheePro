/**
 * chat:message 合并：同一条消息 100ms 内的多次整条推送合并。
 *  - 首次（窗口外）立即发出：渲染端要先知道这条消息，后续 chat:stream 增量才有地方应用；
 *  - 窗口内的后续推送只记下最新对象，窗口结束时发一次（发的是当时的最新状态，定稿那一次一定会发出）；
 *  - 发送时取的是消息对象的当前状态，因此始终是「不旧于」已发出的 chat:stream 的完整快照，顺序不会倒退。
 */
export const MESSAGE_COALESCE_MS = 100

export interface CoalescerTimers {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(h: unknown): void
}

const realTimers: CoalescerTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
}

interface Slot<T> {
  lastSent: number
  pending?: T
  timer?: unknown
}

export class MessageCoalescer<T extends { id: string }> {
  private readonly slots = new Map<string, Slot<T>>()

  constructor(
    private readonly send: (m: T) => void,
    private readonly windowMs = MESSAGE_COALESCE_MS,
    private readonly timers: CoalescerTimers = realTimers
  ) {}

  push(m: T): void {
    const now = this.timers.now()
    const slot = this.slots.get(m.id)
    if (!slot || (slot.timer === undefined && now - slot.lastSent >= this.windowMs)) {
      this.slots.set(m.id, { lastSent: now })
      this.send(m)
      this.gc(now)
      return
    }
    slot.pending = m
    if (slot.timer === undefined) {
      const wait = Math.max(0, slot.lastSent + this.windowMs - now)
      slot.timer = this.timers.setTimeout(() => this.fire(m.id), wait)
    }
  }

  /** 立即发出某条消息的待发推送（例如需要严格先于其它事件到达时） */
  flush(id?: string): void {
    const ids = id ? [id] : Array.from(this.slots.keys())
    for (const k of ids) {
      const slot = this.slots.get(k)
      if (!slot || slot.timer === undefined) continue
      this.timers.clearTimeout(slot.timer)
      this.fire(k)
    }
  }

  dispose(): void {
    this.flush()
    this.slots.clear()
  }

  private fire(id: string): void {
    const slot = this.slots.get(id)
    if (!slot) return
    slot.timer = undefined
    const m = slot.pending
    slot.pending = undefined
    if (!m) return
    slot.lastSent = this.timers.now()
    this.send(m)
  }

  /** 清理早已空闲的记录，避免 Map 无限增长 */
  private gc(now: number): void {
    if (this.slots.size < 256) return
    for (const [k, s] of this.slots) if (s.timer === undefined && now - s.lastSent > this.windowMs * 10) this.slots.delete(k)
  }
}
