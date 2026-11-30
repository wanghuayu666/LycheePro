import { describe, expect, it } from 'vitest'
import { findTemplate } from '../../../../engine/templates'
import { widgetRoute } from '../widgetRoute'

const none = (): boolean => false

describe('WidgetHost 分路（唯一组件入口）', () => {
  it('网页给了组件代码 → 沙盒原样运行（任意平台）', () => {
    expect(widgetRoute({ platform: 'gemini', widget: 'app' }, none)).toBe('sandbox')
    expect(widgetRoute({ platform: 'chatgpt', widget: 'app' }, () => true)).toBe('sandbox')
  })
  it('注册了平台模板 → 模板 + 数据（优先于重画）', () => {
    expect(widgetRoute({ platform: 'gemini', widget: 'card' }, (k) => k === 'gemini/card')).toBe('template')
    expect(widgetRoute({ platform: 'claude', widget: 'weather' }, (k) => k === 'claude/weather')).toBe('template')
  })
  it('过渡期重画组件', () => {
    expect(widgetRoute({ platform: 'chatgpt', widget: 'genui' }, none)).toBe('rebuilt')
    expect(widgetRoute({ platform: 'claude', widget: 'weather' }, none)).toBe('rebuilt')
    expect(widgetRoute({ platform: 'claude', widget: 'chart' }, none)).toBe('rebuilt')
  })
  it('未知组件 → 原始数据卡', () => {
    expect(widgetRoute({ platform: 'gemini', widget: 'card' }, none)).toBe('raw')
    expect(widgetRoute({ platform: 'grok', widget: 'whatever' }, none)).toBe('raw')
  })
  it('采集模板按节点认：Gemini 天气卡 / Claude 天气与图表走模板，Gemini 其它卡片走原始数据卡', () => {
    const byTpl = (b: { platform: 'gemini' | 'claude'; widget: string; data: unknown }): string => widgetRoute(b, () => !!findTemplate(b))
    expect(byTpl({ platform: 'gemini', widget: 'card', data: { cardType: 'weather', index: 0 } })).toBe('template')
    expect(byTpl({ platform: 'gemini', widget: 'card', data: { cardType: 'unknown', index: 0 } })).toBe('raw')
    expect(byTpl({ platform: 'claude', widget: 'weather', data: {} })).toBe('template')
    expect(byTpl({ platform: 'claude', widget: 'chart', data: {} })).toBe('template')
    expect(byTpl({ platform: 'gemini', widget: 'app', data: {} })).toBe('sandbox')
  })
})
