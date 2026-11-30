/**
 * CaptureHub：接收各账号页面的 CapUp，把「当前回合」映射到 assistant 消息并应用增量；
 * 处理资源下载（带账号 session）、沙盒组件文档、可信输入、页面请求/应答。增量应用统一走消息显示引擎（engine/core/apply）。
 *
 * 消息本身由 ChatService 持有：hub 通过 CaptureListener 取消息对象、就地修改 blocks，再回调通知。
 */
import type { CapDown, CapUp } from '@shared/capture'
import type { LzBlock, LzDelta, LzMessage } from '@shared/types'
import { applyDeltas, applyFinal, assetOf } from '../../engine/core/apply'
import type { IAccountHost, IAssetStore } from '../contracts'
import { AppFrameAssembler, type AppFrameDoc, findAppWidget, isAppWidget, appData, withAppFrame, withAppMiss } from './appFrames'

export interface CaptureListener {
  getMessage(id: string): LzMessage | undefined
  /** 消息块已更新；deltas 为应转发给渲染进程的增量（已规整为渲染进程可直接应用的形式） */
  onDeltas(messageId: string, deltas: LzDelta[], info: { model?: string; nativeUrl?: string; content: boolean; final?: boolean }): void
  onTurnStart(accountId: string, messageId: string, turnId: string): void
  onTurnEnd(accountId: string, messageId: string, status: number, nativeUrl?: string): void
  onTurnFinal(accountId: string, messageId: string): void
  /** 页面状态：hello / quota / needs_login / captcha / identity */
  onSignal(accountId: string, msg: Extract<CapUp, { type: 'hello' | 'quota' | 'needs_login' | 'captcha' | 'identity' }>): void
}

interface TurnBind {
  accountId: string
  messageId: string
  ended: boolean
  final: boolean
  at: number
}

type Reply = { ok: boolean; result?: unknown; error?: string }
/** 带 reqId 的下行消息（去掉 reqId，由 hub 生成） */
export type DownRequest = CapDown extends infer T ? (T extends { reqId: string } ? Omit<T, 'reqId'> : never) : never

/** 渲染进程只认 markdown/thinking/code 的 append；其余块的 append 折算成整块 upsert（节流） */
const RENDERER_APPEND_KINDS = new Set<LzBlock['kind']>(['markdown', 'thinking', 'code'])
const HEAVY_THROTTLE_MS = 150

/** 消息已结束仍在「运行中」的工具块 → 未完成（附原因）；返回被改动的块（就地修改 blocks） */
export function settleRunningTools(blocks: LzBlock[], reason = '未完成：回复已结束，工具没有返回结果'): LzBlock[] {
  const changed: LzBlock[] = []
  blocks.forEach((b, i) => {
    if (b.kind !== 'tool' || (b.status ?? 'done') !== 'running') return
    const next: LzBlock = { ...b, status: 'incomplete', output: b.output?.trim() ? b.output : reason }
    blocks[i] = next
    changed.push(next)
  })
  return changed
}

export class CaptureHub {
  private expects = new Map<string, { messageId: string; at: number }>()
  private turns = new Map<string, TurnBind>()
  private activeTurn = new Map<string, string>()
  private pending = new Map<string, { resolve: (r: Reply) => void; timer: ReturnType<typeof setTimeout> }>()
  private heavyAt = new Map<string, number>()
  private heavyTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private assetQueue: (() => Promise<void>)[] = []
  private assetRunning = 0
  private unsub: (() => void) | null = null
  private seq = 0
  /** 沙盒组件文档：分片重组 + 对不上时暂存 */
  private frames = new AppFrameAssembler()

  constructor(
    private deps: { accounts: IAccountHost; assets: IAssetStore },
    private listener: CaptureListener
  ) {}

  start(): void {
    if (this.unsub) return
    this.unsub = this.deps.accounts.onUp((id, msg) => {
      try {
        this.onUp(id, msg)
      } catch (e) {
        console.error('[capture] onUp 处理失败', (e as Error)?.message)
      }
    })
  }

