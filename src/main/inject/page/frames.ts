/// <reference lib="dom" />
/**
 * 沙盒组件文档捕获（页面 MAIN world，注入时尽早安装）。
 *
 * 平台的组件（Gemini mini-app 等）跑在跨域沙盒 iframe 里：父页面把组件的完整 HTML 文档用 postMessage 发给 iframe 里的 shim，
 * shim 校验来源后 document.write。这里在父页面一侧旁路记下这份文档（同一份代码 → 荔枝里原样运行 = 1:1），原消息照常转发。
 *
 *   - 跨域沙盒 iframe：重写 HTMLIFrameElement.prototype.contentWindow，对地址命中白名单的 iframe 返回代理，
 *     代理的 postMessage 先记下 data.body（string / ArrayBuffer / TypedArray → 字符串），再原样调用真正的 postMessage；
 *     同时重写 MessageEvent.prototype.source，让 iframe 发回来的消息的 source 仍等于代理（页面里 `e.source === iframe.contentWindow` 照常成立）。
 *   - srcdoc 赋值、src = data:text/html / blob: 也记下（只在能定位到组件容器时上报）。
 *   - 不截屏、不轮询：只在页面真的发文档时工作。
 */
import type { CapUp } from '@shared/capture'
import type { LzBlock } from '@shared/types'
import { log, up } from './bridge'
import { chunkString, decodeFrameBody, extractFrameDoc, hashStr, isSandboxFrameUrl, looksLikeHtml, parseFrameIds } from './frameUtils'

export { APP_FRAME_HOSTS } from './frameUtils'

/* ================================================================ 页面侧 */

/** 组件容器（含平台 id 的祖先也算） */
const CONTAINER_SEL = 'mini-app, .mini-app-container, [data-component-placeholder-id]'
const TITLE_SEL = '.rrc-title, .rrc-header [class*="title" i], [class*="header-title" i]'
/** 一次上报的最大分片（字符） */
const CHUNK = 1_000_000
/** 文档上限（字符），超过不上报 */
const MAX_DOC = 24_000_000

interface FrameInfo {
  container: Element | null
  placeholderId?: string
  conversationId?: string
  responseId?: string
  templateName?: string
  title?: string
  height?: number
  index?: number
}

export interface AppFrameOptions {
  /** 沙盒域名白名单 */
  hosts: readonly string[]
  /** 回复根选择器（算组件在回复里的序号） */
  replySel: string[]
  /** 当前回合 id */
  turnId: () => string | undefined
}

let opts: AppFrameOptions | null = null
/** 已上报的文档（key → 是否已上报） */
const sentKeys = new Set<string>()
/** 已捕获文档的组件占位 id（定稿后等待用） */
const capturedIds = new Set<string>()
/** 捕获过文档但没有占位 id 的组件容器 */
const capturedEls = new WeakSet<Element>()

