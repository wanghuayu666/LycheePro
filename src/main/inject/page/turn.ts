/// <reference lib="dom" />
/**
 * 回合控制器：一次生成 = 一个 turn。
 *   网络流（L1）→ 解析器 → 增量批量上报 → 流结束（含 ChatGPT 生图异步补齐）
 *   → 页面仍在生成（Grok 研究模式等）就继续跟踪、用 DOM 实时显示，直到停止生成且 DOM 静止（上限 30 分钟）
 *   → turn_end → turn_final（最终有序块序列；L1 完全没拿到正文时才用 DOM 纯文本兜底）
 * 回合中途页面地址变了（Gemini 从旧线程跳到新对话）：DOM 兜底只在新页面里取，跳转前就存在的助手消息不算。
 * 若发送后迟迟看不到生成请求（接口改版、WebSocket 推流…），退回 DOM 流式：直接把最新助手消息转成 Markdown 增量。
 */
import type { LzBlock, LzDelta, Platform } from '@shared/types'
import { ChatGptParser } from '../parsers/chatgpt'
import { hydrateClaudeArtifacts } from '../parsers/claude'
import { type ArtifactEntry, type ArtifactRegistry, type AssetNeed, BlockSink, type StreamParser } from '../parsers/common'
import { GrokParser } from '../parsers/grok'
import { createDecoder } from '../../../engine/core/decode'
import { isGenerating } from './automation'
import { DeltaBatcher, log, sleep, uid, up } from './bridge'
import { elementMd, normText } from './dom'
import { chatgptConversation, chatgptFile, chatgptTextdocs, claudeConversation } from './platformApi'
import { watchAppFrames } from './frames'
import { countMatches, findLast, qsa, type Site } from './sites'
import { blobToDataUrl } from './bridge'
import { threadChanged, threadPath } from '../../../shared/thread'
import { domFallbackGraceMs, isFreshRoot, type RootVerdict, SETTLE_DEFAULTS, SettleTracker, shouldShowLive, shouldStartDomTurn, workingHint } from './tracking'

/** 回合基线：发送前的最后一条助手消息、数量、文字、页面地址，以及当时页面上已有的助手消息 / 状态区元素 */
type Base = Pick<Turn, 'baseCount' | 'baseRoot' | 'baseText' | 'baseUrl' | 'stale' | 'staleText'>

interface Turn {
  id: string
  prefix: string
  mode: 'net' | 'dom'
  parser: StreamParser | null
  domSink: BlockSink | null
  batcher: DeltaBatcher
  startedAt: number
  openStreams: number
  ended: boolean
  finalized: boolean
  status: number
  quotaSent: boolean
  baseCount: number
  baseRoot: Element | null
  baseText: string
  /** 发送前（回合开始时）的页面地址 */
  baseUrl: string
  /** 发送前页面上已有的助手消息 / 状态区元素：地址变了以后，这些都是旧线程的内容 */
  stale: WeakSet<Element>
  /** 发送时最后几条助手消息的文字快照（归一化）：旧元素文字变了（续写 / 重新生成）才算本轮 */
  staleText: WeakMap<Element, string>
  /** turn_end 报告的线程地址 */
  endUrl?: string
  /** afterStream 序号：续传流开始后，上一次收尾跟踪作废 */
  tailSeq: number
  /** 收尾等待期间的 DOM 实时内容（网络流没解析到的后续内容） */
  live: BlockSink | null
  liveAt: number
  /** 实时显示期间暂时从界面上拿掉的 L1 正文块 */
  liveHidden: Set<string>
  jumpLogged: boolean
  domTimer: ReturnType<typeof setInterval> | null
}

export interface StreamHandle {
  feed(text: string): void
  feedJson(obj: unknown): void
  end(status: number): void
}

/** L1 块拼回 markdown（只取文字类块，代码块恢复围栏） */
function rawTextOf(blocks: LzBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    if (b.kind === 'markdown') parts.push(b.text)
    else if (b.kind === 'code') parts.push('```' + (b.lang || '') + '\n' + b.code + '\n```')
    else if (b.kind === 'artifact' && (b.type === 'code' || b.type === 'markdown')) parts.push('```' + (b.lang || '') + '\n' + b.source + '\n```')
  }
  return parts.join('\n\n').slice(0, 200_000)
}

