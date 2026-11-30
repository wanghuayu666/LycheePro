import { describe, expect, it } from 'vitest'
import pbB64 from '../../../main/inject/parsers/__tests__/fixtures/gemini-weather-view.b64?raw'
import { findPbWeatherViews } from '../../../main/inject/parsers/geminiWeatherView'
import { claudeChartView } from '../claude/chart'
import { claudeWeatherView, stripGeometry } from '../claude/weather'
import { geminiWeatherView, precipIcon, toCelsius, viewFromPayload, windSpeeds, zhHour } from '../gemini/weather'
import { findTemplate, listTemplates, renderTemplate } from '../index'

import claudeChartFx from './fixtures/claude-chart.json'
import claudeWeatherFx from './fixtures/claude-weather.json'
import geminiPayloadFx from './fixtures/gemini-weather-payload.json'

const FX: Record<string, unknown> = { 'claude-chart.json': claudeChartFx, 'claude-weather.json': claudeWeatherFx, 'gemini-weather-payload.json': geminiPayloadFx }
const fx = (name: string): unknown => FX[name]
/** base64 → 字节（不用 Node 的 Buffer，渲染侧 tsconfig 也能检查） */
const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))
const light = { dark: false }

describe('模板注册与路由', () => {
  it('内置模板都已注册', () => {
    expect(listTemplates()).toEqual(expect.arrayContaining(['gemini/weather', 'claude/weather', 'claude/chart']))
  })
  it('Gemini 卡片按 cardType 认出天气模板，其它卡片 / 组件代码不命中', () => {
    expect(findTemplate({ platform: 'gemini', widget: 'card', data: { cardType: 'weather', index: 0 } })?.id).toBe('gemini/weather')
    expect(findTemplate({ platform: 'gemini', widget: 'card', data: { cardType: 'unknown', index: 0 } })).toBeUndefined()
    expect(findTemplate({ platform: 'gemini', widget: 'app', data: {} })).toBeUndefined()
  })
  it('Claude 天气 / 图表', () => {
    expect(findTemplate({ platform: 'claude', widget: 'weather', data: {} })?.id).toBe('claude/weather')
    expect(findTemplate({ platform: 'claude', widget: 'chart', data: {} })?.id).toBe('claude/chart')
    expect(findTemplate({ platform: 'chatgpt', widget: 'genui', data: {} })).toBeUndefined()
  })
})

