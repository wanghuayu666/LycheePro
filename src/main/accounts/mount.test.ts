import { describe, expect, it } from 'vitest'
import { mountFor, mountOps, needsFrame } from './mount'

describe('视图挂载状态机（#33）', () => {
  it('显示中挂主窗口；空闲摘下；其余挂停车窗口', () => {
    expect(mountFor({ shown: true, idle: true })).toBe('host')
    expect(mountFor({ shown: false, idle: true })).toBe('detached')
    expect(mountFor({ shown: false, idle: false })).toBe('parked')
    // 截图中绝不摘下
    expect(mountFor({ shown: false, idle: true, capturing: 1 })).toBe('parked')
  })

  it('切换操作序列', () => {
    expect(mountOps('parked', 'parked')).toEqual([])
    expect(mountOps('parked', 'detached')).toEqual(['detach'])
    expect(mountOps('detached', 'parked')).toEqual(['attachParking'])
    expect(mountOps('detached', 'host')).toEqual(['attachHost'])
    expect(mountOps('host', 'parked')).toEqual(['detach', 'attachParking'])
    expect(mountOps('parked', 'host')).toEqual(['detach', 'attachHost'])
    expect(mountOps('host', 'detached')).toEqual(['detach'])
  })

  it('只有从摘下挂回才需要等一帧', () => {
    expect(needsFrame('detached', 'parked')).toBe(true)
    expect(needsFrame('detached', 'host')).toBe(true)
    expect(needsFrame('parked', 'host')).toBe(false)
    expect(needsFrame('detached', 'detached')).toBe(false)
  })

  it('空闲周期：停车 → 摘下 → 发送时挂回 → 再空闲摘下', () => {
    let st = mountFor({ shown: false, idle: false })
    const trace: string[] = []
    for (const next of [{ idle: true }, { idle: false }, { idle: true }]) {
      const to = mountFor({ shown: false, ...next })
      trace.push(...mountOps(st, to))
      st = to
    }
    expect(trace).toEqual(['detach', 'attachParking', 'detach'])
  })
})
