import { runInNewContext } from 'vm'
import { describe, expect, it } from 'vitest'
import { CHROME_KEYS_ORDER, installChromeShim, installWindowMetrics } from '../envShim'
import { createStealth } from '../stealth'

/** 一个全新 realm，带最小的 performance / screen / 窗口尺寸（outer* 为可切换的原生 getter） */
function realm(opts: { chrome?: string } = {}): any {
  const g = runInNewContext(`
    var state = { outer: [1280, 985], screenXY: [800, 360] };
    var performance = {
      timeOrigin: 1700000000000,
      timing: { navigationStart: 1700000000000, requestStart: 1700000000050, responseStart: 1700000000120, domContentLoadedEventEnd: 1700000000400, loadEventEnd: 1700000000600 },
      now: function () { return 1234.5 },
      getEntriesByType: function (t) {
        if (t === 'navigation') return [{ type: 'navigate', nextHopProtocol: 'h3', domContentLoadedEventEnd: 400 }];
        if (t === 'paint') return [{ name: 'first-paint', startTime: 300 }];
        return [];
      }
    };
    var innerWidth = 1280, innerHeight = 900;
    var screen = { availWidth: 2880, availHeight: 1534, availLeft: 0, availTop: 86 };
    Object.defineProperty(this, 'outerWidth', { get: function () { return state.outer[0] }, set: function (v) {}, enumerable: true, configurable: true });
    Object.defineProperty(this, 'outerHeight', { get: function () { return state.outer[1] }, set: function (v) {}, enumerable: true, configurable: true });
    Object.defineProperty(this, 'screenX', { get: function () { return state.screenXY[0] }, set: function (v) {}, enumerable: true, configurable: true });
    Object.defineProperty(this, 'screenY', { get: function () { return state.screenXY[1] }, set: function (v) {}, enumerable: true, configurable: true });
    ${opts.chrome ?? ''}
    this;
  `)
  return g
}

describe('window.chrome 与真 Chrome 一致', () => {
  it('补 loadTimes / csi / app，键顺序、描述符、原生外观', () => {
    const w = realm()
    const st = createStealth(w)
    installChromeShim(w, st)
    expect(Object.keys(w.chrome)).toEqual([...CHROME_KEYS_ORDER])
    const d = Object.getOwnPropertyDescriptor(w, 'chrome')!
    // 以下均按真 Chrome 158 实测（fp/chrome2.json）
    expect([d.writable, d.enumerable, d.configurable]).toEqual([true, true, true])
    const ts = w.Function.prototype.toString
    expect(ts.call(w.chrome.csi)).toBe('function () { [native code] }')
    expect(ts.call(w.chrome.loadTimes)).toBe('function () { [native code] }')
    for (const f of [w.chrome.csi, w.chrome.loadTimes]) {
      expect(f.name).toBe('')
      expect(f.length).toBe(0)
      expect('prototype' in f).toBe(true)
      expect(() => new f()).not.toThrow()
    }
    expect(ts.call(w.chrome.app.getDetails)).toBe('function getDetails() { [native code] }')
    for (const f of [w.chrome.app.getDetails, w.chrome.app.getIsInstalled, w.chrome.app.installState, w.chrome.app.runningState]) {
      expect('prototype' in f).toBe(false)
      expect(f.length).toBe(0)
      expect(() => new f()).toThrow(TypeError)
    }
  })

  it('app 的值与报错文案', async () => {
    const w = realm()
    w.setTimeout = (fn: () => void) => fn()
    installChromeShim(w, createStealth(w))
    const a = w.chrome.app
    expect(Object.keys(a)).toEqual(['isInstalled', 'getDetails', 'getIsInstalled', 'installState', 'runningState', 'InstallState', 'RunningState'])
    expect(a.isInstalled).toBe(false)
    expect(a.InstallState).toEqual({ DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' })
    expect(a.RunningState).toEqual({ CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' })
    expect(a.getDetails()).toBeNull()
    expect(a.getIsInstalled()).toBe(false)
    expect(a.runningState()).toBe('cannot_run')
    expect(() => a.getDetails(1)).toThrow('Error in invocation of app.getDetails(): ')
    expect(a.installState()).toBeUndefined()
    let got = ''
    a.installState((s: string) => (got = s))
    expect(got).toBe('not_installed')
  })

  it('csi / loadTimes 来自本页真实计时，字段与顺序一致', () => {
    const w = realm()
    installChromeShim(w, createStealth(w))
    const c = w.chrome.csi()
    expect(Object.keys(c)).toEqual(['startE', 'onloadT', 'pageT', 'tran'])
    expect(c).toMatchObject({ startE: 1700000000000, onloadT: 1700000000400, pageT: 1234.5, tran: 15 })
    const l = w.chrome.loadTimes()
    expect(Object.keys(l)).toEqual([
      'requestTime',
      'startLoadTime',
      'commitLoadTime',
      'finishDocumentLoadTime',
      'finishLoadTime',
      'firstPaintTime',
      'firstPaintAfterLoadTime',
      'navigationType',
      'wasFetchedViaSpdy',
      'wasNpnNegotiated',
      'npnNegotiatedProtocol',
      'wasAlternateProtocolAvailable',
      'connectionInfo'
    ])
    expect(l).toMatchObject({ requestTime: 1700000000, startLoadTime: 1700000000, commitLoadTime: 1700000000.12, firstPaintTime: 1700000000.3, navigationType: 'Other', wasFetchedViaSpdy: true, npnNegotiatedProtocol: 'h3', connectionInfo: 'h3' })
  })

  it('页面已有的 window.chrome 保留身份，已有的项不覆盖', () => {
    const w = realm({ chrome: "Object.defineProperty(this, 'chrome', { value: { runtime: {}, app: { mine: 1 } }, writable: true, enumerable: true, configurable: false });" })
    const before = w.chrome
    installChromeShim(w, createStealth(w))
    expect(w.chrome).toBe(before)
    expect(w.chrome.app).toEqual({ mine: 1 })
    expect(Object.keys(w.chrome)).toEqual(['runtime', 'app', 'loadTimes', 'csi'])
  })
})

describe('outerWidth 等（视图摘下时）', () => {
  it('原生值自洽时原样返回；摘下（0×0）时沿用最近的原生值；从没自洽过时按 screen 推算', () => {
    const w = realm()
    const st = createStealth(w)
    installWindowMetrics(w, st)
    expect([w.outerWidth, w.outerHeight, w.screenX, w.screenY]).toEqual([1280, 985, 800, 360])
    w.state.outer = [0, 0]
    w.state.screenXY = [0, 0]
    expect([w.outerWidth, w.outerHeight, w.screenX, w.screenY]).toEqual([1280, 985, 800, 360])
    const d = Object.getOwnPropertyDescriptor(w, 'outerWidth')!
    expect(w.Function.prototype.toString.call(d.get)).toBe('function get outerWidth() { [native code] }')
    expect(typeof d.set).toBe('function')

    const w2 = realm()
    w2.state.outer = [0, 0]
    w2.state.screenXY = [0, 0]
    installWindowMetrics(w2, createStealth(w2))
    expect([w2.outerWidth, w2.outerHeight, w2.screenX, w2.screenY]).toEqual([1280, 985, 800, 360])
  })
})
