import { describe, expect, it } from 'vitest'
import { type ComponentInfo, componentVerdict, isOverlayLike } from '../dom'
import { SITES } from '../sites'

const base: ComponentInfo = { tag: 'x-card', role: null, position: 'static', transparent: false, visible: true, width: 400, height: 200, hasProse: false, hasLongProse: false, interactive: false, textLen: 50 }

describe('页面内组件识别', () => {
  it('Gemini weather-card：站点登记为组件，通用规则也识别（含标签页 / 单选、无正文结构）', () => {
    expect(SITES.gemini.widgets).toContain('weather-card')
    expect(componentVerdict({ ...base, tag: 'weather-card', interactive: true })).toBe(true)
  })

  it('含段落但带标签页 / 单选组的卡片也算组件；像整段回复的（有代码块 / 大标题 / 很长）不算', () => {
    expect(componentVerdict({ ...base, hasProse: true, interactive: true, textLen: 300 })).toBe(true)
    expect(componentVerdict({ ...base, hasProse: true, interactive: false })).toBe(false)
    expect(componentVerdict({ ...base, hasProse: true, interactive: true, hasLongProse: true })).toBe(false)
    expect(componentVerdict({ ...base, hasProse: true, interactive: true, textLen: 5000 })).toBe(false)
  })

  it('Gemini thinking-overlay：加入忽略，且通用浮层规则排除', () => {
    expect(SITES.gemini.ignore).toContain('thinking-overlay')
    expect(componentVerdict({ ...base, tag: 'thinking-overlay' })).toBe(false)
  })

  it('浮层：标签名含 overlay/tooltip/popover/snackbar、role=tooltip/status/dialog、position:fixed 都不算组件', () => {
    for (const tag of ['thinking-overlay', 'mat-tooltip-component', 'x-popover', 'mat-snack-bar-container', 'snackbar-host', 'app-toast']) expect(isOverlayLike({ tag })).toBe(true)
    expect(isOverlayLike({ tag: 'x-card', role: 'tooltip' })).toBe(true)
    expect(isOverlayLike({ tag: 'x-card', role: 'status' })).toBe(true)
    expect(isOverlayLike({ tag: 'x-card', position: 'fixed' })).toBe(true)
    expect(isOverlayLike({ tag: 'weather-card', position: 'relative' })).toBe(false)
    expect(componentVerdict({ ...base, position: 'fixed' })).toBe(false)
  })

  it('普通元素、站点直接下钻的元素、不可见 / 太小的不算', () => {
    expect(componentVerdict({ ...base, tag: 'div' })).toBe(false)
    expect(componentVerdict({ ...base, transparent: true })).toBe(false)
    expect(componentVerdict({ ...base, visible: false })).toBe(false)
    expect(componentVerdict({ ...base, width: 40 })).toBe(false)
  })
})