/* ------------------------------------------------------------------ 跨轮 artifact 登记（sessionStorage 持久化，刷新后仍在） */

function makeRegistry(platform: Platform): ArtifactRegistry {
  // 键名不带应用名（页面能枚举 sessionStorage）；旧键迁移后删除
  const key = `x-art-${platform}`
  const oldKey = `lizhi-artifacts-${platform}`
  let map: Record<string, ArtifactEntry> = {}
  let order: string[] = []
  try {
    const legacy = sessionStorage.getItem(oldKey)
    if (legacy !== null) {
      if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, legacy)
      sessionStorage.removeItem(oldKey)
    }
    const raw = sessionStorage.getItem(key)
    if (raw) {
      const j = JSON.parse(raw) as { map: Record<string, ArtifactEntry>; order: string[] }
      map = j.map || {}
      order = j.order || []
    }
  } catch {
    /* ignore */
  }
  const save = (): void => {
    try {
      while (order.length > 60) delete map[order.shift()!]
      sessionStorage.setItem(key, JSON.stringify({ map, order }))
    } catch {
      /* 超出配额：丢弃最旧的一半 */
      order.splice(0, Math.ceil(order.length / 2)).forEach((k) => delete map[k])
    }
  }
  const reg: ArtifactRegistry = {
    get: (id) => map[id],
    set: (id, e) => {
      map[id] = e
      order = order.filter((x) => x !== id)
      order.push(id)
      reg.last = id
      save()
    },
    last: order[order.length - 1]
  }
  return reg
}

export class TurnController {
  active: Turn | null = null
  last: Turn | null = null
  lastNetAt = 0
  private lastMutation = Date.now()
  readonly registry: ArtifactRegistry
  private hydrated = false

  constructor(
    readonly platform: Platform,
    readonly site: Site
  ) {
    this.registry = makeRegistry(platform)
    try {
      new MutationObserver(() => {
        this.lastMutation = Date.now()
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true })
    } catch {
      /* ignore */
    }
  }

  /** Claude：页面刷新后从会话 JSON 重建 artifact 基线 */
  async hydrate(): Promise<void> {
    if (this.platform !== 'claude' || this.hydrated) return
    this.hydrated = true
    const conv = await claudeConversation()
    if (conv) hydrateClaudeArtifacts(conv, this.registry)
  }

  private baseline(): Base {
    const root = findLast(this.site.assistant)
    const stale = new WeakSet<Element>()
    for (const s of [...this.site.assistant, ...(this.site.working ?? [])]) for (const el of qsa(s)) stale.add(el)
    // 只给每个选择器最后几条助手消息记文字快照（findLast 只会取到末尾；全量取 innerText 在长对话里太慢）；没快照的旧元素一律算旧
    const staleText = new WeakMap<Element, string>()
    const snap = (el: Element): void => {
      if (!staleText.has(el)) staleText.set(el, rootText(el))
    }
    for (const s of this.site.assistant) for (const el of qsa(s).slice(-3)) snap(el)
    if (root) snap(root)
    return { baseCount: countMatches(this.site.assistant), baseRoot: root, baseText: root ? rootText(root) : '', baseUrl: location.href, stale, staleText }
  }

  private newTurn(mode: 'net' | 'dom', base?: Base): Turn {
    const id = uid()
    const t: Turn = {
      id,
      prefix: `${platformShort(this.platform)}${id.slice(0, 8)}`,
      mode,
      parser: null,
      domSink: null,
      batcher: new DeltaBatcher(id),
      startedAt: Date.now(),
      openStreams: 0,
      ended: false,
      finalized: false,
      status: 200,
      quotaSent: false,
      tailSeq: 0,
      live: null,
      liveAt: 0,
      liveHidden: new Set(),
      jumpLogged: false,
      domTimer: null,
      ...(base ?? this.pendingBase ?? this.baseline())
    }
    this.pendingBase = null
    this.active = t
    this.last = t
    up({ type: 'turn_start', turnId: id, url: location.href })
    return t
  }

