import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findPbCards } from '../geminiCards'
import { decodeWeatherView, findPbWeatherViews } from '../geminiWeatherView'

/** 2026-11-30 实测帧里截出的天气卡消息（卡片地址 + JSON + 显示数据），外面包了两层 */
const bytes = (): Uint8Array => new Uint8Array(Buffer.from(readFileSync(join(__dirname, 'fixtures/gemini-weather-view.b64'), 'utf8'), 'base64'))

describe('Gemini 天气卡显示数据（protobuf）', () => {
  it('按卡片序号找到显示数据并解出各字段', () => {
    const views = findPbWeatherViews(bytes())
    expect([...views.keys()]).toEqual([0])
    const v = views.get(0)!
    expect(v.location).toBe('日本 Hokkaido, 札幌市')
    expect(v.day).toBe('星期一')
    expect(v.tabs.map((t) => [t.id, t.label])).toEqual([
      [1, '温度'],
      [2, '降水概率'],
      [3, '风速']
    ])
    const [temp, precip, wind] = v.tabs
    expect(temp!.items).toHaveLength(23)
    expect(temp!.items[0]).toMatchObject({ time: '4 下午', value: ['5°', '41°'], precip: '0%' })
    expect(temp!.items[0]!.icon!.light).toContain('cloudy_light_64dp.png')
    expect(precip!.items[0]).toMatchObject({ time: '4 下午', value: ['0.00毫米', '0.00英寸'], precip: '0%' })
    expect(wind!.items[0]).toMatchObject({ time: '4 下午', value: ['11 km/h', '7 mi/h'], dir: '东南', deg: 135 })
    expect(v.current.find((c) => c.tab === 1)).toMatchObject({ value: ['6', '43'], text: '多云' })
    expect(v.current.find((c) => c.tab === 2)).toMatchObject({ value: ['3.05', '0.12'], text: '雨' })
    expect(v.current.find((c) => c.tab === 3)).toMatchObject({ value: ['13', '8'], text: '东南' })
    expect(v.summary).toEqual({ high: ['7', '45'], low: ['5', '41'], feels: ['3', '37'], precip: '70%' })
    expect(v.units.temp!.map((u) => u.label)).toEqual(['°C', '°F'])
    expect(v.units.wind!.map((u) => u.label)).toEqual(['公里/小时', '英里/小时'])
    expect(v.labels).toEqual(['当日总降雨量', '风向', '高点', '低点', '降水', '°'])
    expect(v.aria[0]).toBe('天气详情')
    expect(v.sourceTitle).toBe('weathernews')
    expect(v.sourceUrl).toMatch(/^https:\/\/weathernews\.jp\//)
  })

  it('findPbCards 把显示数据挂到对应卡片上（JSON 载荷照旧保留）', () => {
    const cards = findPbCards(bytes(), [0])
    expect(cards).toHaveLength(1)
    expect(cards[0]!.cardType).toBe('weather')
    expect(cards[0]!.payload).toBeTruthy()
    expect(cards[0]!.view?.tabs).toHaveLength(3)
  })

  it('不是显示数据的消息返回 null', () => {
    expect(decodeWeatherView(new Uint8Array([10, 3, 97, 98, 99]))).toBeNull()
    expect(decodeWeatherView(new Uint8Array([0xff, 0xff]))).toBeNull()
  })
})
