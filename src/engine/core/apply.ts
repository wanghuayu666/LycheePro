/**
 * 消息显示引擎 · 增量应用（纯函数，主进程 / 渲染进程 / 解析器 / 单测共用，唯一实现）。
 *
 * 增量：upsert 整块（同 id 覆盖，保留已下载好的资源）/ append 文本 / remove / meta。
 * append 的作用对象是节点的「主文本字段」（textKeyOf）；节点不存在时新建一个 markdown 节点。
 * 约定：applyDeltas 就地修改传入的数组（不修改任何节点对象，节点一律替换为新对象），
 * 需要不可变语义的调用方先 slice() 再传入。
 */
import type { EngineAsset, EngineDelta, EngineNode, WidgetNode } from './types'

export type TextKey = 'text' | 'code' | 'source' | 'output' | 'message'

/** 节点的主文本字段（append 写到这里）；没有文本字段返回 null */
export function textKeyOf(kind: EngineNode['kind']): TextKey | null {
  switch (kind) {
    case 'markdown':
    case 'thinking':
      return 'text'
    case 'code':
      return 'code'
    case 'artifact':
    case 'diagram':
      return 'source'
    case 'tool':
      return 'output'
    case 'error':
      return 'message'
    default:
      return null
  }
}

/** 给节点追加文本，返回新节点（没有文本字段时原样返回） */
export function appendText(node: EngineNode, text: string): EngineNode {
  const k = textKeyOf(node.kind)
  if (!k || !text) return node
  const rec = node as unknown as Record<string, unknown>
  return { ...node, [k]: String(rec[k] ?? '') + text } as EngineNode
}

/** 节点的单个资源（image / file / video / audio / 旧 screenshot） */
export function assetOf(b: EngineNode): EngineAsset | undefined {
  if (b.kind === 'image' || b.kind === 'file' || b.kind === 'video' || b.kind === 'audio' || b.kind === 'screenshot') return b.asset
  return undefined
}

/** 主进程写进 widget(app) 数据里的字段（页面不知道） */
export const APP_RESULT_KEYS = ['html', 'frameUrl', 'frameHeight', 'missing'] as const

export function mergeAppWidget(prev: WidgetNode, next: WidgetNode): WidgetNode {
  const pd = (prev.data && typeof prev.data === 'object' ? prev.data : {}) as Record<string, unknown>
  const nd = (next.data && typeof next.data === 'object' ? next.data : {}) as Record<string, unknown>
  const keep: Record<string, unknown> = {}
  for (const k of APP_RESULT_KEYS) if (pd[k] !== undefined && nd[k] === undefined) keep[k] = pd[k]
  if (!Object.keys(keep).length) return next
  const data = { ...nd, ...keep }
  if (!nd['title'] && typeof pd['title'] === 'string') data['title'] = pd['title']
  return { ...next, data, ...(data['html'] ? { partial: false } : {}) }
}

/** 新节点覆盖旧节点时，保留已下载好的资源与主进程补进来的组件文档（解码端不知道这些结果） */
export function mergeNode(prev: EngineNode | undefined, next: EngineNode): EngineNode {
  if (!prev) return next
  if (prev.kind === 'widget' && next.kind === 'widget') return prev.widget === 'app' && next.widget === 'app' ? mergeAppWidget(prev, next) : next
  const pa = assetOf(prev)
  const na = assetOf(next)
  if (pa && na && pa.state === 'ready' && na.state !== 'ready') {
    const same = !na.sourceId || !pa.sourceId || na.sourceId === pa.sourceId
    if (same) return { ...next, asset: { ...na, ...pa } } as EngineNode
  }
  if (prev.kind === 'gallery' && next.kind === 'gallery') {
    const images = next.images.map((im) => {
      const old = prev.images.find((p) => p.sourceId && p.sourceId === im.sourceId && p.state === 'ready')
      return old && im.state !== 'ready' ? { ...im, ...old } : im
    })
    return { ...next, images }
  }
  return next
}

export interface ApplyResult {
  blocks: EngineNode[]
  model?: string
  nativeUrl?: string
  /** 本次是否带来了可见内容（首字计时用） */
  content: boolean
  /** meta 增量里的首字标记 */
  firstToken?: boolean
}

function hasContent(b: EngineNode): boolean {
  switch (b.kind) {
    case 'markdown':
    case 'thinking':
      return !!b.text
    case 'code':
      return !!b.code
    case 'artifact':
      return !!b.source
    default:
      return true
  }
}

function readMeta(res: ApplyResult, d: Extract<EngineDelta, { op: 'meta' }>): void {
  if (d.model) res.model = d.model
  if (d.nativeUrl) res.nativeUrl = d.nativeUrl
  if (d.firstToken) res.firstToken = true
}

/** 应用一组增量（就地修改 blocks 数组，节点对象不变，替换为新对象） */
export function applyDeltas(blocks: EngineNode[], deltas: readonly EngineDelta[]): ApplyResult {
  const res: ApplyResult = { blocks, content: false }
  for (const d of deltas) {
    switch (d.op) {
      case 'upsert': {
        const i = blocks.findIndex((b) => b.id === d.block.id)
        if (i >= 0) blocks[i] = mergeNode(blocks[i], d.block)
        else blocks.push(d.block)
        if (hasContent(d.block)) res.content = true
        break
      }
      case 'append': {
        if (!d.text) break
        const i = blocks.findIndex((b) => b.id === d.id)
        if (i >= 0) blocks[i] = appendText(blocks[i]!, d.text)
        else blocks.push({ kind: 'markdown', id: d.id, text: d.text })
        res.content = true
        break
      }
      case 'remove': {
        const i = blocks.findIndex((b) => b.id === d.id)
        if (i >= 0) blocks.splice(i, 1)
        break
      }
      case 'meta':
        readMeta(res, d)
        break
    }
  }
  return res
}

/**
 * 定稿：解码端给出的「最终节点序列」（upsert 的顺序即最终顺序）。
 * 序列里的节点按序排列并保留已就绪资源；不在序列里、也没被 remove 的旧节点插到它原来前一个节点之后。
 */
export function applyFinal(blocks: EngineNode[], deltas: readonly EngineDelta[]): ApplyResult {
  const ups = deltas.filter((d): d is Extract<EngineDelta, { op: 'upsert' }> => d.op === 'upsert')
  const removed = new Set(deltas.filter((d) => d.op === 'remove').map((d) => (d as { id: string }).id))
  const res: ApplyResult = { blocks, content: false }
  for (const d of deltas) if (d.op === 'meta') readMeta(res, d)
  if (!ups.length) {
    const r = applyDeltas(blocks, deltas.filter((d) => d.op !== 'meta'))
    return { ...r, ...(res.model ? { model: res.model } : {}), ...(res.nativeUrl ? { nativeUrl: res.nativeUrl } : {}) }
  }
  const prevById = new Map(blocks.map((b) => [b.id, b]))
  const out: EngineNode[] = ups.map((u) => mergeNode(prevById.get(u.block.id), u.block))
  const inFinal = new Set(out.map((b) => b.id))
  let anchor: string | null = null
  for (const b of blocks) {
    if (inFinal.has(b.id)) {
      anchor = b.id
      continue
    }
    if (removed.has(b.id)) continue
    const at = anchor ? out.findIndex((x) => x.id === anchor) + 1 : 0
    out.splice(at, 0, b)
    anchor = b.id
    inFinal.add(b.id)
  }
  applyDeltas(out, deltas.filter((d) => d.op === 'append'))
  blocks.splice(0, blocks.length, ...out)
  res.content = out.some(hasContent)
  return res
}