  /** automation 发送前记录基线（用于区分新回复与旧回复） */
  private pendingBase: Base | null = null
  private sendAt = 0
  markSend(): void {
    this.pendingBase = this.baseline()
    this.sendAt = Date.now()
  }
  netSeenSinceSend(): boolean {
    return this.lastNetAt >= this.sendAt && this.sendAt > 0
  }

  /* ---------------------------------------------------------------- 网络流 */

  /** 最近一次网络流全部结束的时间（有流在跑时为 0） */
  private streamIdleAt = 0
  /** 网络流已全部结束多久了（毫秒）；有流在跑或从没跑过返回 0 */
  idleFor(): number {
    return this.streamIdleAt ? Date.now() - this.streamIdleAt : 0
  }

  onRequest(kind: 'new' | 'resume', url: string, body: string | undefined): StreamHandle {
    let t = this.active
    // Grok 续传 / 加载请求（推测）：只在回合进行中、且同一会话时并入当前轮；其它时候（打开旧线程时的加载等）不管
    if (kind === 'resume' && this.platform === 'grok' && !(t && !t.finalized && t.parser instanceof GrokParser && t.parser.acceptsResume(url))) return NOOP_HANDLE
    this.lastNetAt = Date.now()
    this.streamIdleAt = 0
    if (kind === 'resume' && t && !t.finalized) {
      if (t.parser instanceof ChatGptParser) t.parser.beginStream()
      else if (t.parser instanceof GrokParser) {
        t.parser.beginStream()
        log('info', '识别到 Grok 续传 / 加载请求，并入当前回合')
      } else if (t.parser) t.parser = createDecoder(this.platform, { url, ...(body ? { body } : {}), prefix: t.prefix, registry: this.registry, origin: location.origin })
      this.stopLive(t)
      t.tailSeq++
      t.ended = false
    } else if (t && t.mode === 'dom' && !t.ended) {
      // DOM 兜底回合中看到了网络流：升级为网络模式（同一 turnId），清掉 DOM 块
      this.stopDom(t)
      const removes: LzDelta[] = (t.domSink?.blocks() ?? []).map((b) => ({ op: 'remove', id: b.id }))
      t.batcher.push(removes)
      t.mode = 'net'
      t.domSink = null
      t.parser = createDecoder(this.platform, { url, ...(body ? { body } : {}), prefix: t.prefix, registry: this.registry, origin: location.origin })
    } else {
      // 上一轮还没结束：网络流已全部结束、只是在等页面收尾的，按原状态收尾；流还开着的算中断（499）
      if (t && !t.ended) this.forceEnd(t, t.openStreams === 0 && t.tailSeq > 0 ? t.status : 499)
      t = this.newTurn('net')
      t.parser = createDecoder(this.platform, { url, ...(body ? { body } : {}), prefix: t.prefix, registry: this.registry, origin: location.origin })
      if (t.parser instanceof GrokParser) t.parser.since = t.startedAt
      if (this.platform === 'claude') void this.hydrate()
    }
    const turn = t
    turn.openStreams++
    let closed = false
    return {
      feed: (text) => {
        if (closed || !turn.parser) return
        this.lastNetAt = Date.now()
        try {
          turn.parser.feed(text)
        } catch (e) {
          log('warn', `解析失败：${String((e as Error)?.message || e)}`)
        }
        this.pump(turn)
      },
      feedJson: (obj) => {
        if (closed || !turn.parser?.feedJson) return
        try {
          turn.parser.feedJson(obj)
        } catch {
          /* ignore */
        }
        this.pump(turn)
      },
      end: (status) => {
        if (closed) return
        closed = true
        turn.openStreams = Math.max(0, turn.openStreams - 1)
        if (status) turn.status = status
        if (turn.openStreams > 0) return
        this.streamIdleAt = Date.now()
        void this.afterStream(turn)
      }
    }
  }

  /** WebSocket 推流等：喂给当前回合 */
  feedActiveJson(obj: unknown): void {
    const t = this.active
    if (!t || t.finalized || !t.parser?.feedJson) return
    this.lastNetAt = Date.now()
    t.parser.feedJson(obj)
    this.pump(t)
  }

