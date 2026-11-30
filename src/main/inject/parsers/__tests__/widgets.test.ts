import { describe, expect, it } from 'vitest'
import { inlineBadges, parseGenui, splitGenui } from '../../../../shared/genui'
import { ClaudeParser } from '../claude'
import { replaceCites } from '../chatgpt'
import { kinds, replay } from './helpers'

const URL_ = 'https://claude.ai/api/organizations/org1/chat_conversations/1b2c3d4e-0000-1111-2222-333344445555/completion'
const ev = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

describe('ChatGPT GenUI 切分', () => {
  const src =
    '明天天气不错！\n\n<box border radius="2xl" padding={3} gap={3}>\n  <row align="center" justify="between">\n    **明日天气**\n    <badge color="success">晴天</badge>\n  </row>\n  <title size="2xl" tabularNums>15°C</title>\n</box>\n\n天气来源：<Cite refs={["turn1search0"]}/>\n\n```lizhi-task\n{"title":"<box>不是组件</box>"}\n```\n\n<Chart content={{"chartType":"bar","xKey":"d","series":[{"dataKey":"v"}],"data":[{"d":"一","v":1}]}}/>'
  it('组件段与 Markdown 段按顺序切开，代码围栏里的不算组件', () => {
    const segs = splitGenui(src)
    expect(segs.map((s) => s.kind)).toEqual(['md', 'ui', 'md', 'ui'])
    expect(segs[2]!.text).toContain('```lizhi-task')
    expect(segs[2]!.text).toContain('<box>不是组件</box>')
    expect(segs[3]!.text.startsWith('<Chart')).toBe(true)
  })
  it('解析成树，属性类型正确', () => {
    const [box] = parseGenui(splitGenui(src)[1]!.text)
    expect(box).toMatchObject({ t: 'el', tag: 'box', props: { border: true, radius: '2xl', padding: 3 } })
    const chart = parseGenui(splitGenui(src)[3]!.text)[0]!
    expect(chart.t === 'el' && (chart.props['content'] as { chartType: string }).chartType).toBe('bar')
  })
  it('流式中写了一半的组件标为 partial', () => {
    const segs = splitGenui('你好\n\n<box border radius="2x')
    expect(segs.at(-1)).toMatchObject({ kind: 'ui', partial: true })
    expect(splitGenui('你好 <box gap={2}>\n  <title>1').at(-1)).toMatchObject({ kind: 'ui', partial: true })
  })
  it('行内徽章与独占一行的徽章', () => {
    const out = inlineBadges('<box>\n  - <badge color="success">较暖</badge> 12月1日最高21°C\n  <badge color="success">当前晴天</badge>\n</box>')
    expect(out).toContain('`\u2063badge:success:较暖` 12月1日')
    expect(out).toContain('  <badge color="success">当前晴天</badge>')
  })
  it('<Link ref> 换成链接', () => {
    const map = new Map([['turn5search1', { url: 'https://weather.yahoo.co.jp/x', title: 'Yahoo' }]])
    expect(replaceCites('参考 <Link ref="turn5search1" title="Yahoo!天气"/>。', map, [])).toBe('参考 [Yahoo!天气](https://weather.yahoo.co.jp/x)。')
  })
  it('<Cite> 换成来源链接', () => {
    const cites: { url: string; title: string }[] = []
    const map = new Map([['turn1search0', { url: 'https://weather.yahoo.co.jp/x', title: 'Yahoo', source: 'weather.yahoo.co.jp' }]])
    expect(replaceCites('来源：<Cite refs={["turn1search0","turn9search9"]}/>', map, cites)).toBe('来源：[weather.yahoo.co.jp](https://weather.yahoo.co.jp/x)')
    expect(cites.length).toBe(1)
  })
})

describe('Claude 原生组件', () => {
  it('weather_fetch → 天气 widget（含结果），chart_display_v0 → 图表 widget', () => {
    const wIn = JSON.stringify({ latitude: 35.44, longitude: 139.36, location_name: '厚木, 神奈川县' })
    const out = JSON.stringify({ location: '厚木', unit: 'fahrenheit', current: { temperature: 59, condition: 'clear' }, daily: [{ day_of_week: 'Sunday', high: 57.2, low: 39.2 }] })
    const chart = JSON.stringify({ style: 'bar', title: '气温', series: [{ name: '最高温', values: [14, 16] }], x_axis: { data: ['日', '一'] } })
    let s = ev('message_start', { message: { model: 'claude' } })
    s += ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'tw', name: 'weather_fetch', input: {} } })
    s += ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: wIn } })
    s += ev('content_block_stop', { index: 0 })
    s += ev('content_block_start', { index: 1, content_block: { type: 'tool_result', tool_use_id: 'tw', name: 'weather_fetch', content: [{ type: 'text', text: out }] } })
    s += ev('content_block_stop', { index: 1 })
    s += ev('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'tc', name: 'chart_display_v0', input: {} } })
    s += ev('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: chart } })
    s += ev('content_block_stop', { index: 2 })
    s += ev('content_block_start', { index: 3, content_block: { type: 'text', text: '这是图表。' } }) + ev('content_block_stop', { index: 3 })
    s += ev('message_delta', { delta: { stop_reason: 'end_turn' } }) + ev('message_stop', {})
    const { blocks } = replay(new ClaudeParser({ url: URL_, prefix: 'c' }), s)
    expect(kinds(blocks)).toEqual(['widget', 'widget', 'markdown'])
    const [w, c] = blocks as Extract<(typeof blocks)[number], { kind: 'widget' }>[]
    expect(w).toMatchObject({ platform: 'claude', widget: 'weather' })
    expect((w!.data as { output: { current: { temperature: number } } }).output.current.temperature).toBe(59)
    expect(w!.partial).toBeUndefined()
    expect(c).toMatchObject({ widget: 'chart', data: { input: { style: 'bar', title: '气温' } } })
  })
})
