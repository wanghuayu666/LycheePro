import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ChatGptParser, applyContentReferences, dilToMarkdown } from '../chatgpt'
import { memoryRegistry } from '../common'
import { kinds, md, replay } from './helpers'

const fx = (n: string): string => readFileSync(join(__dirname, 'fixtures', n), 'utf8')
const mk = (): ChatGptParser => new ChatGptParser({ url: 'https://chatgpt.com/backend-api/f/conversation', prefix: 't1', registry: memoryRegistry(), origin: 'https://chatgpt.com' })

describe('ChatGPT 解析器（真实 fixtures）', () => {
  it('纯文本：逐帧 append，回放结果与解析器状态一致', () => {
    const p = mk()
    const { blocks, deltas } = replay(p, fx('01-text-intro.sse'))
    expect(md(blocks).length).toBeGreaterThan(50)
    expect(blocks).toEqual(p.sink.blocks())
    // 绝大多数增量应为 append（低开销）
    const appends = deltas.filter((d) => d.op === 'append').length
    expect(appends).toBeGreaterThan(deltas.filter((d) => d.op === 'upsert').length)
    expect(p.info.model).toBe('gpt-6')
    expect(p.info.nativeUrl).toMatch(/^https:\/\/chatgpt.com\/c\/[0-9a-f-]{36}$/)
    expect(deltas.some((d) => d.op === 'meta' && d.nativeUrl)).toBe(true)
  })

  it('代码 + 表格 + 思考摘要', () => {
    const p = mk()
    const { blocks } = replay(p, fx('02-code-table.sse'))
    const text = md(blocks)
    expect(text).toContain('```python')
    expect(text).toMatch(/\|.*\|/)
    expect(kinds(blocks)[0]).toBe('thinking')
    expect(blocks).toEqual(p.sink.blocks())
  })

  it('生图：图片块带 sediment 指针，生图工具完成', () => {
    const p = mk()
    const { blocks } = replay(p, fx('03-image-gen.sse'), { chunk: 97 })
    const img = blocks.find((b) => b.kind === 'image')
    expect(img && img.kind === 'image' && img.asset.sourceId).toBe('sediment://file_0000000050788206af0750413a58f3a2')
    expect(img && img.kind === 'image' && img.asset.width).toBe(1448)
    expect(md(blocks)).toContain('好可爱的小猫咪')
    expect(p.pendingAsync()).toBe(false)
    const needs = p.sink.drainNeeds()
    expect(needs.map((n) => n.sourceId)).toContain('sediment://file_0000000050788206af0750413a58f3a2')
  })

  it('会话全量 JSON 回填（生图异步结果）', () => {
    const p = mk()
    p.feed('event: delta_encoding\ndata: "v1"\n\n')
    p.feedJson!(JSON.parse(fx('03-image-gen.conversation.json')))
    p.end()
    expect(p.sink.blocks().some((b) => b.kind === 'image')).toBe(true)
  })
})