  private pump(t: Turn): void {
    const p = t.parser
    if (!p) return
    t.batcher.push(p.sink.drain())
    const needs = p.sink.drainNeeds()
    if (needs.length) void this.resolveNeeds(t, needs, p)
    if (p.info.quota && !t.quotaSent) {
      t.quotaSent = true
      up({ type: 'quota', ...(p.info.quota.until ? { until: p.info.quota.until } : {}), ...(p.info.quota.text ? { text: p.info.quota.text } : {}) })
    }
  }

  /** 资源指针 → 主进程可下载的地址 / dataUrl */
  private async resolveNeeds(t: Turn, needs: AssetNeed[], p: StreamParser): Promise<void> {
    for (const n of needs) {
      try {
        const sid = n.sourceId
        const m = /^(?:file-service|sediment):\/\/([A-Za-z0-9_-]{6,80})/.exec(sid)
        if (m) {
          const r = await chatgptFile(m[1]!, p.info.conversationId)
          if ('error' in r) {
            log('warn', `文件下载失败 ${m[1]}：${r.error}`)
            up({ type: 'asset_request', turnId: t.id, blockId: n.blockId, url: '', sourceId: sid, mime: n.mime || 'image/png' })
            continue
          }
          up({ type: 'asset_request', turnId: t.id, blockId: n.blockId, url: '', dataUrl: r.dataUrl, sourceId: sid, mime: r.mime || n.mime || 'image/png', ...(r.name ? { name: r.name } : {}) })
          continue
        }
        if (sid.startsWith('blob:')) {
          const blob = await (await fetch(sid)).blob()
          up({ type: 'asset_request', turnId: t.id, blockId: n.blockId, url: '', dataUrl: await blobToDataUrl(blob), mime: blob.type || n.mime || 'application/octet-stream' })
          continue
        }
        if (sid.startsWith('data:')) {
          up({ type: 'asset_request', turnId: t.id, blockId: n.blockId, url: '', dataUrl: sid, ...(n.mime ? { mime: n.mime } : {}) })
          continue
        }
        up({ type: 'asset_request', turnId: t.id, blockId: n.blockId, url: sid, sourceId: sid, ...(n.mime ? { mime: n.mime } : {}), ...(n.name ? { name: n.name } : {}) })
      } catch (e) {
        log('warn', `资源解析失败：${String((e as Error)?.message || e)}`)
      }
    }
  }

  private async afterStream(t: Turn): Promise<void> {
    const seq = ++t.tailSeq
    const p = t.parser
    if (p) {
      try {
        p.end()
      } catch {
        /* ignore */
      }
      this.pump(t)
      if (p instanceof ChatGptParser) await this.chatgptTail(t, p)
    }
    if (this.active !== t && t.finalized) return
    if (t.finalized || t.ended || t.tailSeq !== seq) return
    t.batcher.flush()
    // 新会话的地址栏在流结束前后才切换：与收尾跟踪同时等
    const urlSettled = this.settleUrl(p?.info.nativeUrl)
    // 网络流结束 ≠ 回复结束：页面可能还在生成（Grok 研究模式后续内容走了别的请求…）。跟踪到页面停止生成且 DOM 静止再收尾
    if (!(await this.settleAfterStream(t, seq))) return
    await urlSettled
    if (t.finalized || t.ended || t.tailSeq !== seq || t.openStreams > 0) return
    this.stopLive(t, false)
    t.batcher.flush()
    t.ended = true
    if (t.status === 429 && !t.quotaSent) {
      t.quotaSent = true
      up({ type: 'quota', text: '请求过于频繁（429）' })
    }
    const nativeUrl = p?.info.nativeUrl || location.href
    t.endUrl = nativeUrl
    up({ type: 'turn_end', turnId: t.id, status: t.status, ...(nativeUrl ? { nativeUrl } : {}) })
    void this.finalize(t)
  }

