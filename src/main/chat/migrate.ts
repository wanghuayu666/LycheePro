/**
 * 旧数据迁移（只在内存生效，随下次保存写回）：
 *  - 消息已结束（done / error / stopped）但工具块仍「运行中」→ 未完成（修复前存下的数据，会让对话框常驻转圈 / 流光动画）
 *  - 消息已结束超过 10 分钟仍「生成中」的图片 / 视频 / 文件占位 → 失败态（可点重试，不删数据）
 */
import type { LzAsset, LzBlock, LzMessage } from '@shared/types'
import { settleRunningTools } from '../capture/hub'

export const PENDING_ASSET_TIMEOUT_MS = 10 * 60_000

const ENDED = new Set<LzMessage['status']>(['done', 'error', 'stopped'])

export function isEnded(m: Pick<LzMessage, 'status'>): boolean {
  return ENDED.has(m.status)
}

/** 资源占位超时 → error；返回是否改动 */
function failAsset(a: LzAsset | undefined): boolean {
  if (!a || a.state !== 'pending') return false
  a.state = 'error'
  return true
}

function failBlockAssets(b: LzBlock): boolean {
  let n = 0
  switch (b.kind) {
    case 'image':
    case 'file':
    case 'audio':
    case 'screenshot':
      n += Number(failAsset(b.asset))
      break
    case 'video':
      n += Number(failAsset(b.asset)) + Number(failAsset(b.poster))
      break
    case 'gallery':
      for (const a of b.images) n += Number(failAsset(a))
      break
    case 'tool':
      for (const a of b.assets ?? []) n += Number(failAsset(a))
      break
    default:
      break
  }
  return n > 0
}

/**
 * 迁移一条消息（就地修改）；返回是否改动。未结束的消息不动。
 * now - updatedAt 超过 10 分钟才处理图片占位（刚结束的消息可能还在下载资源）。
 */
export function migrateEndedMessage(m: LzMessage, now = Date.now()): boolean {
  if (!isEnded(m) || !Array.isArray(m.blocks)) return false
  let changed = false
  // 兼容旧数据里非标准的 'pending' 工具状态
  m.blocks.forEach((b, i) => {
    if (b.kind === 'tool' && (b.status as string | undefined) === 'pending') {
      m.blocks[i] = { ...b, status: 'running' }
    }
  })
  const reason = m.status === 'stopped' ? '未完成：回复已停止' : undefined
  if (settleRunningTools(m.blocks, reason).length) changed = true
  const age = now - (m.updatedAt ?? m.createdAt ?? 0)
  if (age > PENDING_ASSET_TIMEOUT_MS) {
    for (const b of m.blocks) if (failBlockAssets(b)) changed = true
    for (const a of m.attachments ?? []) if (failAsset(a)) changed = true
  }
  return changed
}