describe('gemini/weather 绑定', () => {
  const tpl = findTemplate({ platform: 'gemini', widget: 'card', data: { cardType: 'weather' } })!
  const pbView = (): unknown => {
    return findPbWeatherViews(b64(pbB64)).get(0)
  }
  it('换算与本地化', () => {
    expect(Math.round(toCelsius('43°F')!)).toBe(6)
    expect(toCelsius('6°C')).toBe(6)
    expect(windSpeeds('7 mph')!.map(Math.round)).toEqual([11, 7])
    expect(zhHour('Mon, Nov 30, 2026, 21:00 (today, in 4 hours)')).toBe('9 下午')
    expect(zhHour('Tue, Dec 1, 2026, 00:00')).toBe('12 上午')
    expect(zhHour('12:00')).toBe('12 下午')
    expect(precipIcon('90%')).toMatch(/Range_90\.png$/)
    expect(precipIcon('1%')).toMatch(/Range_0\.png$/)
  })
  it('只有 JSON 载荷：°F 换成 °C，跳过已过去的小时，时间 zh-CN', () => {
    const payload = fx('gemini-weather-payload.json')
    const v = viewFromPayload(payload)!
    expect(v.location).toBe('日本 Hokkaido, 札幌市')
    expect(v.day).toBe('星期一')
    expect(v.tabs[0]!.items[0]!.time).toBe('5 下午')
    const vm = geminiWeatherView({ cardType: 'weather', payload }, {}, light)!
    expect(vm.cur.value).toBe('6')
    expect(vm.cur.text).toBe('晴朗')
    expect(vm.summary).toEqual(['高点: 7', '低点: 5', '降水: 60%'])
    expect(vm.items.map((i) => i.time)).toEqual(['5 下午', '6 下午', '7 下午', '8 下午', '9 下午', '10 下午', '11 下午'])
    expect(vm.items.map((i) => i.value)).toEqual(['5°', '5°', '7°', '7°', '7°', '7°', '7°'])
    expect(vm.items[4]!.precip).toBe('90%')
    const html = renderTemplate(tpl.html, vm)
    expect(html).toContain('<weather-card')
    expect(html).toContain('9 下午')
    expect(html).toMatch(/class="unit-button celsius gds-title-l active"/)
    expect(html).toContain('href="https://weathernews.jp/onebox/43.06/141.35"')
  })
  it('华氏 / 风速 / 降水标签（JSON 载荷）', () => {
    const payload = fx('gemini-weather-payload.json')
    const f = geminiWeatherView({ cardType: 'weather', payload }, { unit1: 2 }, light)!
    expect(f.cur.value).toBe('43')
    expect(f.items[0]!.value).toBe('41°')
    expect(f.summary[0]).toBe('高点: 45')
    const w = geminiWeatherView({ cardType: 'weather', payload }, { tab: 3 }, light)!
    expect(w.cur.cls).toBe('current-wind')
    expect(w.cur.value).toBe('11')
    expect(w.cur.text).toBe('风向 东南')
    expect(w.items[0]).toMatchObject({ dir: '南', value: '6 km/h', arrowStyle: 'transform: rotate(180deg) scale(-1, -1);' })
    const wm = geminiWeatherView({ cardType: 'weather', payload }, { tab: 3, unit3: 2 }, light)!
    expect(wm.items[0]!.value).toBe('4 mi/h')
    const p = geminiWeatherView({ cardType: 'weather', payload }, { tab: 2 }, light)!
    expect(p.cur.text).toBe('当日总降雨量')
    expect(p.cur.value).toBe('—')
    const html = renderTemplate(tpl.html, p)
    expect(html).toContain('precip-icon-container')
    expect(html).toMatch(/aria-selected="true"[^>]*data-lz-arg="2"/)
  })
  it('有流里的显示数据时逐项照用（与网页一致）', () => {
    const view = pbView()
    const vm = geminiWeatherView({ cardType: 'weather', view }, {}, light)!
    expect(vm.day).toBe('星期一')
    expect(vm.cur.value).toBe('6')
    expect(vm.cur.icon).toBe('https://www.gstatic.com/weather/conditions/v4/png/cloudy_light_128dp.png')
    expect(vm.summary).toEqual(['高点: 7', '低点: 5', '降水: 70%'])
    expect(vm.items).toHaveLength(23)
    expect(vm.items[0]).toMatchObject({ time: '4 下午', value: '5°', precip: '0%' })
    const p = geminiWeatherView({ cardType: 'weather', view }, { tab: 2, unit2: 2 }, light)!
    expect(p.cur.value).toBe('0.12')
    expect(p.items[0]!.value).toBe('0.00英寸')
    const w = geminiWeatherView({ cardType: 'weather', view }, { tab: 3 }, { dark: true })!
    expect(w.cur.value).toBe('13')
    expect(w.items[0]).toMatchObject({ dir: '东南', value: '11 km/h', arrow: expect.stringContaining('arrow_dark.svg') })
    expect(w.cur.unitAct).toBe('unit3')
  })
  it('没有数据时返回 null（走占位 / 原始数据卡）', () => {
    expect(geminiWeatherView({ cardType: 'weather' }, {}, light)).toBeNull()
    expect(geminiWeatherView(null, {}, light)).toBeNull()
  })
})

