/// <reference lib="dom" />
/**
 * 荔枝页面注入脚本入口（MAIN world，document-start）。
 * 由 worker preload 注入到每个网页 AI 账号页面：网络旁路采集（L1）、正文缺失时的 DOM 纯文本兜底、原生输入框发送自动化、状态信号。
 */
import type { CapDown } from '@shared/capture'
import { platformOf } from '../../../engine/core/decode'
import { isGenerating, newChat, openThread, pageModel, sendMessage, stopGenerating, findInput } from './automation'
import { blobToDataUrl, log, nativeFetch, onDown, up } from './bridge'
import { installAppFrameCapture } from './frames'
import { installNetHooks } from './net'
import { startSignals } from './signals'
import { qsa, SITES } from './sites'
import { threadPath } from '../../../shared/thread'
import { TurnController } from './turn'
import { ensureUaData } from './uaData'
import { installEnvShim } from './envShim'

/* ------------------------------------------------------------------ open_thread 前后地址日志（只记地址，不记内容） */

const OPEN_KEY = 'x-nav-ot'

/** 跳转前记下目标（整页跳转后脚本会重新注入，到新页面再报落地地址） */
function rememberOpenThread(url: string): void {
  try {
    sessionStorage.setItem(OPEN_KEY, JSON.stringify({ to: threadPath(url), at: Date.now() }))
  } catch {
    /* ignore */
  }
}

/** 落地后 1 / 4 / 10 秒各记一次地址（Gemini 等可能在加载后又被重定向到新对话） */
function watchLanding(target: string): void {
  let last = ''
  for (const ms of [1000, 4000, 10_000]) {
    setTimeout(() => {
      const now = threadPath(location.href)
      if (now === last) return
      last = now
      log('info', `[地址] open_thread 后（${ms / 1000} 秒）：${now}${now === target ? '' : `，与目标 ${target} 不一致`}`)
    }, ms)
  }
}

function reportOpenThreadLanding(): void {
  try {
    const raw = sessionStorage.getItem(OPEN_KEY)
    if (!raw) return
    sessionStorage.removeItem(OPEN_KEY)
    const j = JSON.parse(raw) as { to?: string; at?: number }
    if (!j.to || !j.at || Date.now() - j.at > 60_000) return
    watchLanding(j.to)
  } catch {
    /* ignore */
  }
}

declare const __LIZHI_INJECT_VERSION__: string