  /**
   * 网络流结束后的收尾跟踪。返回 false = 作废（续传流开始了 / 已被强制收尾 / 新回合开始）。
   * 页面停止生成且 DOM 静止 ≥1.5 秒 → 结束；还显示「工作中」状态 → 继续等（DOM 静止超过 75 秒才算结束）；
   * 停止按钮在但 DOM 20 秒完全不动 → 视为卡住按结束处理；整体上限 30 分钟。
   * 超过 3 秒仍未结束：网络流没覆盖的后续内容用 DOM 实时显示（节流 500ms），每 30 秒发一次心跳防主进程判空闲。
   */
  private async settleAfterStream(t: Turn, seq: number): Promise<boolean> {
    const tr = new SettleTracker(Date.now())
    let lastBeat = Date.now()
    let extended = false
    for (;;) {
      if (t.finalized || t.ended || t.tailSeq !== seq || t.openStreams > 0 || (this.active !== t && this.active !== null)) return false
      this.noteJump(t)
      const root = this.rootFor(t)
      const rootText = root ? (root as HTMLElement).innerText || '' : ''
      const wText = this.workingText(t)
      const working = workingHint(wText)
      const now = Date.now()
      const v = tr.observe(now, { generating: isGenerating(this.site), text: `${rootText}\u0000${wText}`, working })
      if (v !== 'wait') {
        if (extended || v !== 'done') log(v === 'done' ? 'info' : 'warn', `网络流结束后继续跟踪了 ${Math.round((now - tr.startedAt) / 1000)} 秒，收尾原因：${SETTLE_REASON[v]}`)
        return true
      }
      if (now - tr.startedAt > 3000) {
        if (!extended) {
          extended = true
          log('info', `网络流已结束，但原网页仍在生成${working ? '（显示工作中）' : ''}：继续用 DOM 跟踪`)
        }
        this.liveUpdate(t, root)
        if (now - lastBeat > 30_000) {
          lastBeat = now
          // 心跳：空 meta 增量，只让主进程知道回合还活着（界面不变）
          t.batcher.push([{ op: 'meta' }])
        }
      }
      await sleep(250)
    }
  }

  /** 本轮的「工作中」状态文字（只看发送后新出现的状态区元素，取第一行） */
  private workingText(t: Pick<Turn, 'stale'>): string {
    const sels = this.site.working
    if (!sels?.length) return ''
    for (const s of sels) {
      const list = qsa(s)
      for (let i = list.length - 1; i >= 0; i--) {
        const el = list[i]!
        if (isStale(el, t.stale)) break
        // 只取第一行（状态行，如「已工作 10 秒 · 权衡选项」），避免把正文里的字眼当成状态
        const line = ((el as HTMLElement).innerText || el.textContent || '').split('\n').map((x) => x.trim()).find(Boolean) || ''
        if (line) return line.slice(0, 160)
      }
    }
    return ''
  }

  /** 收尾等待期间：DOM 里的文字明显比网络流多时，用 DOM 实时显示（暂时拿掉 L1 正文块，定稿时用 DOM 纯文本兜底） */
  private liveUpdate(t: Turn, root: Element | null): void {
    if (!root || Date.now() - t.liveAt < 500) return
    t.liveAt = Date.now()
    let md = ''
    try {
      md = elementMd(root, this.site)
    } catch {
      return
    }
    const l1 = t.parser ? t.parser.sink.blocks() : []
    if (!t.live) {
      if (!shouldShowLive(normText(rawTextOf(l1)).length, normText(md).length)) return
      t.live = new BlockSink(`${t.prefix}-live`)
      const hide = l1.filter((b) => b.kind === 'markdown' || b.kind === 'code')
      for (const b of hide) t.liveHidden.add(b.id)
      if (hide.length) t.batcher.push(hide.map((b): LzDelta => ({ op: 'remove', id: b.id })))
    }
    if (!md) return
    t.live.sync([['md', { kind: 'markdown', text: md, fidelity: 'snapshot' }]])
    t.batcher.push(t.live.drain())
  }

