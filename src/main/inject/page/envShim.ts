/// <reference lib="dom" />
/**
 * 页面环境与真 Chrome 一致（FIXPLAN #38 指纹）：
 *  1. window.chrome 补 app / csi / loadTimes（Electron 没有；真 Chrome 在没有扩展的普通网页上就是这三项，没有 runtime）。
 *     形状按真 Chrome 158 实测（work/lizhi-pro/fp/chrome2.json）：window.chrome 描述符可写可枚举可配置；
 *     app 的方法是原生外观（toString「function getDetails() { [native code] }」、无 prototype、不可 new、length 0）、
 *     多余参数报「Error in invocation of app.getDetails(): 」，installState() 不带回调不报错；
 *     csi / loadTimes 是匿名普通函数（toString「function () { [native code] }」、name 为空、有 prototype、可 new）；
 *     返回值字段与顺序一致，数据来自本页真实的 performance 计时（不编造）。页面自己已经有的项不覆盖。
 *  2. outerWidth / outerHeight / screenX / screenY / screenLeft / screenTop：视图空闲摘下时 Electron 给 0，
 *     这时返回与 innerWidth / innerHeight 和 screen 一致的值（与挂在停车窗口时的原生值同一公式，并优先用最近一次的原生值）；
 *     原生值自洽时原样返回。
 *  3. 同源子 iframe（含 about:blank / srcdoc）：页面取 contentWindow 时给子 realm 装上同样的 toString 伪装与 window.chrome，
 *     避免「顶层有 chrome.app、iframe 里没有」或跨 realm toString 露出源码这类差异。
 * 所有改写都走 stealth（Proxy 包原生 getter / 登记原生外观），不在 window 上留任何新全局。
 */
import { nativeWindowOk, plausibleWindow, type WinMetrics } from '../../../shared/humanize'
import { createStealth, filterStack, stealth, type Stealth } from './stealth'

type Win = Window & typeof globalThis

/** 真 Chrome 普通网页上 Object.keys(window.chrome) 的顺序 */
export const CHROME_KEYS_ORDER = ['loadTimes', 'csi', 'app'] as const

function typeError(win: Win, msg: string): Error {
  const e = new win.TypeError(msg)
  try {
    if (typeof e.stack === 'string') e.stack = filterStack(e.stack)
  } catch {
    /* ignore */
  }
  return e
}

/** 秒（浮点，与 chrome.loadTimes 一致） */
const sec = (ms: number): number => (ms > 0 ? ms / 1000 : 0)

function navEntry(win: Win): PerformanceNavigationTiming | undefined {
  try {
    return win.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  } catch {
    return undefined
  }
}