describe('claude/weather 绑定', () => {
  it('底部曲线与标注位置复算网页结果', () => {
    const g = stripGeometry([54, 70, 61, 64, 61, 63, 63, 64])
    expect(g.line).toBe('M-8 34H0.5C1 34 1 0 1.5 0C2 0 2 19.125 2.5 19.125C3 19.125 3 12.75 3.5 12.75C4 12.75 4 19.125 4.5 19.125C5 19.125 5 14.875 5.5 14.875C6 14.875 6 14.875 6.5 14.875C7 14.875 7 12.75 7.5 12.75H16')
    expect(g.area).toBe(`${g.line}V38H-8Z`)
    expect(g.pts).toEqual([21, 0, 13.5625, 12.75, 19.125, 14.875, 14.875, 12.75])
  })
  it('数据 → 显示值', () => {
    const vm = claudeWeatherView(fx('claude-weather.json'), {}, light)!
    expect(vm.location).toBe('东京')
    expect(vm.temp).toBe('57°')
    expect(vm.condition).toBe('Clear')
    expect(vm.grids[0]!.days.map((d) => d.dow)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Mon'])
    expect(vm.grids[0]!.days.map((d) => d.high)).toEqual(['54°', '70°', '61°', '64°', '61°', '63°', '63°', '64°'])
    expect(vm.grids[1]!.n).toBe(7)
    expect(vm.stripVars).toContain('#05080f')
  })
  it('还没有工具结果时返回 null', () => {
    expect(claudeWeatherView({ input: { location_name: '东京' } }, {}, light)).toBeNull()
  })
})

describe('claude/chart 绑定', () => {
  const data = fx('claude-chart.json')
  it('几何与网页一致（卡宽 736）', () => {
    const vm = claudeChartView(data, { mode: 'chart' }, { dark: false, width: 736 })!
    expect(vm.width).toBe(704)
    expect(vm.left).toBe(23)
    expect(vm.plotW).toBe(681)
    expect(vm.ticks.map((t) => t.label)).toEqual(['0', '5', '10', '15', '20'])
    expect(vm.ticks[4]!.y).toBeCloseTo(19.3379, 3)
    expect(vm.cats.map((c) => c.x)).toEqual([113.5, 340.5, 567.5])
    expect(vm.bars[0]!.d).toBe('M92.5,13.9048a4,4 0 0 1 4,-4h12a4,4 0 0 1 4,4v194.0952h-20Z')
    expect(vm.bars).toHaveLength(6)
    expect(vm.tip).toBeNull()
    expect(vm.series.map((s) => s.name)).toEqual(['最高温', '最低温'])
  })
  it('悬停：整带高亮 + 数值浮层；表格模式', () => {
    const vm = claudeChartView(data, { mode: 'chart', hover: 0 }, { dark: false, width: 736 })!
    expect(vm.hover).toEqual({ x: 80.5, w: 66 })
    expect(vm.tip!.label).toBe('12/1 周二')
    expect(vm.tip!.rows.map((r) => [r.value, r.name])).toEqual([
      ['21', '最高温'],
      ['7', '最低温']
    ])
    const t = claudeChartView(data, { mode: 'table', hover: 0 }, { dark: false, width: 736 })!
    expect(t.isTable).toBe(true)
    expect(t.tip).toBeNull()
    expect(t.rows[1]).toEqual({ label: '12/2 周三', values: ['16', '10'] })
    const tpl = findTemplate({ platform: 'claude', widget: 'chart', data })!
    const html = renderTemplate(tpl.html, t)
    expect(html).toContain('<table data-cds="Table"')
    expect(html).toContain('<bdi>16</bdi>')
    expect(html).toMatch(/aria-label="Table"[^>]*data-checked=""/)
  })
  it('不支持的样式返回 null（回到重画组件）', () => {
    expect(claudeChartView({ input: { style: 'pie', x_axis: { data: ['a'] }, series: [{ name: 'x', values: [1] }] } }, {}, light)).toBeNull()
  })
})

describe('模板资产体积', () => {
  it('每个模板裁剪后的样式 < 40KB，骨架能编译', () => {
    for (const b of [
      { platform: 'gemini', widget: 'card', data: { cardType: 'weather' } },
      { platform: 'claude', widget: 'weather', data: {} },
      { platform: 'claude', widget: 'chart', data: {} }
    ]) {
      const tpl = findTemplate(b)!
      expect(new TextEncoder().encode(tpl.css).length).toBeLessThan(40 * 1024)
      expect(() => renderTemplate(tpl.html, {})).not.toThrow()
    }
  })
})
