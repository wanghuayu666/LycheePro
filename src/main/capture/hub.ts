/**
 * CaptureHub：接收各账号页面的 CapUp，把「当前回合」映射到 assistant 消息并应用增量；
 * 处理资源下载（带账号 session）、沙盒组件文档、可信输入、页面请求/应答。增量应用统一走消息显示引擎（engine/core/apply）。
 *
 * 消息本身由 ChatService 持有：hub 通过 CaptureListener 取消息对象、就地修改 blocks，再回调通知。
 */
import type { WebContents } from 'electron'
import type { CapDown, CapUp } from '@shared/capture'
import type { LzBlock, LzDelta, LzMessage } from '@shared/types'
import { applyDeltas, applyFinal, assetOf } from '../../engine/core/apply'
import type { IAccountHost, IAssetStore } from '../contracts'
import { AppFrameAssembler, type AppFrameDoc, findAppWidget, isAppWidget, appData, withAppFrame, withAppMiss } from './appFrames'
import { BROWSER_ENV } from '../../shared/riskProfile'
import { humanClick, humanType, humanWheel, pressKey, type InputDriver } from './humanInput'

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 焦点仿真在最后一次输入后保留的时间（FIXPLAN #37 P1-9；原为 3 秒） */
const FOCUS_RELEASE_MS = 300

export interface CaptureListener {
  getMessage(id: string): LzMessage | undefined
  /** 消息块已更新；deltas 为应转发给渲染进程的增量（已规整为渲染进程可直接应用的形式） */
  onDeltas(messageId: string, deltas: LzDelta[], info: { model?: string; nativeUrl?: string; content: boolean; final?: boolean }): void
  onTurnStart(accountId: string, messageId: string, turnId: string): void
  onTurnEnd(accountId: string, messageId: string, status: number, nativeUrl?: string): void
  onTurnFinal(accountId: string, messageId: string): void
  /** 页面状态：hello / quota / needs_login / captcha / risk / identity */
  onSignal(accountId: string, msg: Extract<CapUp, { type: 'hello' | 'quota' | 'needs_login' | 'captcha' | 'risk' | 'identity' }>): void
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
      case 'risk':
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
        // info 级另外打印 [输入]（发送走的是可信输入还是兜底）
        if (msg.level !== 'info' || msg.text.includes('[地址]') || msg.text.includes('[输入]')) console.log(`[page:${accountId.slice(0, 6)}] ${msg.text}`)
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

  /** 同一账号的可信输入串行执行（分段打字不与点击交错） */
  private inputChains = new Map<string, Promise<void>>()

  private trustedInput(accountId: string, req: Extract<CapUp, { type: 'input_request' }>): Promise<void> {
    const prev = this.inputChains.get(accountId) ?? Promise.resolve()
    const next = prev.then(() => this.trustedInputNow(accountId, req)).catch(() => undefined)
    this.inputChains.set(accountId, next)
    void next.finally(() => {
      if (this.inputChains.get(accountId) === next) this.inputChains.delete(accountId)
    })
    return next
  }

  /** 页面焦点模拟的关闭计时（输入结束后撤掉，后台页不长期「假装有焦点」） */
  private focusTimers = new Map<string, ReturnType<typeof setTimeout>>()

  /** 每个账号页面里鼠标最后的位置（视口坐标），下一次移动从这里出发 */
  private mouseAt = new Map<string, { x: number; y: number }>()
  /** 系统剪贴板（真人粘贴用，首次用到时加载） */
  private clip: InputDriver['clipboard'] | null = null