  dispose(): void {
    this.unsub?.()
    this.unsub = null
    for (const p of this.pending.values()) clearTimeout(p.timer)
    this.pending.clear()
  }

  /** ChatService 发送前声明：该账号下一个回合属于这条 assistant 消息 */
  expect(accountId: string, messageId: string): void {
    this.expects.set(accountId, { messageId, at: Date.now() })
  }

  cancelExpect(accountId: string, messageId?: string): void {
    const e = this.expects.get(accountId)
    if (e && (!messageId || e.messageId === messageId)) this.expects.delete(accountId)
  }

  /** 账号当前绑定的回合 */
  turnOf(accountId: string): { turnId: string; messageId: string } | null {
    const t = this.activeTurn.get(accountId)
    const b = t ? this.turns.get(t) : undefined
    return t && b ? { turnId: t, messageId: b.messageId } : null
  }

  turnForMessage(messageId: string): string | null {
    for (const [tid, b] of this.turns) if (b.messageId === messageId && !b.final) return tid
    return null
  }

  /** 主进程 → 页面请求（带 reqId），等待 reply */
  request(accountId: string, msg: DownRequest, timeoutMs = 15000): Promise<Reply> {
    const reqId = `rq-${Date.now().toString(36)}-${++this.seq}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId)
        resolve({ ok: false, error: '页面无响应（超时）' })
      }, timeoutMs)
      this.pending.set(reqId, { resolve, timer })
      this.deps.accounts.sendDown(accountId, { ...msg, reqId } as CapDown)
    })
  }

  /* ---------------------------------------------------------------- 分发 */

  private onUp(accountId: string, msg: CapUp): void {
    switch (msg.type) {
      case 'hello':
      case 'quota':
      case 'needs_login':
      case 'captcha':
      case 'identity':
        this.listener.onSignal(accountId, msg)
        return
      case 'reply': {
        const p = this.pending.get(msg.reqId)
        if (p) {
          clearTimeout(p.timer)
          this.pending.delete(msg.reqId)
          p.resolve({ ok: msg.ok, ...(msg.result !== undefined ? { result: msg.result } : {}), ...(msg.error ? { error: msg.error } : {}) })
        }
        return
      }
      case 'log':
        // info 级只打印地址日志（open_thread 前后、回合中地址变化），便于定位 Gemini 每轮新开对话
        if (msg.level !== 'info' || msg.text.includes('[地址]')) console.log(`[page:${accountId.slice(0, 6)}] ${msg.text}`)
        return
      case 'input_request':
        void this.trustedInput(accountId, msg)
        return
      case 'turn_start': {
        const e = this.expects.get(accountId)
        if (!e || Date.now() - e.at > 10 * 60_000) return // 不是荔枝发起的回合（用户在原网页手动操作）
        this.expects.delete(accountId)
        this.turns.set(msg.turnId, { accountId, messageId: e.messageId, ended: false, final: false, at: Date.now() })
        this.activeTurn.set(accountId, msg.turnId)
        this.gc()
        this.listener.onTurnStart(accountId, e.messageId, msg.turnId)
        return
      }
      case 'turn_delta': {
        const b = this.turns.get(msg.turnId)
        if (!b || b.final) return
        const m = this.listener.getMessage(b.messageId)
        if (!m) return
        const res = applyDeltas(m.blocks, msg.deltas)
        this.forward(m, msg.deltas, { ...(res.model ? { model: res.model } : {}), ...(res.nativeUrl ? { nativeUrl: res.nativeUrl } : {}), content: res.content })
        if (this.frames.hasPending(accountId) && m.blocks.some(isAppWidget)) this.retryFrames(accountId)
        return
      }
      case 'turn_end': {
        const b = this.turns.get(msg.turnId)
        if (!b) return
        b.ended = true
        this.listener.onTurnEnd(accountId, b.messageId, msg.status, msg.nativeUrl)
        return
      }
      case 'turn_final': {
        const b = this.turns.get(msg.turnId)
        if (!b || b.final) return
        b.final = true
        b.ended = true
        if (this.activeTurn.get(accountId) === msg.turnId) this.activeTurn.delete(accountId)
        const m = this.listener.getMessage(b.messageId)
        if (m && msg.raw) m.rawText = msg.raw
        if (m && msg.deltas.length) {
          const res = applyFinal(m.blocks, msg.deltas)
          // 最终序列：整体替换（渲染进程按 upsert 顺序重排）
          this.flushHeavy(m.id)
          const out: LzDelta[] = [...m.blocks.map((blk): LzDelta => ({ op: 'upsert', block: blk }))]
          for (const d of msg.deltas) if (d.op === 'remove' && !m.blocks.some((x) => x.id === d.id)) out.push(d)
          this.listener.onDeltas(m.id, out, { ...(res.model ? { model: res.model } : {}), ...(res.nativeUrl ? { nativeUrl: res.nativeUrl } : {}), content: res.content, final: true })
        }
        this.listener.onTurnFinal(accountId, b.messageId)
        if (this.frames.hasPending(accountId)) this.retryFrames(accountId)
        return
      }
      case 'app_frame': {
        const doc = this.frames.push(msg)
        if (doc) this.enqueueAsset(() => this.handleAppFrame(accountId, doc))
        return
      }
      case 'app_frame_miss':
        this.enqueueAsset(() => this.handleAppMiss(accountId, msg))
        return
      case 'asset_request':
        this.enqueueAsset(() => this.handleAsset(accountId, msg))
        return
    }
  }

  /** 把页面增量转成渲染进程增量：artifact / tool 等的 append 折算为节流的 upsert */
  private forward(m: LzMessage, deltas: LzDelta[], info: { model?: string; nativeUrl?: string; content: boolean }): void {
    const out: LzDelta[] = []
    const heavy = new Set<string>()
    for (const d of deltas) {
      if (d.op === 'append') {
        const blk = m.blocks.find((x) => x.id === d.id)
        if (!blk) continue
        if (RENDERER_APPEND_KINDS.has(blk.kind)) out.push(d)
        else heavy.add(blk.id)
        continue
      }
      if (d.op === 'upsert') {
        heavy.delete(d.block.id)
        const cur = m.blocks.find((x) => x.id === d.block.id)
        out.push({ op: 'upsert', block: cur ?? d.block })
        this.heavyAt.set(d.block.id, Date.now())
        continue
      }
      out.push(d)
    }
    const now = Date.now()
    for (const id of heavy) {
      const last = this.heavyAt.get(id) ?? 0
      if (now - last >= HEAVY_THROTTLE_MS) {
        const blk = m.blocks.find((x) => x.id === id)
        if (blk) out.push({ op: 'upsert', block: blk })
        this.heavyAt.set(id, now)
      } else if (!this.heavyTimers.has(id)) {
        this.heavyTimers.set(
          id,
          setTimeout(() => {
            this.heavyTimers.delete(id)
            const mm = this.listener.getMessage(m.id)
            const blk = mm?.blocks.find((x) => x.id === id)
            if (!mm || !blk) return
            this.heavyAt.set(id, Date.now())
            this.listener.onDeltas(mm.id, [{ op: 'upsert', block: blk }], { content: false })
          }, HEAVY_THROTTLE_MS - (now - last))
        )
      }
    }
    if (out.length || info.model || info.nativeUrl) this.listener.onDeltas(m.id, out, info)
  }

  private flushHeavy(messageId: string): void {
    const m = this.listener.getMessage(messageId)
    for (const [id, t] of this.heavyTimers) {
      if (m?.blocks.some((b) => b.id === id)) {
        clearTimeout(t)
        this.heavyTimers.delete(id)
      }
    }
  }

  /* ---------------------------------------------------------------- 资源 */

  private enqueueAsset(job: () => Promise<void>): void {
    this.assetQueue.push(job)
    this.pumpAssets()
  }

  private pumpAssets(): void {
    while (this.assetRunning < 4 && this.assetQueue.length) {
      const job = this.assetQueue.shift()!
      this.assetRunning++
      void job()
        .catch((e) => console.error('[capture] 资源任务失败', (e as Error)?.message))
        .finally(() => {
          this.assetRunning--
          this.pumpAssets()
        })
    }
  }

  private async handleAsset(accountId: string, req: Extract<CapUp, { type: 'asset_request' }>): Promise<void> {
    const b = this.turns.get(req.turnId)
    if (!b) return
    let stored: { url: string; mime: string; bytes: number; name?: string } | null = null
    let error = ''
    try {
      if (req.dataUrl) stored = await this.deps.assets.putDataUrl(req.dataUrl, req.name)
      else if (req.url) {
        try {
          stored = await this.deps.assets.fetch(req.url, { session: this.deps.accounts.session(accountId), ...(req.mime ? { mime: req.mime } : {}), ...(req.name ? { name: req.name } : {}) })
        } catch (e) {
          error = String((e as Error)?.message || e)
          // 退回页面内获取（同源鉴权 / 已渲染的图片）
          const r = await this.request(accountId, { type: 'fetch_asset', url: req.url }, 60_000)
          const dataUrl = (r.result as { dataUrl?: string } | undefined)?.dataUrl
          if (r.ok && dataUrl) stored = await this.deps.assets.putDataUrl(dataUrl, req.name)
        }
      } else error = '页面没有给出资源地址'
    } catch (e) {
      error = String((e as Error)?.message || e)
    }
    const m = this.listener.getMessage(b.messageId)
    if (!m) return
    const blk = m.blocks.find((x) => x.id === req.blockId)
    if (!blk) return
    const a = assetOf(blk)
    if (!a) return
    const next = {
      ...blk,
      asset: stored
        ? { ...a, url: stored.url, mime: stored.mime || a.mime, bytes: stored.bytes, ...(stored.name || a.name ? { name: stored.name || a.name } : {}), ...(req.sourceId || a.sourceId ? { sourceId: req.sourceId || a.sourceId } : {}), state: 'ready' }
        : { ...a, state: 'error' }
    } as LzBlock
    if (!stored) console.warn(`[capture] 资源下载失败：${error}`)
    const i = m.blocks.findIndex((x) => x.id === blk.id)
    m.blocks[i] = next
    this.listener.onDeltas(m.id, [{ op: 'upsert', block: next }], { content: true, final: b.final })
  }

  /* ---------------------------------------------------------------- 沙盒组件文档 */

  private async handleAppFrame(accountId: string, doc: AppFrameDoc): Promise<void> {
    if (!doc.htmlUrl) {
      try {
        const s = await this.deps.assets.putBuffer(Buffer.from(doc.html, 'utf8'), 'text/html', 'app.html')
        doc.htmlUrl = s.url
      } catch (e) {
        console.warn('[capture] 组件文档保存失败', (e as Error)?.message)
        return
      }
    }
    if (!this.attachFrame(accountId, doc)) this.frames.hold(accountId, doc)
  }

  /** 把文档写进对应的 widget(app) 块；找不到返回 false */
  private attachFrame(accountId: string, doc: AppFrameDoc): boolean {
    const url = doc.htmlUrl
    if (!url) return false
    const cands = [...this.turns.entries()].filter(([, b]) => b.accountId === accountId).sort((a, b) => b[1].at - a[1].at)
    const hinted = doc.turnId ? cands.findIndex(([tid]) => tid === doc.turnId) : -1
    if (hinted > 0) cands.unshift(...cands.splice(hinted, 1))
    for (let k = 0; k < cands.length; k++) {
      const [, bind] = cands[k]!
      const m = this.listener.getMessage(bind.messageId)
      if (!m) continue
      // 只在提示的回合（没有提示时为最近的回合）里按顺序对；其余回合只认占位 id
      const byOrder = k === 0 && (hinted >= 0 || !doc.turnId)
      const i = findAppWidget(m.blocks, doc, byOrder)
      if (i < 0) continue
      const blk = m.blocks[i]!
      if (!isAppWidget(blk)) continue
      if (appData(blk).html === url) return true
      const next = withAppFrame(blk, doc, url)
      m.blocks[i] = next
      this.listener.onDeltas(m.id, [{ op: 'upsert', block: next }], { content: false, final: bind.final })
      return true
    }
    return false
  }

  private retryFrames(accountId: string): void {
    for (const doc of this.frames.take(accountId)) if (!this.attachFrame(accountId, doc)) this.frames.hold(accountId, doc)
  }

  private async handleAppMiss(accountId: string, req: Extract<CapUp, { type: 'app_frame_miss' }>): Promise<void> {
    const b = this.turns.get(req.turnId)
    if (!b || b.accountId !== accountId) return
    const find = (): number => {
      const m = this.listener.getMessage(b.messageId)
      if (!m) return -1
      const i = m.blocks.findIndex((x) => x.id === req.blockId)
      return i >= 0 ? i : req.placeholderId ? findAppWidget(m.blocks, { placeholderId: req.placeholderId }, false) : -1
    }
    // 暂存里也许有这份文档（块当时还没出现）：先再对一次
    if (this.frames.hasPending(accountId)) this.retryFrames(accountId)
    const i0 = find()
    const m0 = this.listener.getMessage(b.messageId)
    const blk0 = i0 >= 0 ? m0?.blocks[i0] : undefined
    if (!blk0 || !isAppWidget(blk0) || appData(blk0).html) return
    const m = this.listener.getMessage(b.messageId)
    const i = find()
    const blk = i >= 0 ? m?.blocks[i] : undefined
    if (!m || !blk || !isAppWidget(blk) || appData(blk).html) return
    const next = withAppMiss(blk)
    m.blocks[i] = next
    this.listener.onDeltas(m.id, [{ op: 'upsert', block: next }], { content: false, final: b.final })
  }

  /* ---------------------------------------------------------------- 可信输入 */

  private async trustedInput(accountId: string, req: Extract<CapUp, { type: 'input_request' }>): Promise<void> {
    const wc = this.deps.accounts.webContents(accountId)
    let ok = false
    let error: string | undefined
    try {
      if (!wc || wc.isDestroyed()) throw new Error('页面不存在')
      if (req.action === 'insert_text' && typeof req.text === 'string') {
        wc.focus()
        await wc.insertText(req.text)
        ok = true
      } else if (req.action === 'key' && req.key) {
        wc.focus()
        const keyCode = req.key === 'Enter' ? 'Return' : req.key
        wc.sendInputEvent({ type: 'keyDown', keyCode })
        if (req.key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' })
        wc.sendInputEvent({ type: 'keyUp', keyCode })
        ok = true
      } else if (req.action === 'click' && typeof req.x === 'number' && typeof req.y === 'number') {
        const p = { x: Math.round(req.x), y: Math.round(req.y) }
        wc.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 })
        ok = true
      } else error = '参数不完整'
    } catch (e) {
      error = String((e as Error)?.message || e)
    }
    this.deps.accounts.sendDown(accountId, { type: 'host_reply', reqId: req.reqId, ok, ...(error ? { error } : {}) })
  }

  /** 回合映射只保留 30 分钟（资源请求可能晚到） */
  private gc(): void {
    const cutoff = Date.now() - 30 * 60_000
    for (const [k, v] of this.turns) if (v.at < cutoff && v.final) this.turns.delete(k)
  }
}