describe('ChatGPT 构造样例', () => {
  const sse = (objs: unknown[]): string => objs.map((o) => `event: delta\ndata: ${JSON.stringify(o)}\n\n`).join('')

  it('代码解释器：python 调用 + execution_output + 生成图表', () => {
    const p = mk()
    const s = sse([
      { p: '', o: 'add', v: { message: { id: 'a1', author: { role: 'assistant' }, recipient: 'python', content: { content_type: 'code', language: 'python', text: '' }, metadata: { model_slug: 'gpt-6' } }, conversation_id: 'c1' }, c: 0 },
      { p: '/message/content/text', o: 'append', v: 'import matplotlib' },
      { v: '.pyplot as plt\nplt.plot([1,2])' },
      { v: { message: { id: 't1', author: { role: 'tool', name: 'python' }, recipient: 'all', content: { content_type: 'execution_output', text: 'ok' }, metadata: { aggregate_result: { status: 'success', messages: [{ message_type: 'image', image_url: 'file-service://file-AbCdEf123456', width: 640, height: 480 }] } } } }, c: 1 },
      { v: { message: { id: 'a2', author: { role: 'assistant' }, recipient: 'all', content: { content_type: 'text', parts: ['图表如上。'] }, metadata: {} } }, c: 2 }
    ])
    const { blocks } = replay(p, s)
    expect(kinds(blocks)).toEqual(['tool', 'image', 'markdown'])
    const tool = blocks[0]!
    expect(tool.kind === 'tool' && tool.input).toContain('plt.plot')
    expect(tool.kind === 'tool' && tool.output).toBe('ok')
    expect(tool.kind === 'tool' && tool.status).toBe('done')
  })

  it('Canvas：create_textdoc 流式 → artifact；update_textdoc 应用到基线', () => {
    const reg = memoryRegistry()
    const p = new ChatGptParser({ url: 'x', prefix: 't', registry: reg })
    const create = JSON.stringify({ name: 'Counter', type: 'code/react', content: 'export default function A(){return <b>1</b>}' })
    const s = sse([
      { p: '', o: 'add', v: { message: { id: 'c1', author: { role: 'assistant' }, recipient: 'canmore.create_textdoc', content: { content_type: 'code', text: '' }, metadata: {} } }, c: 0 },
      { p: '/message/content/text', o: 'append', v: create.slice(0, 40) },
      { v: create.slice(40) },
      { v: { message: { id: 'r1', author: { role: 'tool', name: 'canmore.create_textdoc' }, recipient: 'all', content: { content_type: 'text', parts: ["Successfully created text document 'Counter' which will be referenced in all future messages with the unique identifier textdoc_id: 'td1'"] }, metadata: { canvas: { textdoc_id: 'td1' } } } }, c: 1 }
    ])
    const { blocks } = replay(p, s)
    const art = blocks.find((b) => b.kind === 'artifact')
    expect(art && art.kind === 'artifact' && art.type).toBe('react')
    expect(art && art.kind === 'artifact' && art.source).toContain('<b>1</b>')
    expect(reg.get('td1')?.source).toContain('<b>1</b>')

    const p2 = new ChatGptParser({ url: 'x', prefix: 't2', registry: reg })
    const upd = JSON.stringify({ updates: [{ pattern: '<b>1</b>', multiple: false, replacement: '<b>2</b>' }] })
    const { blocks: b2 } = replay(p2, sse([{ p: '', o: 'add', v: { message: { id: 'u1', author: { role: 'assistant' }, recipient: 'canmore.update_textdoc', status: 'finished_successfully', content: { content_type: 'code', text: upd } } }, c: 0 }]))
    const a2 = b2.find((b) => b.kind === 'artifact')
    expect(a2 && a2.kind === 'artifact' && a2.source).toContain('<b>2</b>')
  })

  it('联网搜索：搜索块 + 引用标记转链接', () => {
    const p = mk()
    const s = sse([
      { p: '', o: 'add', v: { message: { id: 's1', author: { role: 'assistant' }, recipient: 'web.run', content: { content_type: 'code', text: '{"search_query":[{"q":"今日新闻"}]}' } } }, c: 0 },
      { v: { message: { id: 's2', author: { role: 'tool', name: 'web.run' }, recipient: 'all', content: { content_type: 'text', parts: [''] }, metadata: { search_result_groups: [{ domain: 'news.cn', entries: [{ url: 'https://news.cn/a', title: '新闻A', snippet: '摘要' }] }] } } }, c: 1 },
      {
        v: {
          message: {
            id: 's3',
            author: { role: 'assistant' },
            recipient: 'all',
            content: { content_type: 'text', parts: ['今天的头条 \ue200cite\ue202turn0search0\ue201。'] },
            metadata: { content_references: [{ matched_text: '\ue200cite\ue202turn0search0\ue201', type: 'grouped_webpages', items: [{ url: 'https://news.cn/a', title: '新闻A', attribution: '新华网' }] }] }
          }
        },
        c: 2
      }
    ])
    const { blocks } = replay(p, s)
    const search = blocks.find((b) => b.kind === 'search')
    expect(search && search.kind === 'search' && search.query).toBe('今日新闻')
    expect(search && search.kind === 'search' && search.results[0]?.url).toBe('https://news.cn/a')
    expect(md(blocks)).toContain('[新华网](https://news.cn/a)')
    expect(blocks.some((b) => b.kind === 'citations')).toBe(true)
  })

  it('流式中途的未闭合引用标记被扣住', () => {
    expect(applyContentReferences('abc \ue200cite\ue202tur', {}, [])).toBe('abc ')
  })

  it('DIL → Markdown', () => {
    expect(dilToMarkdown('<CodeBlock language="js">\nlet a\n</CodeBlock>')).toBe('```js\nlet a\n```')
  })

  it('错误帧与额度', () => {
    const p = mk()
    replay(p, 'data: {"type":"error","message":"You\'ve reached our limit of messages per hour"}\n\n')
    expect(p.info.quota).toBeTruthy()
    expect(p.sink.blocks()[0]?.kind).toBe('error')
  })
})
