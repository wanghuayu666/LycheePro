import { describe, expect, it } from 'vitest'
import type { LzMessage } from '@shared/types'
import { migrateEndedMessage, PENDING_ASSET_TIMEOUT_MS } from '../migrate'

const NOW = 10_000_000

function msg(p: Partial<LzMessage>): LzMessage {
  return { id: 'm', conversationId: 'c', role: 'assistant', status: 'done', blocks: [], createdAt: 0, updatedAt: NOW - 60_000, ...p }
}

describe('migrateEndedMessage 旧数据迁移', () => {
  it('已结束消息里仍运行中的工具块 → 未完成', () => {
    const m = msg({ blocks: [{ kind: 'tool', id: 't', name: '生成图片', status: 'running' }, { kind: 'tool', id: 'u', name: 'x', status: 'done' }] })
    expect(migrateEndedMessage(m, NOW)).toBe(true)
    expect(m.blocks[0]).toMatchObject({ status: 'incomplete', output: expect.stringContaining('未完成') })
    expect(m.blocks[1]).toMatchObject({ status: 'done' })
  })
  it('已停止的消息给出「已停止」原因；已有输出保留', () => {
    const m = msg({ status: 'stopped', blocks: [{ kind: 'tool', id: 't', name: 'a', status: 'running' }, { kind: 'tool', id: 'v', name: 'b', status: 'running', output: '部分结果' }] })
    migrateEndedMessage(m, NOW)
    expect(m.blocks[0]).toMatchObject({ status: 'incomplete', output: '未完成：回复已停止' })
    expect(m.blocks[1]).toMatchObject({ status: 'incomplete', output: '部分结果' })
  })
  it('旧数据里的 pending 工具状态也处理', () => {
    const m = msg({ status: 'error', blocks: [{ kind: 'tool', id: 't', name: 'a', status: 'pending' as never }] })
    expect(migrateEndedMessage(m, NOW)).toBe(true)
    expect(m.blocks[0]).toMatchObject({ status: 'incomplete' })
  })
  it('未结束的消息不动', () => {
    const m = msg({ status: 'streaming', blocks: [{ kind: 'tool', id: 't', name: 'a', status: 'running' }] })
    expect(migrateEndedMessage(m, NOW)).toBe(false)
    expect(m.blocks[0]).toMatchObject({ status: 'running' })
  })
  it('结束超过 10 分钟仍 pending 的图片 / 视频 / 图集 / 工具产物 / 附件 → 失败态（数据保留）', () => {
    const p = (url: string) => ({ url, mime: 'image/png', state: 'pending' as const })
    const m = msg({
      updatedAt: NOW - PENDING_ASSET_TIMEOUT_MS - 1,
      blocks: [
        { kind: 'image', id: 'i', asset: p('a') },
        { kind: 'gallery', id: 'g', images: [p('b'), { url: 'c', mime: 'image/png', state: 'ready' }] },
        { kind: 'video', id: 'v', asset: p('d') },
        { kind: 'tool', id: 't', name: 'x', status: 'done', assets: [p('e')] }
      ],
      attachments: [p('f')]
    })
    expect(migrateEndedMessage(m, NOW)).toBe(true)
    const b = m.blocks as Array<Record<string, any>>
    expect(b[0].asset).toEqual({ url: 'a', mime: 'image/png', state: 'error' })
    expect(b[1].images.map((x: { state: string }) => x.state)).toEqual(['error', 'ready'])
    expect(b[2].asset.state).toBe('error')
    expect(b[3].assets[0].state).toBe('error')
    expect(m.attachments![0].state).toBe('error')
  })
  it('刚结束不到 10 分钟的 pending 图片不动（可能还在下载）', () => {
    const m = msg({ updatedAt: NOW - 60_000, blocks: [{ kind: 'image', id: 'i', asset: { url: 'a', mime: 'image/png', state: 'pending' } }] })
    expect(migrateEndedMessage(m, NOW)).toBe(false)
    expect((m.blocks[0] as { asset: { state: string } }).asset.state).toBe('pending')
  })
})
