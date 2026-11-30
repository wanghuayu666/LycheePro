/**
 * 流式增量应用到渲染进程的消息（纯函数，便于单测）。
 * 块级增量的语义只有一份：消息显示引擎 engine/core/apply（与主进程共用）；这里只负责消息级字段（状态、首字、耗时）。
 */
import type { LzBlock, LzDelta, LzMessage, StreamEvent } from '@shared/types'
import { applyDeltas } from '../../../engine/core/apply'

/** 把一组增量应用到块数组上（不修改入参） */
export function applyBlockDeltas(blocks: readonly LzBlock[], deltas: readonly LzDelta[]): LzBlock[] {
  return applyDeltas(blocks.slice(), deltas).blocks
}

/** 把一个 StreamEvent 应用到消息上，返回新消息 */
export function applyStreamEvent(msg: LzMessage, ev: StreamEvent, now: number = Date.now()): LzMessage {
  const next: LzMessage = { ...msg }
  const hasBlockOps = ev.deltas.some((d) => d.op !== 'meta')
  if (hasBlockOps) next.blocks = applyBlockDeltas(msg.blocks, ev.deltas)
  for (const d of ev.deltas) {
    if (d.op !== 'meta') continue
    if (d.model !== undefined) next.model = d.model
    if (d.nativeUrl !== undefined) next.nativeUrl = d.nativeUrl
    if (d.firstToken && next.firstTokenMs == null) next.firstTokenMs = Math.max(0, now - msg.createdAt)
  }
  // 首个正文增量也视为首字到达
  if (next.firstTokenMs == null && ev.deltas.some((d) => d.op === 'append' || d.op === 'upsert')) {
    next.firstTokenMs = Math.max(0, now - msg.createdAt)
  }
  if (ev.status) {
    next.status = ev.status
    if (ev.status === 'done' || ev.status === 'error' || ev.status === 'stopped') {
      if (next.durationMs == null) next.durationMs = Math.max(0, now - msg.createdAt)
    }
  } else if (hasBlockOps && (msg.status === 'pending' || msg.status === 'streaming')) {
    next.status = 'streaming'
  }
  if (ev.error !== undefined) next.error = ev.error
  next.updatedAt = now
  return next
}

/** 在按时间排序的消息列表里插入 / 替换一条消息 */
export function upsertMessage(list: readonly LzMessage[], msg: LzMessage): LzMessage[] {
  const i = list.findIndex((m) => m.id === msg.id)
  if (i >= 0) {
    const out = list.slice()
    out[i] = msg
    return out
  }
  const out = list.concat(msg)
  // 大多数情况下新消息在末尾；只有乱序时才排序
  if (out.length > 1 && out[out.length - 2]!.createdAt > msg.createdAt) out.sort((a, b) => a.createdAt - b.createdAt)
  return out
}