  /** 结束 DOM 实时显示；restore = 撤掉实时块并恢复 L1 正文（续传流又来了）。收尾时不恢复，交给 turn_final 一次性替换 */
  private stopLive(t: Turn, restore = true): void {
    if (!t.live || !restore) return
    const removes = t.live.blocks().map((b): LzDelta => ({ op: 'remove', id: b.id }))
    const back = (t.parser ? t.parser.sink.blocks() : []).filter((b) => t.liveHidden.has(b.id)).map((b): LzDelta => ({ op: 'upsert', block: b }))
    t.batcher.push([...removes, ...back])
    t.live = null
    t.liveHidden.clear()
  }

  /** 回合中途页面地址变了：记一次日志（只记地址） */
  private noteJump(t: Turn): void {
    if (t.jumpLogged || !threadChanged(t.baseUrl, location.href)) return
    t.jumpLogged = true
    log('info', `[地址] 回合中页面地址变化：${threadPath(t.baseUrl)} → ${threadPath(location.href)}；DOM 兜底只取新页面内容`)
  }

  /** ChatGPT 收尾：WebSocket 移交 / 生图异步 / canvas 基线 / 流里没拿到正文 → 取会话全量补齐 */
  private async chatgptTail(t: Turn, p: ChatGptParser): Promise<void> {
    const cid = (): string => p.info.conversationId || /\/c\/([A-Za-z0-9-]{8,64})/.exec(location.pathname)?.[1] || ''
    if (p.info.handoff && !p.streamComplete) {
      // 等 WebSocket 推完或页面停止生成
      const deadline = Date.now() + 10 * 60_000
      while (Date.now() < deadline && !p.streamComplete && this.active === t) {
        if (!isGenerating(this.site) && Date.now() - this.lastNetAt > 2500 && Date.now() - this.lastMutation > 1500) break
        await sleep(400)
      }
    }
    const hasText = (): boolean => p.sink.blocks().some((b) => b.kind === 'markdown' || b.kind === 'image' || b.kind === 'artifact')
    if ((!hasText() || p.info.handoff) && cid()) {
      await sleep(600)
      const conv = await chatgptConversation(cid())
      if (conv) p.feedJson(conv)
      this.pump(t)
    }
    // 流结束时生图还没出结果、又没有异步任务：再取一次会话全量确认（图可能只在会话里）
    if (p.imageCut && !p.pendingAsync() && cid()) {
      await sleep(1500)
      const conv = await chatgptConversation(cid())
      if (conv) p.feedJson(conv)
      this.pump(t)
    }
    // 只有确有异步生图任务元数据才轮询；等满仍无图 → 生图工具判失败，不再挂着「运行中」
    const deadline = Date.now() + 180_000
    while (p.pendingAsync() && Date.now() < deadline && this.active === t) {
      await sleep(3000)
      const conv = cid() ? await chatgptConversation(cid()) : null
      if (conv) p.feedJson(conv)
      this.pump(t)
    }
    if (p.pendingAsync() || p.pendingImage()) {
      p.failPendingImages(Date.now() >= deadline ? '生图未完成（等待 180 秒无结果）' : '生图未完成（已开始新的回复，不再等待）')
      this.pump(t)
    }
    if (p.info.needsTextdocs && cid()) {
      const docs = await chatgptTextdocs(cid())
      if (docs) p.applyTextdocs(docs)
      this.pump(t)
    }
  }

  /** 新会话的地址栏在流结束前后才切换：等一小会儿 */
  private async settleUrl(fromParser?: string): Promise<string | undefined> {
    if (fromParser) return fromParser
    const home = location.href
    for (let i = 0; i < 8; i++) {
      if (location.href !== home) break
      await sleep(150)
    }
    return location.href
  }

  private forceEnd(t: Turn, status: number): void {
    if (t.ended) return
    this.stopDom(t)
    t.batcher.flush()
    t.ended = true
    t.status = status
    t.endUrl = t.parser?.info.nativeUrl || location.href
    up({ type: 'turn_end', turnId: t.id, status, nativeUrl: location.href })
    void this.finalize(t)
  }

  /* ---------------------------------------------------------------- 定稿 */

