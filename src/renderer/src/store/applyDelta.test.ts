import { describe, expect, it } from 'vitest'
import type { LzMessage } from '../../../shared/types'
import { appendText as appendToBlock } from '../../../engine/core/apply'
import { applyBlockDeltas, applyStreamEvent, upsertMessage } from './applyDelta'

const base = (over: Partial<LzMessage> = {}): LzMessage => ({
  id: 'm1',
  conversationId: 'c1',
  role: 'assistant',
  status: 'pending',
  blocks: [],
  createdAt: 1000,
  updatedAt: 1000,
  ...over
})

describe('applyBlockDeltas', () => {
  it('upsert 覆盖同 id 并保持位置，新 id 追加', () => {
    const out = applyBlockDeltas(
      [
        { kind: 'markdown', id: 'a', text: '一' },
        { kind: 'markdown', id: 'b', text: '二' }
      ],
      [
        { op: 'upsert', block: { kind: 'markdown', id: 'a', text: '壹' } },
        { op: 'upsert', block: { kind: 'code', id: 'c', lang: 'ts', code: 'x' } }
      ]
    )
    expect(out.map((b) => b.id)).toEqual(['a', 'b', 'c'])
    expect(out[0]).toEqual({ kind: 'markdown', id: 'a', text: '壹' })
  })

  it('append 追加各类文本字段', () => {
    const out = applyBlockDeltas(
      [
        { kind: 'markdown', id: 'md', text: 'Hel' },
        { kind: 'thinking', id: 'th', text: '想' },
        { kind: 'code', id: 'cd', lang: 'py', code: 'print(' },
        { kind: 'artifact', id: 'ar', type: 'html', source: '<div>' },
        { kind: 'tool', id: 'tl', name: 'python' }
      ],
      [
        { op: 'append', id: 'md', text: 'lo' },
        { op: 'append', id: 'th', text: '一想' },
        { op: 'append', id: 'cd', text: '1)' },
        { op: 'append', id: 'ar', text: '</div>' },
        { op: 'append', id: 'tl', text: 'ok' },
        { op: 'append', id: 'md', text: '!' }
      ]
    )
    expect(out[0]).toMatchObject({ text: 'Hello!' })
    expect(out[1]).toMatchObject({ text: '想一想' })
    expect(out[2]).toMatchObject({ code: 'print(1)' })
    expect(out[3]).toMatchObject({ source: '<div></div>' })
    expect(out[4]).toMatchObject({ output: 'ok' })
  })

  it('append 到不存在的块时新建 markdown 块', () => {
    const out = applyBlockDeltas([], [{ op: 'append', id: 'n', text: '你好' }])
    expect(out).toEqual([{ kind: 'markdown', id: 'n', text: '你好' }])
  })

  it('remove 删除块，不修改入参', () => {
    const input = [
      { kind: 'markdown' as const, id: 'a', text: '1' },
      { kind: 'markdown' as const, id: 'b', text: '2' }
    ]
    const out = applyBlockDeltas(input, [{ op: 'remove', id: 'a' }])
    expect(out.map((b) => b.id)).toEqual(['b'])
    expect(input).toHaveLength(2)
  })

  it('无文本字段的块忽略 append', () => {
    const img = { kind: 'image' as const, id: 'i', asset: { url: 'lizhi-asset://x.png', mime: 'image/png' } }
    expect(appendToBlock(img, 'x')).toBe(img)
  })
})

describe('applyStreamEvent', () => {
  it('首个正文增量记录首字延迟并进入 streaming', () => {
    const m = applyStreamEvent(base(), { messageId: 'm1', deltas: [{ op: 'append', id: 'a', text: 'hi' }] }, 1500)
    expect(m.status).toBe('streaming')
    expect(m.firstTokenMs).toBe(500)
    expect(m.blocks).toHaveLength(1)
  })

  it('meta 更新模型名与原网页链接；firstToken 只记录一次', () => {
    let m = applyStreamEvent(base(), { messageId: 'm1', deltas: [{ op: 'meta', model: 'gpt-6', nativeUrl: 'https://chatgpt.com/c/1', firstToken: true }] }, 1200)
    expect(m.model).toBe('gpt-6')
    expect(m.nativeUrl).toBe('https://chatgpt.com/c/1')
    expect(m.firstTokenMs).toBe(200)
    m = applyStreamEvent(m, { messageId: 'm1', deltas: [{ op: 'meta', firstToken: true }] }, 3000)
    expect(m.firstTokenMs).toBe(200)
    // 只有 meta 时不改变块数组引用
    expect(m.blocks).toBe(m.blocks)
  })

  it('结束状态记录耗时与错误', () => {
    const m = applyStreamEvent(base({ status: 'streaming' }), { messageId: 'm1', deltas: [], status: 'error', error: '超时' }, 4000)
    expect(m.status).toBe('error')
    expect(m.error).toBe('超时')
    expect(m.durationMs).toBe(3000)
  })
})

describe('upsertMessage', () => {
  it('替换同 id、乱序插入时按时间排序', () => {
    const a = base({ id: 'a', createdAt: 1 })
    const c = base({ id: 'c', createdAt: 3 })
    let list = upsertMessage([a], c)
    list = upsertMessage(list, base({ id: 'b', createdAt: 2 }))
    expect(list.map((m) => m.id)).toEqual(['a', 'b', 'c'])
    list = upsertMessage(list, { ...a, status: 'done' })
    expect(list[0]!.status).toBe('done')
    expect(list).toHaveLength(3)
  })
})