/** 组件定位：iframe 往上找组件容器，取标题、高度、平台 id、在回复里的序号 */
function locate(frame: HTMLIFrameElement): FrameInfo {
  const info: FrameInfo = { container: null }
  let el: Element | null = frame
  for (let i = 0; el && i < 14; i++, el = el.parentElement) {
    const js = el.getAttribute('jslog') || ''
    const pid = el.getAttribute('data-component-placeholder-id') || ''
    if (js || pid) {
      const ids = parseFrameIds(`${pid} ${js}`)
      if (!info.placeholderId && ids.placeholderId) info.placeholderId = ids.placeholderId
      if (!info.conversationId && ids.conversationId) info.conversationId = ids.conversationId
      if (!info.responseId && ids.responseId) info.responseId = ids.responseId
      if (!info.templateName) {
        const t = /templateName["':=\s]+["']?([a-z][a-z0-9_]{2,40})/i.exec(js)
        if (t) info.templateName = t[1]
      }
      if (!info.container && ids.placeholderId) info.container = el
    }
    if (el !== frame && el.matches?.(CONTAINER_SEL)) {
      info.container = el.closest('mini-app') || el
    }
  }
  const box = info.container
  if (box) {
    const t = box.querySelector(TITLE_SEL)
    const title = (t?.textContent || '').trim()
    if (title) info.title = title.slice(0, 200)
    const reply = opts?.replySel.length ? box.closest(opts.replySel.join(',')) : null
    if (reply) {
      const all = Array.from(reply.querySelectorAll(CONTAINER_SEL)).filter((x) => !x.parentElement?.closest(CONTAINER_SEL))
      const top = box.closest(CONTAINER_SEL) && !box.parentElement?.closest(CONTAINER_SEL) ? box : all.find((x) => x.contains(box))
      const at = top ? all.indexOf(top) : -1
      if (at >= 0) info.index = at
    }
  }
  const h = parseFloat(frame.style.height || '') || frame.getBoundingClientRect().height
  if (h > 0) info.height = Math.round(h)
  return info
}

/** 捕获到一份文档：定位组件后上报（容器还没挂到页面上时稍后重试） */
async function report(frame: HTMLIFrameElement, doc: string, via: 'post' | 'srcdoc' | 'url', requireContainer: boolean, attempt = 0): Promise<void> {
  if (!opts) return
  if (doc.length > MAX_DOC) {
    log('warn', `[组件] 文档过大（${doc.length} 字符），不上报`)
    return
  }
  const info = locate(frame)
  if (!info.container && attempt < 6) {
    setTimeout(() => void report(frame, doc, via, requireContainer, attempt + 1), 300 * (attempt + 1))
    return
  }
  if (requireContainer && !info.container) return
  const src = frame.getAttribute('src') || ''
  const key = `${info.placeholderId || src.slice(0, 200) || 'frame'}|${hashStr(doc)}`
  if (sentKeys.has(key)) return
  sentKeys.add(key)
  if (info.placeholderId) capturedIds.add(info.placeholderId)
  if (info.container) capturedEls.add(info.container)
  const parts = chunkString(doc, CHUNK)
  const turnId = opts.turnId()
  const meta: Partial<Extract<CapUp, { type: 'app_frame' }>> = {
    ...(turnId ? { turnId } : {}),
    ...(info.placeholderId ? { placeholderId: info.placeholderId } : {}),
    ...(info.templateName ? { templateName: info.templateName } : {}),
    ...(info.responseId ? { responseId: info.responseId } : {}),
    ...(info.conversationId ? { conversationId: info.conversationId } : {}),
    ...(info.title ? { title: info.title } : {}),
    ...(info.height ? { height: info.height } : {}),
    ...(src && via !== 'srcdoc' && !src.startsWith('data:') ? { url: src.slice(0, 2000) } : {}),
    ...(info.index !== undefined ? { index: info.index } : {}),
    mime: 'text/html'
  }
  parts.forEach((html, part) => up({ type: 'app_frame', key, part, parts: parts.length, html, ...(part === 0 ? meta : {}) }))
  log('info', `[组件] 已捕获组件文档 ${info.placeholderId || '(无占位 id)'}（${via}，${doc.length} 字符${parts.length > 1 ? `，${parts.length} 片` : ''}）`)
}

/* ---------------------------------------------------------------- 代理 */

const rawToProxy = new WeakMap<object, Window>()
const rawToFrame = new WeakMap<object, HTMLIFrameElement>()
/** 已经把原始 window 交给页面的 iframe（之后再换成代理会让页面里的 === 比较失效，只能放弃捕获） */
const handedRaw = new WeakSet<object>()
const warnedRaw = new WeakSet<object>()
const otherMsgLogged = new WeakMap<object, number>()

function inspectPost(raw: Window, data: unknown): void {
  const frame = rawToFrame.get(raw)
  if (!frame) return
  let doc: ReturnType<typeof extractFrameDoc> = null
  try {
    doc = extractFrameDoc(data)
  } catch {
    return
  }
  if (!doc) {
    // 诊断：记下其它消息的形状（只记键名，最多 5 条）
    const n = otherMsgLogged.get(raw) ?? 0
    if (n < 5 && data && typeof data === 'object') {
      otherMsgLogged.set(raw, n + 1)
      log('info', `[组件] 沙盒 iframe 收到非文档消息，键：${Object.keys(data as object).slice(0, 12).join(',')}`)
    }
    return
  }
  void decodeFrameBody(doc.body).then((s) => {
    if (s) void report(frame, s, 'post', false)
    else log('warn', '[组件] 组件文档无法解码')
  })
}

function proxyFor(raw: Window, frame: HTMLIFrameElement): Window {
  rawToFrame.set(raw, frame)
  const hit = rawToProxy.get(raw)
  if (hit) return hit
  const fnCache = new WeakMap<object, unknown>()
  const post = function (this: unknown, ...args: unknown[]): void {
    try {
      inspectPost(raw, args[0])
    } catch {
      /* 捕获失败不影响原消息 */
    }
    return (raw.postMessage as (...a: unknown[]) => void).apply(raw, args)
  }
  const p = new Proxy(raw, {
    get(t, prop) {
      if (prop === 'postMessage') return post
      const v = Reflect.get(t, prop) as unknown
      if (typeof v === 'function') {
        let b = fnCache.get(v as object)
        if (!b) {
          b = (v as (...a: unknown[]) => unknown).bind(t)
          fnCache.set(v as object, b)
        }
        return b
      }
      return v
    },
    set(t, prop, value) {
      return Reflect.set(t, prop, value)
    }
  })
  rawToProxy.set(raw, p)
  return p
}

function frameUrlOf(frame: HTMLIFrameElement): string {
  const a = frame.getAttribute('src') || ''
  if (!a) return ''
  try {
    return new URL(a, location.href).href
  } catch {
    return ''
  }
}

/** 安装（幂等）。hosts 为空时只记 srcdoc / data: / blob: */
export function installAppFrameCapture(o: AppFrameOptions): void {
  if (opts) return
  opts = o
  const proto = HTMLIFrameElement.prototype
  // 1) contentWindow → 代理
  const cw = Object.getOwnPropertyDescriptor(proto, 'contentWindow')
  if (cw?.get && o.hosts.length) {
    const orig = cw.get
    Object.defineProperty(proto, 'contentWindow', {
      configurable: true,
      enumerable: cw.enumerable ?? true,
      get(this: HTMLIFrameElement) {
        const raw = orig.call(this) as Window | null
        if (!raw) return raw
        try {
          if (rawToProxy.has(raw)) return proxyFor(raw, this)
          if (isSandboxFrameUrl(frameUrlOf(this), o.hosts)) {
            if (handedRaw.has(raw)) {
              if (!warnedRaw.has(raw)) {
                warnedRaw.add(raw)
                log('warn', '[组件] 沙盒 iframe 在设置地址前已被页面取走 contentWindow，无法捕获这一个组件的文档')
              }
              return raw
            }
            return proxyFor(raw, this)
          }
          handedRaw.add(raw)
        } catch {
          /* ignore */
        }
        return raw
      }
    })
    // 2) MessageEvent.source：iframe 发回来的消息，source 换成同一个代理
    const sd = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'source')
    if (sd?.get) {
      const origSrc = sd.get
      Object.defineProperty(MessageEvent.prototype, 'source', {
        configurable: true,
        enumerable: sd.enumerable ?? true,
        get(this: MessageEvent) {
          const s = origSrc.call(this) as object | null
          return (s && rawToProxy.get(s)) || s
        }
      })
    }
  }
  // 3) srcdoc 赋值
  const sdoc = Object.getOwnPropertyDescriptor(proto, 'srcdoc')
  if (sdoc?.set && sdoc.get) {
    const set = sdoc.set
    Object.defineProperty(proto, 'srcdoc', {
      configurable: true,
      enumerable: sdoc.enumerable ?? true,
      get: sdoc.get,
      set(this: HTMLIFrameElement, v: string) {
        set.call(this, v)
        try {
          if (typeof v === 'string' && v.trim()) void report(this, v, 'srcdoc', true)
        } catch {
          /* ignore */
        }
      }
    })
  }
  // 4) src = data:text/html / blob:
  const ssrc = Object.getOwnPropertyDescriptor(proto, 'src')
  if (ssrc?.set && ssrc.get) {
    const set = ssrc.set
    Object.defineProperty(proto, 'src', {
      configurable: true,
      enumerable: ssrc.enumerable ?? true,
      get: ssrc.get,
      set(this: HTMLIFrameElement, v: string) {
        set.call(this, v)
        try {
          const s = String(v ?? '')
          if (/^data:text\/html/i.test(s) || s.startsWith('blob:')) void captureUrlDoc(this, s)
        } catch {
          /* ignore */
        }
      }
    })
  }
}

