import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { GeminiCardData, LzBlock } from '@shared/types'
import { applyDeltas } from '../../../capture/apply'
import { geminiChannelUpdate, GeminiParser } from '../gemini'
import { classifyCard, findPbCards, splitCardSegments } from '../geminiCards'
import { md } from './helpers'

/** 脱敏合成的天气卡 JSON（字段名按实测） */
const WEATHER = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'gemini-weather-card.json'), 'utf8')) as Record<string, unknown>
delete WEATHER['_note']

/* 极简 protobuf 编码（只用于构造测试数据） */
function varint(n: number): number[] {
  const out: number[] = []
  while (n > 127) {
    out.push((n & 0x7f) | 0x80)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return out
}
type F = [number, number | string | number[]]
function msg(fields: F[]): number[] {
  const out: number[] = []
  for (const [f, v] of fields) {
    if (typeof v === 'number') out.push(...varint(f * 8), ...varint(v))
    else {
      const b = typeof v === 'string' ? Array.from(new TextEncoder().encode(v)) : v
      out.push(...varint(f * 8 + 2), ...varint(b.length), ...b)
    }
  }
  return out
}
function b64(bytes: number[]): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.slice(i, i + 4096))
  return btoa(s)
}
const CARD0 = 'http://googleusercontent.com/card_content/0'

/**
 * 一帧（全量）。cards：放进回复 .9 下的卡片子消息（占位地址 + 标题 + JSON，模拟「同一子消息里」）；
 * loose：不带占位、直接挂在候选 .20 下的 JSON（模拟只能靠类型认出的载荷）。
 */
function frame(text: string, opts: { done?: boolean; cards?: { url: string; title?: string; json: unknown }[]; loose?: unknown[] } = {}): string {
  const candFields: F[] = [[1, 'rc_1'], [2, msg([[1, text]])]]
  for (const j of opts.loose ?? []) candFields.push([20, msg([[3, JSON.stringify(j)]])])
  const cand = msg(candFields)
  const respFields: F[] = [[2, msg([[1, 'c_abc'], [2, 'r_1']])], [5, cand]]
  for (const c of opts.cards ?? []) {
    const f: F[] = [[1, c.url]]
    if (c.title) f.push([2, c.title])
    f.push([5, msg([[1, JSON.stringify(c.json)]])])
    respFields.push([9, msg([[1, msg(f)]])])
  }
  const resp = msg(respFields)
  const env = msg([[1, opts.done ? 1 : 0], [2, msg([[1, 'r_1']])], [4, msg([[4, resp]])]])
  return b64(msg([[2, msg([[1, 3], [7, msg([[1, env]])]])]]))
}

const cards = (bs: LzBlock[]): Extract<LzBlock, { kind: 'widget' }>[] => bs.filter((b): b is Extract<LzBlock, { kind: 'widget' }> => b.kind === 'widget' && b.widget === 'card')
const TEXT = `札幌今天小雪，气温零下。\n\n${CARD0}\n\n未来三天气温见下方柱状图。`