  /**
   * 让页面在不抢窗口焦点的前提下接收可信输入。
   * 不调用 webContents.focus()：macOS 上它会先聚焦所在窗口（停车窗口会被显示并抢走前台，主窗口里则抢走输入框焦点）。
   * 改用 DevTools 协议 Emulation.setFocusEmulationEnabled（只作用于该页面，页面认为自己有焦点）。
   * FIXPLAN #37 P1-9：只在输入那一瞬间、且视图实际挂在窗口上（显示中或停车窗口里，非摘下的空闲视图）时开启，
   * 最后一次输入后 300ms 撤掉；视图没挂上时不伪造焦点（按键仍走 CDP，页面看到的是无焦点状态，与真实后台标签一致）。
   * FIXPLAN #38：页面报告自己是 hidden 时同样不开（真实浏览器里隐藏的标签不可能有焦点，不制造「hidden + 有焦点」的矛盾组合）。
   * 返回调试协议是否可用（可用时按键也走 CDP）。
   */
  private async quietFocus(accountId: string, wc: WebContents, hidden = false): Promise<boolean> {
    const dbg = wc.debugger
    if (!dbg?.isAttached?.()) return false
    const attached = this.deps.accounts.isAttached ? this.deps.accounts.isAttached(accountId) : true
    if (!attached || hidden) {
      console.info(`[input:${accountId.slice(0, 6)}] ${hidden ? '页面处于隐藏状态' : '视图未挂到窗口'}，不模拟焦点`)
      return true
    }
    const t = this.focusTimers.get(accountId)
    if (t) clearTimeout(t)
    else {
      try {
        await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      } catch {
        return false
      }
    }
    this.focusTimers.set(
      accountId,
      setTimeout(() => {
        this.focusTimers.delete(accountId)
        if (!wc.isDestroyed() && dbg.isAttached()) void dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => undefined)
      }, FOCUS_RELEASE_MS)
    )
    return true
  }

  /** 把 webContents 包成拟人输入驱动（cdp=false 时不走调试协议） */
  private driver(wc: WebContents, cdp: boolean): InputDriver {
    const d: InputDriver = {
      insertText: (t) => wc.insertText(t),
      sendInput: (ev) => wc.sendInputEvent(ev as unknown as Parameters<WebContents['sendInputEvent']>[0]),
      isDestroyed: () => wc.isDestroyed(),
      sleep: pause
    }
    if (cdp && wc.debugger?.isAttached?.()) d.cdp = (method, params) => wc.debugger.sendCommand(method, params)
    if (this.clip) d.clipboard = this.clip
    return d
  }

  private async loadClipboard(): Promise<void> {
    if (this.clip || BROWSER_ENV.pasteVia !== 'clipboard') return
    try {
      this.clip = (await import('./systemClipboard')).systemClipboard
    } catch (e) {
      console.warn(`[input] 剪贴板模块加载失败：${String((e as Error)?.message || e)}`)
      this.clip = null
    }
  }

  private async trustedInputNow(accountId: string, req: Extract<CapUp, { type: 'input_request' }>): Promise<void> {
    const wc = this.deps.accounts.webContents(accountId)
    const tag = `[input:${accountId.slice(0, 6)}]`
    let ok = false
    let error: string | undefined
    try {
      if (!wc || wc.isDestroyed()) throw new Error('页面不存在')
      if ((req.action === 'insert_text' || req.action === 'type_text') && typeof req.text === 'string') {
        const cdp = await this.quietFocus(accountId, wc, req.hidden)
        await this.loadClipboard()
        const via = req.action === 'insert_text' ? 'insert' : (req.via ?? 'auto')
        const r = await humanType(this.driver(wc, cdp), req.text, { via, pasteVia: BROWSER_ENV.pasteVia })
        const how =
          r.mode === 'type'
            ? `拟人打字 ${r.chars} 字 / ${r.keys} 键 + ${r.chunks} 组${r.newlines ? ` / ${r.newlines} 次 Shift+Enter` : ''}`
            : r.mode === 'paste' && r.pasteVia === 'clipboard'
              ? `可信粘贴（Cmd+V）${r.chars} 字`
              : `可信一次插入 ${r.chars} 字${r.newlines ? ` / ${r.newlines} 次 Shift+Enter` : ''}${r.pasteNote ? `（未用剪贴板粘贴：${r.pasteNote}）` : ''}`
        console.log(`${tag} ${how}，用时 ${r.ms}ms${cdp ? '' : '（无调试协议，未模拟焦点）'}`)
        ok = true
      } else if (req.action === 'key' && req.key) {
        const cdp = await this.quietFocus(accountId, wc, req.hidden)
        await pressKey(this.driver(wc, cdp), req.key, false)
        console.log(`${tag} 可信按键 ${req.key}${cdp ? '（CDP）' : ''}`)
        ok = true
      } else if (req.action === 'click' && typeof req.x === 'number' && typeof req.y === 'number') {
        await this.quietFocus(accountId, wc, req.hidden)
        const to = { x: Math.round(req.x), y: Math.round(req.y) }
        const vp = req.vw && req.vh ? { w: req.vw, h: req.vh } : undefined
        const r = await humanClick(this.driver(wc, false), this.mouseAt.get(accountId), to, vp)
        this.mouseAt.set(accountId, to)
        console.log(`${tag} 可信点击 (${to.x},${to.y}) · 轨迹 ${r.points} 点 / ${r.moveMs}ms · 按住 ${r.holdMs}ms`)
        ok = true
      } else if (req.action === 'wheel' && typeof req.x === 'number' && typeof req.y === 'number' && typeof req.dy === 'number') {
        const at = { x: Math.round(req.x), y: Math.round(req.y) }
        await humanWheel(this.driver(wc, true), this.mouseAt.get(accountId), at, Math.round(req.dy))
        this.mouseAt.set(accountId, at)
        console.info(`${tag} 滚轮 ${Math.round(req.dy)}px`)
        ok = true
      } else error = '参数不完整'
    } catch (e) {
      error = String((e as Error)?.message || e)
      console.warn(`${tag} 可信输入失败（${req.action}）：${error}`)
    }
    if (wc && !wc.isDestroyed()) this.releaseFocusSoon(accountId, wc)
    this.deps.accounts.sendDown(accountId, { type: 'host_reply', reqId: req.reqId, ok, ...(error ? { error } : {}) })
  }

  /** 一次可信输入动作结束时立即安排撤焦点（不等下一次输入） */
  private releaseFocusSoon(accountId: string, wc: WebContents): void {
    const t = this.focusTimers.get(accountId)
    if (!t) return
    clearTimeout(t)
    this.focusTimers.set(
      accountId,
      setTimeout(() => {
        this.focusTimers.delete(accountId)
        const dbg = wc.debugger
        if (!wc.isDestroyed() && dbg?.isAttached?.()) void dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => undefined)
      }, FOCUS_RELEASE_MS)
    )
  }

  /** 回合映射只保留 30 分钟（资源请求可能晚到） */
  private gc(): void {
    const cutoff = Date.now() - 30 * 60_000
    for (const [k, v] of this.turns) if (v.at < cutoff && v.final) this.turns.delete(k)
  }
}
