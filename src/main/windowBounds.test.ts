import { describe, expect, it } from 'vitest'
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE, centerIn, fitToWorkArea, initialWindowBounds, parseSavedSize, shouldSaveSize } from './windowBounds'

// 两块 2880×1620 点的显示器，主显示器在左（工作区去掉菜单栏 25）
const primary = { x: 0, y: 25, width: 2880, height: 1595 }
const normal = { maximized: false, fullScreen: false, minimized: false }

describe('读入保存的窗口大小', () => {
  it('合法值取整；不合法返回 null', () => {
    expect(parseSavedSize({ width: 1664.4, height: 950.6 })).toEqual({ width: 1664, height: 951 })
    expect(parseSavedSize(null)).toBeNull()
    expect(parseSavedSize({})).toBeNull()
    expect(parseSavedSize({ width: '1600', height: 900 })).toBeNull()
    expect(parseSavedSize({ width: Number.NaN, height: 900 })).toBeNull()
    expect(parseSavedSize({ width: -5, height: 900 })).toBeNull()
  })
  it('小于最小尺寸时抬到 1080×680', () => {
    expect(parseSavedSize({ width: 800, height: 500 })).toEqual(MIN_WINDOW_SIZE)
  })
})

describe('启动时的窗口矩形', () => {
  it('没有保存：默认 1412×1008，在主显示器工作区居中', () => {
    const r = initialWindowBounds(null, primary)
    expect(r).toEqual({ width: 1412, height: 1008, x: 734, y: 25 + 294 })
    expect(DEFAULT_WINDOW_SIZE).toEqual({ width: 1412, height: 1008 })
  })
  it('有用户自定义：用用户的大小，仍居中（位置不保存）', () => {
    const r = initialWindowBounds({ width: 1664, height: 950, x: 3006, y: 264 }, primary)
    expect(r).toEqual({ width: 1664, height: 950, x: 608, y: 25 + 323 })
  })
  it('主显示器不在原点时坐标按工作区偏移', () => {
    const r = initialWindowBounds(null, { x: -1920, y: 0, width: 1920, height: 1055 })
    expect(r.x).toBe(-1920 + 254)
    expect(r.y).toBe(24)
  })
  it('超出工作区：按比例缩到放得下并居中', () => {
    const wa = { x: 0, y: 25, width: 1440, height: 875 }
    const r = initialWindowBounds(null, wa)
    // 比例 = min(1440/1412, 875/1008) = 0.868…
    expect(r.height).toBeLessThanOrEqual(875)
    expect(r.width).toBeLessThanOrEqual(1440)
    expect(r.width / r.height).toBeCloseTo(1412 / 1008, 2)
    expect(r).toEqual({ width: 1225, height: 875, x: 108, y: 25 })
  })
  it('缩小后不低于最小尺寸', () => {
    expect(fitToWorkArea({ width: 2000, height: 2000 }, { width: 1280, height: 700 })).toEqual({ width: 1080, height: 700 })
    expect(fitToWorkArea({ width: 1412, height: 1008 }, { width: 1000, height: 600 })).toEqual(MIN_WINDOW_SIZE)
  })
  it('放得下时不缩放', () => {
    expect(fitToWorkArea({ width: 1412, height: 1008 }, { width: 1412, height: 1008 })).toEqual({ width: 1412, height: 1008 })
  })
  it('窗口比工作区大时贴工作区左上角，不跑到屏幕外', () => {
    expect(centerIn({ width: 1080, height: 680 }, { x: 0, y: 25, width: 1000, height: 600 })).toEqual({ x: 0, y: 25 })
  })
})

describe('是否保存窗口大小', () => {
  it('普通窗口且大小变化才存', () => {
    expect(shouldSaveSize({ width: 1500, height: 1000 }, null, normal)).toBe(true)
    expect(shouldSaveSize({ width: 1500, height: 1000 }, { width: 1412, height: 1008 }, normal)).toBe(true)
    expect(shouldSaveSize({ width: 1412, height: 1008 }, { width: 1412, height: 1008 }, normal)).toBe(false)
  })
  it('最大化 / 全屏 / 最小化不存', () => {
    expect(shouldSaveSize({ width: 2880, height: 1595 }, null, { ...normal, maximized: true })).toBe(false)
    expect(shouldSaveSize({ width: 2880, height: 1620 }, null, { ...normal, fullScreen: true })).toBe(false)
    expect(shouldSaveSize({ width: 1500, height: 1000 }, null, { ...normal, minimized: true })).toBe(false)
  })
})