describe('Gemini 卡片（card_content）', () => {
  it('天气卡识别：protobuf 里与占位同在一个子消息的 JSON → widget(card)，标题 / 地点 / 来源一并带上', () => {
    const u = geminiChannelUpdate(frame(TEXT, { done: true, cards: [{ url: CARD0, title: '札幌 天气', json: WEATHER }] }))!
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(u.line)
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.id)).toEqual(['g-md', 'g-cd-0', 'g-md-1'])
    const w = cards(bs)[0]!
    expect(w.platform).toBe('gemini')
    expect(w.partial).toBeUndefined()
    const d = w.data as GeminiCardData
    expect(d.cardType).toBe('weather')
    expect(d.index).toBe(0)
    expect(d.payload).toEqual(WEATHER)
    expect(d.location).toBe('札幌市')
    expect(d.title).toBe('札幌市')
    expect(d.sourceUrl).toBe('https://weather.example.com/sapporo')
    expect(d.sourceTitle).toBe('Example Weather')
    expect(d.updateTime).toBe('2026-11-30T06:00:00Z')
    expect(d.fields).toEqual({ f2: '札幌 天气' })
  })

  it('占位符从正文去掉，卡片块在占位原来的位置（前后两段文字）', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(geminiChannelUpdate(frame(TEXT, { done: true, cards: [{ url: CARD0, json: WEATHER }] }))!.line)
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.kind)).toEqual(['markdown', 'widget', 'markdown'])
    expect(md(bs)).not.toContain('googleusercontent')
    expect((bs[0] as { text: string }).text).toContain('札幌今天小雪')
    expect((bs[2] as { text: string }).text).toContain('未来三天')
  })

  it('没有占位地址同在的 JSON：能认出是天气的按正文占位顺序安置；认不出的丢弃', () => {
    const t = `A\n\n${CARD0}\n\nB`
    const u = geminiChannelUpdate(frame(t, { done: true, loose: [{ foo: 1 }, WEATHER] }))!
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(u.line)
    p.end()
    const cs = cards(p.sink.blocks())
    expect(cs.length).toBe(1)
    expect((cs[0]!.data as GeminiCardData).cardType).toBe('weather')
    expect((cs[0]!.data as GeminiCardData).index).toBe(0)
  })

  it('全量帧覆盖：流式多帧（先只有占位、后有数据），块 id 稳定，不重复', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    const blocks: LzBlock[] = []
    const steps = [
      frame('札幌今天'),
      frame('札幌今天小雪，气温零下。\n\nhttp://googleusercontent.com/card_con'),
      frame(`札幌今天小雪，气温零下。\n\n${CARD0}\n\n未来`),
      frame(`札幌今天小雪，气温零下。\n\n${CARD0}\n\n未来三天`, { cards: [{ url: CARD0, json: WEATHER }] }),
      frame(TEXT, { done: true, cards: [{ url: CARD0, json: WEATHER }] })
    ]
    const ids = new Set<string>()
    for (const s of steps) {
      p.feed(geminiChannelUpdate(s)!.line)
      applyDeltas(blocks, p.sink.drain())
      expect(md(blocks)).not.toMatch(/googleusercontent|card_con/)
      expect(cards(blocks).length).toBeLessThanOrEqual(1)
      for (const w of cards(blocks)) ids.add(w.id)
    }
    // 只有占位、还没数据时：空卡（partial），由页面补齐
    p.end()
    applyDeltas(blocks, p.sink.drain())
    expect(ids).toEqual(new Set(['g-cd-0']))
    expect(blocks.map((b) => b.id)).toEqual(['g-md', 'g-cd-0', 'g-md-1'])
    const w = cards(blocks)[0]!
    expect(w.partial).toBeUndefined()
    expect((w.data as GeminiCardData).payload).toEqual(WEATHER)
    expect(blocks.map((b) => b.id)).toEqual(p.sink.blocks().map((b) => b.id))
  })

  it('只有占位没有数据：仍在原位产出空卡（partial，cardType unknown）', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(geminiChannelUpdate(frame(TEXT, { done: true }))!.line)
    p.end()
    const w = cards(p.sink.blocks())[0]!
    expect(w.partial).toBe(true)
    expect(w.data).toEqual({ cardType: 'unknown', index: 0 })
  })

  it('未知卡：与占位同在的未知结构 JSON 保留为 unknown，payload 原样', () => {
    const other = { kind_x: 'stock', rows: [{ s: 'ABC', p: 1.5 }] }
    const t = `看：\n\n${CARD0}\n\nhttp://googleusercontent.com/card_content/1\n\n完`
    const u = geminiChannelUpdate(frame(t, { done: true, cards: [{ url: 'http://googleusercontent.com/card_content/1', json: other }, { url: CARD0, json: WEATHER }] }))!
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(u.line)
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.id)).toEqual(['g-md', 'g-cd-0', 'g-cd-1', 'g-md-1'])
    const [c0, c1] = cards(bs).map((w) => w.data as GeminiCardData)
    expect(c0!.cardType).toBe('weather')
    expect(c1).toMatchObject({ cardType: 'unknown', index: 1, payload: other })
  })

  it('正文占位后紧跟 JSON（含 ```json 围栏）：JSON 剥离作为载荷；流式中没写完先隐藏', () => {
    const json = JSON.stringify({ daily_forecasts: { daily_weather_forecasts: [] } })
    const full = `前\n\n${CARD0}\n\`\`\`json\n${json}\n\`\`\`\n\n后`
    const segs = splitCardSegments(full, true)
    expect(segs.map((s) => s.t)).toEqual(['md', 'card', 'md'])
    expect((segs[1] as { payload: unknown }).payload).toEqual(JSON.parse(json))
    expect((segs[2] as { text: string }).text.trim()).toBe('后')
    const half = splitCardSegments(full.slice(0, full.indexOf(json) + 10), false)
    expect(half.map((s) => s.t)).toEqual(['md', 'card'])
    expect((half[1] as { complete: boolean }).complete).toBe(false)
    // 不带围栏
    const raw = splitCardSegments(`${CARD0} ${json} 尾`, true)
    expect(raw.map((s) => s.t)).toEqual(['card', 'md'])
    expect(classifyCard((raw[0] as { payload: unknown }).payload)).toBe('weather')
    // 占位后是普通文字：不吞
    expect(splitCardSegments(`${CARD0}\n\n{不是 JSON}`, true).map((s) => s.t)).toEqual(['card', 'md'])
  })

  it('findPbCards：同一 JSON 出现多次只算一张；classifyCard', () => {
    const resp = new Uint8Array(msg([[3, JSON.stringify(WEATHER)], [4, msg([[1, JSON.stringify(WEATHER)]])]]))
    const cs = findPbCards(resp, [0])
    expect(cs.length).toBe(1)
    expect(classifyCard({ hourly_forecasts: {} })).toBe('weather')
    expect(classifyCard({ a: 1 })).toBe('unknown')
  })
})
