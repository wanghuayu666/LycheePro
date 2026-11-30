import { describe, expect, it } from 'vitest'
import { ClaudeParser, hydrateClaudeArtifacts } from '../claude'
import { memoryRegistry } from '../common'
import { kinds, md, replay } from './helpers'

const URL_ = 'https://claude.ai/api/organizations/org1/chat_conversations/1b2c3d4e-0000-1111-2222-333344445555/completion'
const ev = (type: string, data: object): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`

describe('Claude 解析器', () => {
  it('思考 + 正文 + 模型名 + 会话链接', () => {
    const s =
      ev('message_start', { message: { id: 'm1', model: 'claude-opus-5' } }) +
      ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', start_timestamp: '2026-11-28T00:00:00Z' } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '先想一想' } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: '……' } }) +
      ev('content_block_stop', { index: 0, stop_timestamp: '2026-11-28T00:00:07Z' }) +
      ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }) +
      ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '# 标题\n\n' } }) +
      ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '$$E=mc^2$$' } }) +
      ev('content_block_stop', { index: 1 }) +
      ev('message_delta', { delta: { stop_reason: 'end_turn' } }) +
      ev('message_stop', {})
    const p = new ClaudeParser({ url: URL_, prefix: 'c' })
    const { blocks, deltas } = replay(p, s)
    expect(kinds(blocks)).toEqual(['thinking', 'markdown'])
    expect(blocks[0]!.kind === 'thinking' && blocks[0]!.seconds).toBe(7)
    expect(md(blocks)).toBe('# 标题\n\n$$E=mc^2$$')
    expect(p.info.model).toBe('claude-opus-5')
    expect(p.info.nativeUrl).toBe('https://claude.ai/chat/1b2c3d4e-0000-1111-2222-333344445555')
    expect(deltas.filter((d) => d.op === 'append').length).toBeGreaterThan(0)
  })

  it('Artifacts：input_json_delta 流式 create，随后同轮 update', () => {
    const json = JSON.stringify({ id: 'particles', type: 'text/html', title: '粒子特效', command: 'create', content: '<canvas id="c"></canvas><script>let n=100</script>' })
    const upd = JSON.stringify({ id: 'particles', command: 'update', old_str: 'n=100', new_str: 'n=500' })
    let s = ev('message_start', { message: { model: 'claude' } })
    s += ev('content_block_start', { index: 0, content_block: { type: 'text', text: '这是粒子特效：' } }) + ev('content_block_stop', { index: 0 })
    s += ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'tu1', name: 'artifacts', input: {} } })
    for (let i = 0; i < json.length; i += 7) s += ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + 7) } })
    s += ev('content_block_stop', { index: 1 })
    s += ev('content_block_start', { index: 2, content_block: { type: 'tool_result', tool_use_id: 'tu1', name: 'artifacts', content: [{ type: 'text', text: 'OK' }] } }) + ev('content_block_stop', { index: 2 })
    s += ev('content_block_start', { index: 3, content_block: { type: 'tool_use', id: 'tu2', name: 'artifacts', input: {} } })
    s += ev('content_block_delta', { index: 3, delta: { type: 'input_json_delta', partial_json: upd } }) + ev('content_block_stop', { index: 3 })
    const reg = memoryRegistry()
    const p = new ClaudeParser({ url: URL_, prefix: 'c', registry: reg })
    const { blocks, deltas } = replay(p, s, { chunk: 40 })
    expect(kinds(blocks)).toEqual(['markdown', 'artifact'])
    const art = blocks[1]!
    expect(art.kind === 'artifact' && art.type).toBe('html')
    expect(art.kind === 'artifact' && art.title).toBe('粒子特效')
    expect(art.kind === 'artifact' && art.source).toContain('n=500')
    // 源码是流式到达的：中途有 append
    expect(deltas.some((d) => d.op === 'append' && d.id === art.id)).toBe(true)
    expect(reg.get('particles')?.source).toContain('n=500')

    // 下一轮：只 update，基线来自登记表
    const p2 = new ClaudeParser({ url: URL_, prefix: 'd', registry: reg })
    const s2 = ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'x', name: 'artifacts', input: {} } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ id: 'particles', command: 'update', old_str: 'n=500', new_str: 'n=9' }) } }) +
      ev('content_block_stop', { index: 0 })
    const r2 = replay(p2, s2)
    expect(r2.blocks[0]!.kind === 'artifact' && r2.blocks[0]!.source).toContain('n=9')
  })

  it('web_search：查询 + 结果 + 引用', () => {
    const s =
      ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'ws1', name: 'web_search', input: {} } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"query":"A股 今日"}' } }) +
      ev('content_block_stop', { index: 0 }) +
      ev('content_block_start', { index: 1, content_block: { type: 'tool_result', tool_use_id: 'ws1', name: 'web_search', content: [{ type: 'knowledge', title: '收评', url: 'https://finance.example.com/x', text: '沪指涨 1%', metadata: { site_name: '财经' } }] } }) +
      ev('content_block_stop', { index: 1 }) +
      ev('content_block_start', { index: 2, content_block: { type: 'text', text: '', citations: [] } }) +
      ev('content_block_delta', { index: 2, delta: { type: 'text_delta', text: '沪指上涨。' } }) +
      ev('content_block_delta', { index: 2, delta: { type: 'citations_delta', citation: { url: 'https://finance.example.com/x', title: '收评' } } }) +
      ev('content_block_stop', { index: 2 })
    const p = new ClaudeParser({ url: URL_, prefix: 'c' })
    const { blocks } = replay(p, s)
    expect(kinds(blocks)).toEqual(['search', 'markdown', 'citations'])
    const sb = blocks[0]!
    expect(sb.kind === 'search' && sb.query).toBe('A股 今日')
    expect(sb.kind === 'search' && sb.results[0]?.source).toBe('财经')
  })

  it('分析工具 repl：输入代码与输出', () => {
    const s =
      ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 'r1', name: 'repl', input: {} } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"code":"console.log(1+1)"}' } }) +
      ev('content_block_stop', { index: 0 }) +
      ev('content_block_start', { index: 1, content_block: { type: 'tool_result', tool_use_id: 'r1', name: 'repl', content: [{ type: 'text', text: '2' }] } }) +
      ev('content_block_stop', { index: 1 })
    const { blocks } = replay(new ClaudeParser({ url: URL_, prefix: 'c' }), s)
    expect(blocks).toHaveLength(1)
    const t = blocks[0]!
    expect(t.kind === 'tool' && t.input).toBe('console.log(1+1)')
    expect(t.kind === 'tool' && t.output).toBe('2')
    expect(t.kind === 'tool' && t.status).toBe('done')
  })

  it('额度：message_limit exceeded', () => {
    const p = new ClaudeParser({ url: URL_, prefix: 'c' })
    replay(p, ev('message_limit', { message_limit: { type: 'exceeded_limit', resetsAt: 1800000000 } }))
    expect(p.info.quota?.until).toBe(1800000000 * 1000)
  })

  it('从会话 JSON 重建 artifact 登记', () => {
    const reg = memoryRegistry()
    const n = hydrateClaudeArtifacts(
      {
        chat_messages: [
          { content: [{ type: 'tool_use', name: 'artifacts', input: { id: 'a', type: 'application/vnd.ant.react', title: 'X', command: 'create', content: 'v1' } }] },
          { content: [{ type: 'tool_use', name: 'artifacts', input: { id: 'a', command: 'update', old_str: 'v1', new_str: 'v2' } }] }
        ]
      },
      reg
    )
    expect(n).toBe(2)
    expect(reg.get('a')).toMatchObject({ type: 'react', source: 'v2' })
  })
})

describe('Claude 画图（visualize:show_widget）', () => {
  it('SVG 插画变成 diagram，read_me 不显示', () => {
    const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'
    const s =
      ev('message_start', { message: { id: 'm1', model: 'claude' } }) +
      ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: 't1', name: 'visualize:read_me', input: {} } }) +
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"modules":["art"]}' } }) +
      ev('content_block_stop', { index: 0 }) +
      ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }) +
      ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: '下面是一只橘猫。' } }) +
      ev('content_block_stop', { index: 1 }) +
      ev('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 't2', name: 'visualize:show_widget', input: {} } }) +
      ev('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ title: 'orange_cat', widget_code: svg }) } }) +
      ev('content_block_stop', { index: 2 }) +
      ev('message_stop', {})
    const p = new ClaudeParser({ url: URL_, prefix: 'c' })
    const { blocks } = replay(p, s)
    expect(kinds(blocks)).toEqual(['markdown', 'diagram'])
  })
})
