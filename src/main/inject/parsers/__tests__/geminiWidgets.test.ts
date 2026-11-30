import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppWidgetData, LzBlock } from '@shared/types'
import { applyDeltas } from '../../../capture/apply'
import { GeminiParser, splitGeminiWidgets, widgetSpec } from '../gemini'
import { md } from './helpers'

/** 09:38 Gemini 真实回复原文（rawText） */
const RAW = readFileSync(join(__dirname, 'fixtures', 'gemini-template-widget.md'), 'utf8')

/** 旧格式一行（累计正文） */
const frame = (text: string): string => JSON.stringify([['wrb.fr', null, JSON.stringify([null, ['c_1', 'r_1'], null, null, [['rc', [text]]]])]]) + '\n'

const widgets = (bs: LzBlock[]): Extract<LzBlock, { kind: 'widget' }>[] => bs.filter((b): b is Extract<LzBlock, { kind: 'widget' }> => b.kind === 'widget')

describe('Gemini 组件标记 → widget(app) 块', () => {
  it('TemplateWidget（真实原文）：剥离出组件，正文被切成前后两段，顺序不变', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(frame(RAW))
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.kind)).toEqual(['markdown', 'widget', 'markdown'])
    expect(bs.map((b) => b.id)).toEqual(['g-md', 'g-wg-0', 'g-md-1'])
    const all = md(bs)
    expect(all).not.toContain('TemplateWidget')
    expect(all).not.toContain('```json')
    expect(all).not.toContain('"activeTab"')
    expect((bs[0] as { text: string }).text).toContain('这里先为你生成一个示例柱状图')
    expect((bs[2] as { text: string }).text).toContain('如果你有具体的数据')
    const w = widgets(bs)[0]!
    expect(w.platform).toBe('gemini')
    expect(w.widget).toBe('app')
    expect(w.partial).toBe(true)
    const d = w.data as AppWidgetData & { tag: string }
    expect(d.tag).toBe('TemplateWidget')
    expect(d.templateName).toBe('bar_chart')
    expect(d.placeholderId).toBe('im_3f37647ad28b4fbd')
    expect(d.title).toBe('示例：季度销售额')
    const spec = d.spec as { unit: string; tabs: { year: { value: number }[] } }
    expect(spec.unit).toBe('万元')
    expect(spec.tabs.year.map((x) => x.value)).toEqual([120, 158, 142, 210])
  })

  it('流式（按字逐步累计）：任何时刻正文里都不露出标记 / JSON，组件块 id 稳定，最终与一次性解析一致', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    const blocks: LzBlock[] = []
    const ids = new Set<string>()
    for (let n = 1; n <= RAW.length; n += 3) {
      p.feed(frame(RAW.slice(0, n)))
      applyDeltas(blocks, p.sink.drain())
      const text = md(blocks)
      expect(text).not.toMatch(/<Templ|TemplateWidget|```json|"tooltip"|<\/?T?$/)
      for (const w of widgets(blocks)) ids.add(w.id)
    }
    p.feed(frame(RAW))
    p.end()
    applyDeltas(blocks, p.sink.drain())
    expect(ids).toEqual(new Set(['g-wg-0']))
    expect(blocks.map((b) => b.kind)).toEqual(['markdown', 'widget', 'markdown'])
    const d = widgets(blocks)[0]!.data as AppWidgetData
    expect(d.placeholderId).toBe('im_3f37647ad28b4fbd')
    expect((d.spec as { title: string }).title).toBe('示例：季度销售额')
  })

  it('未闭合的分片：开始标签写了一半先隐藏；写完开始标签就出组件块（数据未完）', () => {
    const at = RAW.indexOf('<TemplateWidget')
    const half = splitGeminiWidgets(RAW.slice(0, at + 30), false)
    expect(half.filter((s) => s.t === 'md').map((s) => (s as { text: string }).text).join('')).not.toContain('<')
    const tagEnd = RAW.indexOf('>', at) + 1
    const open = splitGeminiWidgets(RAW.slice(0, tagEnd + 40), false)
    expect(open.map((s) => s.t)).toEqual(['md', 'widget'])
    const w = open[1] as Extract<ReturnType<typeof splitGeminiWidgets>[number], { t: 'widget' }>
    expect(w.closed).toBe(false)
    expect(w.data.placeholderId).toBe('im_3f37647ad28b4fbd')
    // 末尾只有「<」或「<Tem」：先不显示
    expect(splitGeminiWidgets('你好\n\n<', false)).toEqual([{ t: 'md', text: '你好\n\n' }])
    expect(splitGeminiWidgets('你好\n\n<Tem', false)).toEqual([{ t: 'md', text: '你好\n\n' }])
    // 流结束后的普通「<」不吞
    expect(splitGeminiWidgets('a < b', true)).toEqual([{ t: 'md', text: 'a < b' }])
  })

  it('GenerateWidget：说明文字作为组件数据，类型 / 高度取自属性', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(frame('图如下\n\n<GenerateWidget component_placeholder_id="im_1" height="600px" type="inline_visualization">\n**Idea:** x\n</GenerateWidget>\n\n结尾 http://googleusercontent.com/image_generation_content/0_1046\n'))
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.kind)).toEqual(['markdown', 'widget', 'markdown'])
    const d = widgets(bs)[0]!.data as AppWidgetData
    expect(d).toMatchObject({ tag: 'GenerateWidget', placeholderId: 'im_1', type: 'inline_visualization', height: 600, spec: '**Idea:** x' })
    expect(md(bs)).not.toContain('1046')
    expect(md(bs)).toContain('结尾')
  })

  it('<Image …/> 仍只从正文去掉（图片走生成图片列表），不产出组件块', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(frame('看图：\n\n<Image alt="一只猫" src="image_generation_content/0"/>\n\n好了'))
    p.end()
    const bs = p.sink.blocks()
    expect(widgets(bs)).toEqual([])
    expect(md(bs)).not.toContain('<Image')
    expect(md(bs)).toContain('好了')
  })

  it('代码块里的 …Widget 标签、没有占位 id 的未知标签：保留原文', () => {
    const t = '示例：\n\n```jsx\n<GenerateWidget type="x">hi</GenerateWidget>\n```\n\n<MyWidget a="1">x</MyWidget>'
    const segs = splitGeminiWidgets(t, true)
    expect(segs.map((s) => s.t)).toEqual(['md'])
    expect((segs[0] as { text: string }).text).toBe(t)
  })

  it('多个组件：wg-0、wg-1 按顺序，文字段 md、md-1、md-2', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(frame('A\n\n<TemplateWidget component_placeholder_id="im_a" templateName="bar_chart">\n```json\n{"x":1}\n```\n</TemplateWidget>\n\nB\n\n<TemplateWidget component_placeholder_id="im_b" templateName="line_chart">\n{"y":2}\n</TemplateWidget>\n\nC'))
    p.end()
    const bs = p.sink.blocks()
    expect(bs.map((b) => b.id)).toEqual(['g-md', 'g-wg-0', 'g-md-1', 'g-wg-1', 'g-md-2'])
    expect(widgets(bs).map((w) => (w.data as AppWidgetData).placeholderId)).toEqual(['im_a', 'im_b'])
    expect((widgets(bs)[1]!.data as AppWidgetData).spec).toEqual({ y: 2 })
  })

  it('widgetSpec：围栏 JSON / 纯 JSON / 坏 JSON 保留原文', () => {
    expect(widgetSpec('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(widgetSpec('[1,2]')).toEqual([1, 2])
    expect(widgetSpec('```json\n{"a":\n```')).toBe('```json\n{"a":\n```')
    expect(widgetSpec('  ')).toBeUndefined()
  })
})