  private async scheduleFinal(t: Turn): Promise<void> {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      if (!isGenerating(this.site) && Date.now() - this.lastMutation > 600) break
      await sleep(150)
    }
    await this.finalize(t)
  }

  /** 定位本轮的助手消息根：只返回确认是本轮新回复（有字）的元素，旧回复 / 还没字的新占位都返回 null */
  private rootFor(t: Base): Element | null {
    const r = this.rootVerdict(t)
    return r.verdict === 'fresh' ? r.root : null
  }

  /**
   * 最后一条助手消息及其判定。按内容判断（isFreshRoot）：Gemini 发送时会重渲染对话区，上一轮回复变成内容相同的新元素，
   * 只看元素身份会把它当成本轮回复、DOM 兜底立刻显示上一轮内容。
   */
  private rootVerdict(t: Base): { root: Element | null; verdict: RootVerdict | null } {
    const root = findLast(this.site.assistant)
    // 回合中途地址变了（例如 Gemini 从旧线程跳到新对话）：以新页面为准，跳转前就存在的助手消息（旧线程内容）一律不算
    if (threadChanged(t.baseUrl, location.href)) return root && !isStale(root, t.stale) ? { root, verdict: 'fresh' } : { root, verdict: root ? 'stale' : null }
    if (!root) return { root: null, verdict: null }
    const inStale = t.stale.has(root)
    const verdict = isFreshRoot({ text: rootText(root), baseText: t.baseText, inStale, staleTextAtSend: t.staleText.get(root), sameAsBaseEl: root === t.baseRoot })
    return { root, verdict }
  }

  async finalize(t: Turn): Promise<void> {
    if (t.finalized) return
    t.finalized = true
    this.stopDom(t)
    const l1: LzBlock[] = t.parser ? t.parser.sink.blocks() : t.domSink ? t.domSink.blocks() : []
    const liveBlocks = t.live ? t.live.blocks() : []
    let blocks = l1
    this.noteJump(t)
    // 数据来源 = 网络流（L1）。只有 L1 没拿到正文（完全没有，或收尾期间页面续写的正文网络流没覆盖、已改用 DOM 实时显示）时，
    // 才用本轮回复 DOM 的纯文本兜底；不补图片 / 组件 / 截图
    if (!hasText(l1) || t.live) {
      const root = this.rootFor(t)
      const md = root ? safeMd(root, this.site) : ''
      const own = t.live ? l1.filter((b) => !t.liveHidden.has(b.id)) : l1.filter((b) => b.kind !== 'markdown')
      if (md) blocks = [...own, { kind: 'markdown', id: `${t.prefix}-l2-md`, text: md, fidelity: 'snapshot' }]
      else if (hasText(liveBlocks)) blocks = [...own, ...liveBlocks]
    }
    const keep = new Set(blocks.map((b) => b.id))
    const deltas: LzDelta[] = [
      ...blocks.map((b): LzDelta => ({ op: 'upsert', block: b })),
      ...[...l1, ...liveBlocks].filter((b) => !keep.has(b.id)).map((b): LzDelta => ({ op: 'remove', id: b.id }))
    ]
    // 网络流里 AI 自己写的原文（只用于识别任务单，不参与显示）；DOM 兜底回合没有
    const raw = t.parser ? rawTextOf(l1) : ''
    up({ type: 'turn_final', turnId: t.id, deltas, ...(raw ? { raw } : {}) })
    // 沙盒组件（widget app）还没拿到文档的：再等最多 20 秒，仍没有就报「未能载入」（不阻塞定稿）
    watchAppFrames(t.id, blocks, () => this.rootFor(t))
    if (this.active === t) this.active = null
  }

  /** 主进程要求立即收尾（超时 / 停止） */
  finalizeById(turnId: string): void {
    const t = this.active?.id === turnId ? this.active : this.last?.id === turnId ? this.last : null
    if (!t) {
      up({ type: 'turn_final', turnId, deltas: [] })
      return
    }
    if (!t.ended) this.forceEnd(t, t.status || 200)
    else void this.finalize(t)
  }

  /* ---------------------------------------------------------------- DOM 兜底 */

  /**
   * 发送成功后调用：等待期（Gemini 4 秒，其它 1.5 秒）内没看到生成请求、且 DOM 出现了确认是新的回复
   * （或页面在生成且新回复元素已出现 / 已生成很久）→ DOM 流式；最多观察 30s
   */
  armDomFallback(graceMs = domFallbackGraceMs(this.platform)): void {
    const sendAt = this.sendAt
    const base = this.pendingBase ?? this.baseline()
    const timer = setInterval(() => {
      const waited = Date.now() - sendAt
      if (this.lastNetAt >= sendAt || (this.active && !this.active.ended && this.active.startedAt >= sendAt) || waited > 30_000) {
        clearInterval(timer)
        return
      }
      if (waited < graceMs) return
      const { verdict } = this.rootVerdict(base)
      if (shouldStartDomTurn(verdict, isGenerating(this.site), waited)) {
        clearInterval(timer)
        this.startDomTurn(base)
      }
    }, 300)
  }

  private startDomTurn(base: Base): void {
    const t = this.newTurn('dom', base)
    t.domSink = new BlockSink(t.prefix)
    log('info', '未检测到生成请求，改用 DOM 流式采集')
    let lastMd = ''
    let lastWork = ''
    let lastChange = Date.now()
    let lastBeat = Date.now()
    t.domTimer = setInterval(() => {
      if (t.mode !== 'dom' || t.ended) return
      this.noteJump(t)
      const root = this.rootFor(t)
      const md = root ? elementMd(root, this.site) : ''
      const wText = this.workingText(t)
      if (md !== lastMd) {
        lastMd = md
        lastChange = Date.now()
        if (md) {
          t.domSink!.sync([['md', { kind: 'markdown', text: md, fidelity: 'snapshot' }]])
          t.batcher.push(t.domSink!.drain())
        }
      }
      if (wText !== lastWork) {
        lastWork = wText
        lastChange = Date.now()
      }
      const now = Date.now()
      if (now - lastBeat > 30_000) {
        lastBeat = now
        t.batcher.push([{ op: 'meta' }])
      }
      const gen = isGenerating(this.site)
      const working = workingHint(wText)
      const idle = now - lastChange
      // 正文有了、页面停止生成、DOM 静止 1.5 秒（仍显示工作中则要静止 75 秒）→ 结束；什么都不动 3 分钟 / 超过 30 分钟 → 结束
      const done = !!md && !gen && idle > (working ? SETTLE_DEFAULTS.workingQuietMs : 1500)
      if (done || idle > 180_000 || now - t.startedAt > SETTLE_DEFAULTS.capMs) {
        this.stopDom(t)
        t.batcher.flush()
        t.ended = true
        t.endUrl = location.href
        up({ type: 'turn_end', turnId: t.id, status: md ? 200 : 504, nativeUrl: location.href })
        void this.scheduleFinal(t)
      }
    }, 150)
  }

  private stopDom(t: Turn): void {
    if (t.domTimer) {
      clearInterval(t.domTimer)
      t.domTimer = null
    }
  }
}

