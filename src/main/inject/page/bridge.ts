/// <reference lib="dom" />
/**
 * 页面 MAIN world ↔ worker preload（isolated world）的 postMessage 信封，
 * 以及 L1 增量的批量上报（首帧立即发，之后 ≤50ms 一批）。
 */
import { CAP_SOURCE_HOST, CAP_SOURCE_PAGE, type CapDown, type CapUp } from '@shared/capture'
import type { LzDelta } from '@shared/types'

/** 页面脚本自己的原始 fetch / postMessage（hook 之前保存） */
export const nativeFetch: typeof fetch = window.fetch.bind(window)
const nativePost = window.postMessage.bind(window)

export function up(msg: CapUp): void {
  try {
    nativePost({ source: CAP_SOURCE_PAGE, msg }, location.origin === 'null' ? '*' : location.origin)
  } catch {
    try {
      nativePost({ source: CAP_SOURCE_PAGE, msg }, '*')
    } catch {
      /* 页面卸载中 */
    }
  }
}

export function log(level: 'info' | 'warn' | 'error', text: string): void {
  up({ type: 'log', level, text: `[page] ${text}`.slice(0, 2000) })
}

type DownHandler = (msg: CapDown) => void
const handlers: DownHandler[] = []
export function onDown(h: DownHandler): void {
  handlers.push(h)
}

// 捕获阶段、最先注册（document-start）：认出荔枝的下行消息后立即 stopImmediatePropagation，页面自己的 message 监听永远收不到。
// 上行消息由 worker preload（isolated world，比本脚本更早注册）同样拦截。
window.addEventListener(
  'message',
  (ev) => {
    if (ev.source !== window) return
    const d = ev.data as { source?: string; msg?: CapDown } | null
    if (!d || d.source !== CAP_SOURCE_HOST || !d.msg || typeof d.msg !== 'object') return
    ev.stopImmediatePropagation()
    dispatchDown(d.msg)
  },
  true
)

function dispatchDown(msg: CapDown): void {
  for (const h of handlers) {
    try {
      h(msg)
    } catch (e) {
      log('error', `down handler: ${String((e as Error)?.message || e)}`)
    }
  }
}

/* ------------------------------------------------------------------ 主进程可信输入 */

const hostWaiters = new Map<string, (ok: boolean) => void>()
onDown((m) => {
  if (m.type !== 'host_reply') return
  const w = hostWaiters.get(m.reqId)
  if (w) {
    hostWaiters.delete(m.reqId)
    w(m.ok)
  }
})

let hostSeq = 0
/** 请主进程用 webContents.insertText / sendInputEvent 操作页面（isTrusted 输入） */
export type HostInputReq = Omit<Extract<CapUp, { type: 'input_request' }>, 'type' | 'reqId' | 'hidden'>

export function hostInput(req: HostInputReq, timeoutMs = 4000): Promise<boolean> {
  const reqId = `hi-${Date.now().toString(36)}-${++hostSeq}`
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      hostWaiters.delete(reqId)
      resolve(false)
    }, timeoutMs)
    hostWaiters.set(reqId, (ok) => {
      clearTimeout(t)
      resolve(ok)
    })
    up({ type: 'input_request', reqId, ...req, ...(document.visibilityState === 'hidden' ? { hidden: true } : {}) })
  })
}

/* ------------------------------------------------------------------ 增量批量 */

export class DeltaBatcher {
  private q: LzDelta[] = []
  private last = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(
    private turnId: string,
    private intervalMs = 50
  ) {}

  push(deltas: LzDelta[]): void {
    if (!deltas.length) return
    for (const d of deltas) {
      const prev = this.q[this.q.length - 1]
      // 合并连续的同块 append
      if (d.op === 'append' && prev && prev.op === 'append' && prev.id === d.id) prev.text += d.text
      else this.q.push(d.op === 'append' ? { ...d } : d)
    }
    const now = Date.now()
    const wait = this.last + this.intervalMs - now
    if (wait <= 0) this.flush()
    else if (!this.timer) this.timer = setTimeout(() => this.flush(), wait)
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (!this.q.length) return
    const deltas = this.q
    this.q = []
    this.last = Date.now()
    up({ type: 'turn_delta', turnId: this.turnId, deltas })
  }
}

/* ------------------------------------------------------------------ 杂项 */

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(String(fr.result || ''))
    fr.onerror = () => reject(fr.error || new Error('read_failed'))
    fr.readAsDataURL(blob)
  })
}

export function uid(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}
