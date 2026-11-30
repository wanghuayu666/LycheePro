import { describe, expect, it } from 'vitest'
import { MessageCoalescer, type CoalescerTimers } from '../coalesce'

function fakeTimers() {
  let now = 0
  let seq = 0
  const q = new Map<number, { at: number; fn: () => void }>()
  const t: CoalescerTimers = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq
      q.set(id, { at: now + ms, fn })
      return id
    },
    clearTimeout: (h) => void q.delete(h as number)
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = [...q.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (!next || next[1].at > end) break
      now = next[1].at
      q.delete(next[0])
      next[1].fn()
    }
    now = end
  }
  return { t, advance }
}

type M = { id: string; v: number }

describe('MessageCoalescer chat:message 合并', () => {
  it('首次立即发；100ms 内的多次合并为一次（发最后状态）', () => {
    const { t, advance } = fakeTimers()
    const out: M[] = []
    const c = new MessageCoalescer<M>((m) => out.push({ ...m }), 100, t)
    c.push({ id: 'a', v: 1 })
    expect(out).toEqual([{ id: 'a', v: 1 }])
    for (let v = 2; v <= 7; v++) {
      advance(10)
      c.push({ id: 'a', v })
    }
    expect(out).toHaveLength(1)
    advance(100)
    expect(out).toEqual([
      { id: 'a', v: 1 },
      { id: 'a', v: 7 }
    ])
  })
  it('定稿（最后一次）一定发出', () => {
    const { t, advance } = fakeTimers()
    const out: M[] = []
    const c = new MessageCoalescer<M>((m) => out.push({ ...m }), 100, t)
    c.push({ id: 'a', v: 1 })
    advance(50)
    c.push({ id: 'a', v: 99 })
    advance(60)
    expect(out.at(-1)).toEqual({ id: 'a', v: 99 })
  })
  it('发送时取对象的当前状态（不旧于之后的增量）', () => {
    const { t, advance } = fakeTimers()
    const out: M[] = []
    const c = new MessageCoalescer<M>((m) => out.push({ ...m }), 100, t)
    const m = { id: 'a', v: 1 }
    c.push(m)
    m.v = 2
    c.push(m)
    m.v = 3 // 之后又有 chat:stream 改动
    advance(100)
    expect(out.map((x) => x.v)).toEqual([1, 3])
  })
  it('不同消息互不影响，各自首次立即发、顺序保持', () => {
    const { t, advance } = fakeTimers()
    const out: string[] = []
    const c = new MessageCoalescer<M>((m) => out.push(`${m.id}${m.v}`), 100, t)
    c.push({ id: 'u', v: 1 })
    c.push({ id: 'a', v: 1 })
    c.push({ id: 'u', v: 2 })
    c.push({ id: 'a', v: 2 })
    advance(100)
    expect(out).toEqual(['u1', 'a1', 'u2', 'a2'])
  })
  it('窗口外的推送立即发', () => {
    const { t, advance } = fakeTimers()
    const out: number[] = []
    const c = new MessageCoalescer<M>((m) => out.push(m.v), 100, t)
    c.push({ id: 'a', v: 1 })
    advance(150)
    c.push({ id: 'a', v: 2 })
    expect(out).toEqual([1, 2])
  })
  it('flush / dispose 立即发出待发推送', () => {
    const { t } = fakeTimers()
    const out: number[] = []
    const c = new MessageCoalescer<M>((m) => out.push(m.v), 100, t)
    c.push({ id: 'a', v: 1 })
    c.push({ id: 'a', v: 2 })
    c.dispose()
    expect(out).toEqual([1, 2])
  })
})