const SETTLE_REASON = { done: '页面已停止生成且内容静止', stuck: '停止按钮一直在但内容 20 秒没有变化（视为卡住）', cap: '超过 30 分钟上限', wait: '' } as const

const NOOP_HANDLE: StreamHandle = { feed: () => undefined, feedJson: () => undefined, end: () => undefined }

/** 块序列里有没有正文 */
function hasText(bs: LzBlock[]): boolean {
  return bs.some((b) => (b.kind === 'markdown' && !!b.text.trim()) || (b.kind === 'code' && !!b.code.trim()))
}

function safeMd(root: Element, site: Site): string {
  try {
    return elementMd(root, site)
  } catch {
    return ''
  }
}

/** 助手消息元素的归一化文字（与基线快照同一口径） */
function rootText(el: Element): string {
  return normText((el as HTMLElement).innerText || '').slice(0, 20_000)
}

/** 元素（或其最近几层祖先）是发送前就在页面上的 */
function isStale(el: Element, stale: WeakSet<Element>): boolean {
  let cur: Element | null = el
  for (let i = 0; cur && i < 12; i++, cur = cur.parentElement) if (stale.has(cur)) return true
  return false
}

function platformShort(p: Platform): string {
  return { chatgpt: 'g', claude: 'c', gemini: 'm', grok: 'k', deepseek: 'd' }[p]
}
