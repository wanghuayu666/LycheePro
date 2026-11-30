import { describe, expect, it } from 'vitest'
import {
  IDLE_GRACE_MS,
  idleDecision,
  isActivityUp,
  nextOpenTurn,
  OPEN_TURN_MAX_MS,
  type IdleInput
} from './idle'

const base: IdleInput = { now: 100_000, shown: false, busy: false, capturing: 0, openTurn: false, lastActivity: 0 }

describe('idleDecision 空闲节流状态机', () => {
  it('无活动超过 10 秒 → 空闲', () => {
    expect(idleDecision(base)).toEqual({ idle: true, recheckIn: null })
  })
  it('显示中 / 忙碌 / 截图中绝不空闲，也不需要定时复查', () => {
    for (const p of [{ shown: true }, { busy: true }, { capturing: 1 }]) {
      expect(idleDecision({ ...base, ...p, lastActivity: base.now - 999_999 })).toEqual({ idle: false, recheckIn: null })
    }
  })
  it('回合结束 10 秒内不空闲，并给出剩余时间', () => {
    const d = idleDecision({ ...base, lastActivity: base.now - 4000 })
    expect(d.idle).toBe(false)
    expect(d.recheckIn).toBe(IDLE_GRACE_MS - 4000)
  })
  it('回合未收尾（turn_final 前）即使很久没消息也不空闲', () => {
    const d = idleDecision({ ...base, openTurn: true, lastActivity: base.now - 120_000 })
    expect(d.idle).toBe(false)
    expect(d.recheckIn).toBe(OPEN_TURN_MAX_MS - 120_000)
  })
  it('回合未收尾但超过兜底时长 → 空闲', () => {
    expect(idleDecision({ ...base, now: OPEN_TURN_MAX_MS + 1, openTurn: true, lastActivity: 0 }).idle).toBe(true)
  })
  it('一个完整流程：发送 → 生成 → 收尾 → 10 秒后空闲 → 再发送立即恢复', () => {
    let t = 0
    const st = { busy: false, openTurn: null as string | null, last: 0 }
    const at = (): ReturnType<typeof idleDecision> => idleDecision({ now: t, shown: false, busy: st.busy, capturing: 0, openTurn: !!st.openTurn, lastActivity: st.last })
    t = 60_000
    expect(at().idle).toBe(true)
    st.busy = true
    st.last = t
    expect(at().idle).toBe(false)
    st.openTurn = nextOpenTurn(st.openTurn, { type: 'turn_start', turnId: 'a' })
    t += 30_000
    st.busy = false // chatService 已置回就绪，但页面还在 L2 复核
    expect(at().idle).toBe(false)
    st.openTurn = nextOpenTurn(st.openTurn, { type: 'turn_end', turnId: 'a' })
    expect(st.openTurn).toBe('a')
    t += 60_000
    st.last = t
    st.openTurn = nextOpenTurn(st.openTurn, { type: 'turn_final', turnId: 'a' })
    expect(st.openTurn).toBeNull()
    t += 9_000
    expect(at().idle).toBe(false)
    t += 2_000
    expect(at().idle).toBe(true)
    st.busy = true
    expect(at().idle).toBe(false)
  })
})

describe('捕获活动与回合跟踪', () => {
  it('只有捕获相关的上行消息算活动', () => {
    for (const t of ['turn_start', 'turn_delta', 'turn_end', 'turn_final', 'asset_request', 'app_frame', 'reply']) expect(isActivityUp(t)).toBe(true)
    for (const t of ['log', 'hello', 'identity', 'quota', 'needs_login', 'captcha']) expect(isActivityUp(t)).toBe(false)
  })
  it('turn_final 只关闭当前回合；新回合覆盖旧回合', () => {
    expect(nextOpenTurn('a', { type: 'turn_final', turnId: 'b' })).toBe('a')
    expect(nextOpenTurn('a', { type: 'turn_start', turnId: 'b' })).toBe('b')
    expect(nextOpenTurn('a', { type: 'turn_delta', turnId: 'a' })).toBe('a')
    expect(nextOpenTurn(null, { type: 'turn_final', turnId: 'x' })).toBeNull()
  })
})
