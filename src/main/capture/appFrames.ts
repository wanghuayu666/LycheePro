/**
 * 沙盒组件文档（CapUp.app_frame）的分片重组与关联（纯逻辑，CaptureHub 与单测共用）。
 *
 * 关联规则：先按平台组件占位 id（data.placeholderId）找 widget(app) 块；页面没给 id 时，
 * 在提示的回合（或该账号最近的回合）里按组件序号对上，再不行取第一个还没有文档的组件块。
 * 对不上的文档暂存（组件块可能还没解析出来），之后回合有新增量时再试。
 */
import type { CapUp } from '@shared/capture'
import type { AppWidgetData, LzBlock } from '@shared/types'

export type AppFrameMsg = Extract<CapUp, { type: 'app_frame' }>
type WidgetB = Extract<LzBlock, { kind: 'widget' }>

/** 重组完成的一份组件文档 */
export interface AppFrameDoc {
  key: string
  html: string
  turnId?: string
  placeholderId?: string
  templateName?: string
  title?: string
  height?: number
  url?: string
  index?: number
  at: number
  /** 已存好的文档地址（lizhi-asset://…html），暂存后重试时不再重复写盘 */
  htmlUrl?: string
}

export function isAppWidget(b: LzBlock): b is WidgetB {
  return b.kind === 'widget' && b.widget === 'app'
}

export function appData(b: WidgetB): AppWidgetData {
  return (b.data && typeof b.data === 'object' ? b.data : {}) as AppWidgetData
}

/**
 * 在一条消息的块里找文档对应的 widget(app) 块下标（找不到 -1）。
 * byOrder=false 时只按占位 id 找（跨回合搜索时用，避免把别的回合的文档按顺序硬塞进来）。
 */
export function findAppWidget(blocks: LzBlock[], doc: { placeholderId?: string; index?: number }, byOrder = true): number {
  if (doc.placeholderId) {
    const i = blocks.findIndex((b) => isAppWidget(b) && appData(b).placeholderId === doc.placeholderId)
    if (i >= 0) return i
    // 页面给了 id、块里也有 id 但对不上：不是这条消息的组件
    if (blocks.some((b) => isAppWidget(b) && appData(b).placeholderId)) return -1
  }
  if (!byOrder) return -1
  const apps = blocks.map((b, i) => [b, i] as const).filter(([b]) => isAppWidget(b))
  if (!apps.length) return -1
  if (doc.index !== undefined) {
    const hit = apps[doc.index]
    if (hit && !appData(hit[0] as WidgetB).html) return hit[1]
  }
  const free = apps.find(([b]) => !appData(b as WidgetB).html)
  return free ? free[1] : -1
}

/** 把文档写进组件块（html 为已存好的 lizhi-asset:// 地址） */
export function withAppFrame(b: WidgetB, doc: AppFrameDoc, htmlUrl: string): WidgetB {
  const d = appData(b)
  const data: AppWidgetData = { ...d, html: htmlUrl }
  if (doc.url) data.frameUrl = doc.url
  if (doc.height) data.frameHeight = doc.height
  if (!data.title && doc.title) data.title = doc.title
  if (!data.templateName && doc.templateName) data.templateName = doc.templateName
  if (!data.placeholderId && doc.placeholderId) data.placeholderId = doc.placeholderId
  delete data.missing
  return { ...b, data, partial: false }
}

/** 定稿后等待超时：标记未能载入（不截图） */
export function withAppMiss(b: WidgetB): WidgetB {
  const d = appData(b)
  if (d.html) return b
  return { ...b, data: { ...d, missing: true } }
}

/** 分片重组 + 暂存 */
export class AppFrameAssembler {
  private parts = new Map<string, { meta: AppFrameMsg; chunks: string[]; got: number; at: number }>()
  private pending = new Map<string, AppFrameDoc[]>()

  constructor(
    private readonly pendingMs = 3 * 60_000,
    private readonly maxPending = 20
  ) {}

  /** 收一片；整份到齐时返回文档 */
  push(msg: AppFrameMsg, now = Date.now()): AppFrameDoc | null {
    this.gc(now)
    const parts = Math.max(1, msg.parts | 0)
    if (parts === 1) return this.doc(msg, msg.html, now)
    let e = this.parts.get(msg.key)
    if (!e) {
      e = { meta: msg, chunks: new Array<string>(parts).fill(''), got: 0, at: now }
      this.parts.set(msg.key, e)
    }
    if (msg.part === 0) e.meta = msg
    if (msg.part >= 0 && msg.part < parts && !e.chunks[msg.part]) {
      e.chunks[msg.part] = msg.html
      e.got++
    }
    if (e.got < parts) return null
    this.parts.delete(msg.key)
    return this.doc(e.meta, e.chunks.join(''), now)
  }

  private doc(m: AppFrameMsg, html: string, now: number): AppFrameDoc {
    return {
      key: m.key,
      html,
      at: now,
      ...(m.turnId ? { turnId: m.turnId } : {}),
      ...(m.placeholderId ? { placeholderId: m.placeholderId } : {}),
      ...(m.templateName ? { templateName: m.templateName } : {}),
      ...(m.title ? { title: m.title } : {}),
      ...(m.height ? { height: m.height } : {}),
      ...(m.url ? { url: m.url } : {}),
      ...(m.index !== undefined ? { index: m.index } : {})
    }
  }

  /** 对不上的文档先暂存 */
  hold(accountId: string, doc: AppFrameDoc): void {
    const list = (this.pending.get(accountId) ?? []).filter((d) => d.key !== doc.key)
    list.push(doc)
    while (list.length > this.maxPending) list.shift()
    this.pending.set(accountId, list)
  }

  /** 取出该账号暂存的文档（调用方重新关联，对不上的再 hold 回来） */
  take(accountId: string, now = Date.now()): AppFrameDoc[] {
    this.gc(now)
    const list = this.pending.get(accountId) ?? []
    this.pending.delete(accountId)
    return list
  }

  hasPending(accountId: string): boolean {
    return (this.pending.get(accountId)?.length ?? 0) > 0
  }

  private gc(now: number): void {
    for (const [k, e] of this.parts) if (now - e.at > this.pendingMs) this.parts.delete(k)
    for (const [k, list] of this.pending) {
      const keep = list.filter((d) => now - d.at <= this.pendingMs)
      if (keep.length) this.pending.set(k, keep)
      else this.pending.delete(k)
    }
  }
}