function makeApp(win: Win, st: Stealth): Record<string, unknown> {
  const InstallState = { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }
  const RunningState = { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
  // 方法简写：name 正确、无 prototype、不可 new（与原生绑定函数一致）；rest 参数让 length 为 0
  const fns = {
    getDetails(...args: unknown[]): null {
      if (args.length) throw typeError(win, 'Error in invocation of app.getDetails(): ')
      return null
    },
    getIsInstalled(...args: unknown[]): boolean {
      if (args.length) throw typeError(win, 'Error in invocation of app.getIsInstalled(): ')
      return false
    },
    installState(...args: unknown[]): void {
      const cb = args[0]
      // 真 Chrome：不带回调调用直接返回 undefined（实测不报错）
      if (typeof cb !== 'function') return
      win.setTimeout(() => {
        try {
          ;(cb as (s: string) => void)('not_installed')
        } catch {
          /* 页面回调出错不影响 */
        }
      }, 0)
    },
    runningState(...args: unknown[]): string {
      if (args.length) throw typeError(win, 'Error in invocation of app.runningState(): ')
      return 'cannot_run'
    }
  }
  for (const [k, f] of Object.entries(fns)) st.mask(f, k)
  // 键顺序与真 Chrome 一致
  return { isInstalled: false, getDetails: fns.getDetails, getIsInstalled: fns.getIsInstalled, installState: fns.installState, runningState: fns.runningState, InstallState, RunningState }
}

function makeTimingFns(win: Win, st: Stealth): { csi: () => unknown; loadTimes: () => unknown } {
  // 真 Chrome 的 csi / loadTimes 是匿名普通函数（name 为空、有 prototype、可 new）：放在数组里取，避免名字推断
  const list = [
    function (): unknown {
      const t = win.performance.timing
      const nav = navEntry(win)
      const start = t.navigationStart || win.performance.timeOrigin
      return {
        startE: start,
        onloadT: t.domContentLoadedEventEnd || (nav ? Math.round(win.performance.timeOrigin + nav.domContentLoadedEventEnd) : 0),
        pageT: win.performance.now(),
        tran: 15
      }
    },
    function (): unknown {
      const t = win.performance.timing
      const nav = navEntry(win)
      let firstPaint = 0
      try {
        const fp = win.performance.getEntriesByType('paint').find((e) => e.name === 'first-paint')
        if (fp) firstPaint = sec(win.performance.timeOrigin + fp.startTime)
      } catch {
        /* ignore */
      }
      const proto = nav?.nextHopProtocol || ''
      const spdy = /^(h2|h3|hq|quic)/i.test(proto)
      const type = nav?.type
      return {
        // 真 Chrome 实测 requestTime 与 startLoadTime 相同（都是导航开始）
        requestTime: sec(t.navigationStart),
        startLoadTime: sec(t.navigationStart),
        commitLoadTime: sec(t.responseStart),
        finishDocumentLoadTime: sec(t.domContentLoadedEventEnd),
        finishLoadTime: sec(t.loadEventEnd),
        firstPaintTime: firstPaint,
        firstPaintAfterLoadTime: 0,
        navigationType: type === 'reload' ? 'Reload' : type === 'back_forward' ? 'BackForward' : 'Other',
        wasFetchedViaSpdy: spdy,
        wasNpnNegotiated: spdy,
        npnNegotiatedProtocol: spdy ? proto : 'unknown',
        wasAlternateProtocolAvailable: false,
        connectionInfo: proto || 'http/1.1'
      }
    }
  ]
  const csi = list[0]!
  const loadTimes = list[1]!
  st.mask(csi, '')
  st.mask(loadTimes, '')
  return { csi, loadTimes }
}

/** 给一个 realm 补 window.chrome 的 app / csi / loadTimes（已有的不动） */
export function installChromeShim(win: Win, st: Stealth): void {
  let c = (win as unknown as { chrome?: Record<string, unknown> }).chrome
  if (c && typeof c === 'object' && c['app'] && c['csi'] && c['loadTimes']) return
  if (!c || typeof c !== 'object') {
    c = {}
    try {
      Object.defineProperty(win, 'chrome', { value: c, writable: true, enumerable: true, configurable: true })
    } catch {
      return
    }
  }
  const timing = makeTimingFns(win, st)
  const parts: Record<(typeof CHROME_KEYS_ORDER)[number], () => unknown> = {
    loadTimes: () => timing.loadTimes,
    csi: () => timing.csi,
    app: () => makeApp(win, st)
  }
  for (const k of CHROME_KEYS_ORDER) {
    if (k in c) continue
    try {
      Object.defineProperty(c, k, { value: parts[k](), writable: true, enumerable: true, configurable: true })
    } catch {
      /* 冻结对象 */
    }
  }
}

/* ------------------------------------------------------------------ 窗口尺寸 */

export function installWindowMetrics(win: Win, st: Stealth): void {
  let lastGood: WinMetrics | null = null
  const read = (get: () => unknown): number => Number(get()) || 0
  const natives: Partial<Record<keyof WinMetrics, () => number>> = {}
  const current = (): WinMetrics => {
    const inner = { w: win.innerWidth, h: win.innerHeight }
    const nat: WinMetrics = {
      outerWidth: natives.outerWidth?.() ?? 0,
      outerHeight: natives.outerHeight?.() ?? 0,
      screenX: natives.screenX?.() ?? 0,
      screenY: natives.screenY?.() ?? 0
    }
    if (nativeWindowOk(nat, inner)) {
      lastGood = nat
      return nat
    }
    // 摘下时：优先沿用最近一次挂在窗口上时的原生值（内层尺寸没变时），否则按 screen 推算
    if (lastGood && lastGood.outerWidth >= inner.w && lastGood.outerHeight >= inner.h) return lastGood
    const s = win.screen as Screen & { availLeft?: number; availTop?: number }
    return plausibleWindow(inner, { availWidth: s.availWidth, availHeight: s.availHeight, availLeft: s.availLeft ?? 0, availTop: s.availTop ?? 0 })
  }
  const map: [string, keyof WinMetrics][] = [
    ['outerWidth', 'outerWidth'],
    ['outerHeight', 'outerHeight'],
    ['screenX', 'screenX'],
    ['screenY', 'screenY'],
    ['screenLeft', 'screenX'],
    ['screenTop', 'screenY']
  ]
  for (const [prop, field] of map) {
    const owner = Object.getOwnPropertyDescriptor(win, prop)?.get ? win : Object.getOwnPropertyDescriptor(Object.getPrototypeOf(win), prop)?.get ? Object.getPrototypeOf(win) : null
    if (!owner) continue
    st.hookGetter(owner, prop, (origGet) => {
      if (prop === field && !natives[field]) natives[field] = () => read(origGet)
      if (!natives[field]) return origGet()
      return current()[field]
    })
  }
  // 先读一次原生 getter（各自登记读取函数），之后任何一个属性都能算出整体
  for (const [prop] of map) {
    try {
      void (win as unknown as Record<string, unknown>)[prop]
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ 同源子 iframe */

const patchedRealms = new WeakSet<object>()

/** 同源子 realm：装 toString 伪装（共用原生外观登记表）+ window.chrome */
export function patchChildRealm(child: Window | null): void {
  if (!child) return
  try {
    const w = child as Win
    // 跨域窗口读 Function 会抛错 → 跳过
    const F = w.Function
    if (!F || patchedRealms.has(F)) return
    patchedRealms.add(F)
    const st = createStealth({ Function: F, Reflect: w.Reflect, Proxy: w.Proxy, WeakMap: w.WeakMap })
    installChromeShim(w, st)
  } catch {
    /* 跨域 / 已销毁 */
  }
}

/** 顶层：装 chrome、窗口尺寸，并在页面取同源 iframe 的 contentWindow / contentDocument 时补子 realm */
export function installEnvShim(): void {
  const st = stealth()
  const win = window as Win
  patchedRealms.add(win.Function)
  try {
    installChromeShim(win, st)
  } catch {
    /* ignore */
  }
  try {
    installWindowMetrics(win, st)
  } catch {
    /* ignore */
  }
  try {
    const proto = HTMLIFrameElement.prototype
    st.hookGetter(proto, 'contentWindow', (origGet) => {
      const w = origGet() as Window | null
      patchChildRealm(w)
      return w
    })
    st.hookGetter(proto, 'contentDocument', (origGet) => {
      const d = origGet() as Document | null
      if (d) patchChildRealm(d.defaultView)
      return d
    })
  } catch {
    /* ignore */
  }
}