async function captureUrlDoc(frame: HTMLIFrameElement, url: string): Promise<void> {
  try {
    const r = await fetch(url)
    const type = r.headers.get('content-type') || ''
    if (type && !/html/i.test(type)) return
    const text = await r.text()
    if (text.trim() && (type || looksLikeHtml(text))) await report(frame, text, 'url', true)
  } catch {
    /* blob 已回收 */
  }
}

/* ---------------------------------------------------------------- 定稿后等待 */

const MISS_WAIT_MS = 20_000

/** 页面上按占位 id 找组件容器 */
function containerById(root: Element | null, pid: string | undefined, nth: number): Element | null {
  const scope: ParentNode = root ?? document
  if (pid) {
    const hit = Array.from(scope.querySelectorAll('[jslog], [data-component-placeholder-id]')).find((e) => (e.getAttribute('jslog') || '').includes(pid) || e.getAttribute('data-component-placeholder-id') === pid)
    if (hit) return hit.closest('mini-app') || hit
  }
  const all = Array.from(scope.querySelectorAll(CONTAINER_SEL)).filter((x) => !x.parentElement?.closest(CONTAINER_SEL))
  return all[nth] ?? null
}

/**
 * 回合定稿后调用（不阻塞定稿）：本轮的 widget(app) 块等最多 20 秒，仍没捕获到文档的报一次（主进程标记为未能载入，不截图）。
 */
export function watchAppFrames(turnId: string, blocks: LzBlock[], root: () => Element | null): void {
  const apps = blocks.filter((b): b is Extract<LzBlock, { kind: 'widget' }> => b.kind === 'widget' && b.widget === 'app')
  if (!apps.length) return
  setTimeout(() => {
    const r = root()
    apps.forEach((b, i) => {
      const pid = (b.data as { placeholderId?: string } | null)?.placeholderId
      if (pid && capturedIds.has(pid)) return
      const el = containerById(r, pid, i)
      if (el && capturedEls.has(el)) return
      log('warn', `[组件] 定稿 20 秒后仍没拿到组件文档 ${pid || `#${i}`}`)
      up({ type: 'app_frame_miss', turnId, blockId: b.id, ...(pid ? { placeholderId: pid } : {}) })
    })
  }, MISS_WAIT_MS)
}