function main(): void {
  // 不在 window 上留任何标记：preload 每个文档只注入一次
  if (window.top !== window) return // 只在顶层页面工作
  // 最先：window.chrome（app / csi / loadTimes）、视图摘下时的窗口尺寸、同源 iframe 子 realm 与真 Chrome 一致（FIXPLAN #38）
  try {
    installEnvShim()
  } catch {
    /* ignore */
  }
  // userAgentData 与 UA / 请求头一致（通常已由主进程原生设置，这里只做兜底）
  try {
    ensureUaData()
  } catch {
    /* ignore */
  }
  const platform = platformOf(location.hostname)
  const version = typeof __LIZHI_INJECT_VERSION__ === 'string' ? __LIZHI_INJECT_VERSION__ : 'dev'
  if (!platform) {
    // 登录跳转页（accounts.google.com 等）：只报告位置
    up({ type: 'hello', platform: null, url: location.href, version })
    return
  }
  const site = SITES[platform]
  const turns = new TurnController(platform, site)
  // 沙盒组件文档捕获：要赶在页面创建组件 iframe 之前装好（document-start）
  try {
    installAppFrameCapture({ hosts: site.appFrameHosts ?? [], replySel: site.assistant, turnId: () => (turns.active ?? turns.last)?.id })
  } catch (e) {
    log('warn', `组件捕获安装失败：${String((e as Error)?.message || e)}`)
  }
  installNetHooks(platform, turns)
  reportOpenThreadLanding()

  const reply = (reqId: string, ok: boolean, result?: unknown, error?: string): void => up({ type: 'reply', reqId, ok, ...(result !== undefined ? { result } : {}), ...(error ? { error } : {}) })
  let sending = false

  onDown((m: CapDown) => {
    switch (m.type) {
      case 'send': {
        if (sending) return reply(m.reqId, false, undefined, '页面正在发送上一条消息')
        sending = true
        turns.markSend()
        void sendMessage(site, m.text, m.files ?? [], m.options, () => turns.netSeenSinceSend())
          .then(() => {
            turns.armDomFallback()
            reply(m.reqId, true, { url: location.href })
          })
          .catch((e: unknown) => reply(m.reqId, false, undefined, String((e as Error)?.message || e)))
          .finally(() => {
            sending = false
          })
        return
      }
      case 'stop':
        void stopGenerating(site).then((ok) => {
          reply(m.reqId, true, { clicked: ok })
          const t = turns.active
          if (t) setTimeout(() => turns.finalizeById(t.id), 1500)
        })
        return
      case 'new_chat':
        void newChat(site)
          .then((r) => reply(m.reqId, true, r))
          .catch((e: unknown) => reply(m.reqId, false, undefined, String((e as Error)?.message || e)))
        return
      case 'open_thread':
        try {
          const before = threadPath(location.href)
          const r = openThread(m.url)
          log('info', `[地址] open_thread 前：${before}，目标：${threadPath(m.url)}，${r.navigating ? '跳转中' : '已在该线程'}`)
          if (r.navigating) rememberOpenThread(m.url)
          else watchLanding(threadPath(m.url))
          reply(m.reqId, true, r)
        } catch (e) {
          reply(m.reqId, false, undefined, String((e as Error)?.message || e))
        }
        if (platform === 'claude') setTimeout(() => void turns.hydrate(), 3000)
        return
      case 'reload_page':
        reply(m.reqId, true)
        setTimeout(() => location.reload(), 50)
        return
      case 'probe':
        reply(m.reqId, true, {
          platform,
          url: location.href,
          ready: document.readyState !== 'loading' && !!findInput(site),
          generating: isGenerating(site),
          // Gemini：回复的网络流早已结束、页面却一直显示「停止回答」（图表组件在后台窗口里渲染不完时会这样），视为卡住
          stale: platform === 'gemini' && isGenerating(site) && turns.idleFor() > 15_000,
          model: pageModel(site),
          version
        })
        return
      case 'finalize':
        turns.finalizeById(m.turnId)
        reply(m.reqId, true)
        return
      case 'fetch_asset':
        void fetchAsset(m.url)
          .then((dataUrl) => reply(m.reqId, !!dataUrl, dataUrl ? { dataUrl } : undefined, dataUrl ? undefined : '页面内也无法获取该资源'))
          .catch((e: unknown) => reply(m.reqId, false, undefined, String((e as Error)?.message || e)))
        return
      case 'host_reply':
        return // bridge 处理
    }
  })

  const hello = (): void => up({ type: 'hello', platform, url: location.href, version })
  hello()
  // SPA 路由变化也报告一次
  let lastHref = location.href
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href
      hello()
    }
  }, 1000)
  const start = (): void => {
    startSignals(platform, site, () => undefined)
    if (platform === 'claude') void turns.hydrate()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
  log('info', `注入完成 ${platform} v${version}`)
}

/** 页面内取资源：带凭据 fetch → 已渲染的 <img> 画到 canvas */
async function fetchAsset(url: string): Promise<string | null> {
  try {
    const r = await nativeFetch(url, { credentials: 'include' })
    if (r.ok) return await blobToDataUrl(await r.blob())
  } catch {
    /* 跨域 */
  }
  const img = qsa('img').find((i) => (i as HTMLImageElement).currentSrc === url || i.getAttribute('src') === url) as HTMLImageElement | undefined
  if (img && img.naturalWidth) {
    try {
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      c.getContext('2d')!.drawImage(img, 0, 0)
      return c.toDataURL('image/png')
    } catch {
      /* 被污染 */
    }
  }
  return null
}

try {
  main()
} catch (e) {
  try {
    log('error', `注入失败：${String((e as Error)?.message || e)}`)
  } catch {
    /* ignore */
  }
}
