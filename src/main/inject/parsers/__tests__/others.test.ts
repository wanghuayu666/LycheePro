import { describe, expect, it } from 'vitest'
import { applyDeltas, applyFinal } from '../../../capture/apply'
import { BlockSink, holdBackPartial, parsePartialJson } from '../common'
import { DeepSeekParser } from '../deepseek'
import { GeminiParser } from '../gemini'
import { cleanGrokText, GrokParser } from '../grok'
import { classifyRequest, platformOf } from '../../../../engine/core/decode'
import type { LzBlock } from '@shared/types'
import { kinds, md, replay } from './helpers'

/* ------------------------------------------------------------------ Gemini */

function geminiFrame(text: string, opts: { thinking?: string; images?: string[]; cid?: string } = {}): string {
  const cand: unknown[] = ['rc_1', [text]]
  if (opts.images) {
    const gen = opts.images.map((u) => [[null, null, null, [null, null, null, u]], null, null, [null, null, null, null, null, null, '一只猫']])
    cand[12] = [null, null, null, null, null, null, null, [gen]]
  }
  if (opts.thinking) cand[37] = [[opts.thinking]]
  const inner = [null, [opts.cid ?? 'c_abc123', 'r_1'], null, null, [cand]]
  const line = JSON.stringify([['wrb.fr', null, JSON.stringify(inner)]])
  return `${line.length}\n${line}\n`
}

describe('Gemini 解析器', () => {
  it('累计正文 → append；思考；会话链接', () => {
    const s = ")]}'\n\n" + geminiFrame('你好', { thinking: '思考中' }) + geminiFrame('你好，世界', { thinking: '思考中…完成' }) + geminiFrame('你好，世界！\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    const p = new GeminiParser({ url: 'https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate', prefix: 'g' })
    const { blocks, deltas } = replay(p, s, { chunk: 33 })
    expect(kinds(blocks)).toEqual(['thinking', 'markdown'])
    expect(md(blocks)).toContain('| 1 | 2 |')
    expect(deltas.filter((d) => d.op === 'append').length).toBeGreaterThan(0)
    expect(p.info.nativeUrl).toBe('https://gemini.google.com/app/abc123')
  })

  it('生成图片：占位符去掉，图片块待下载', () => {
    const url = 'https://lh3.googleusercontent.com/gg-dl/AAA'
    const s = ")]}'\n" + geminiFrame('这是你要的猫：\n\nhttp://googleusercontent.com/image_generation_content/0\n\n', { images: [url] })
    const p = new GeminiParser({ url: 'x/StreamGenerate', prefix: 'g' })
    const { blocks } = replay(p, s)
    expect(md(blocks)).not.toContain('googleusercontent.com/image_generation_content')
    const img = blocks.find((b) => b.kind === 'image')
    expect(img && img.kind === 'image' && img.asset.sourceId).toBe(url)
    expect(img && img.kind === 'image' && img.alt).toBe('一只猫')
  })

  it('错误码', () => {
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    replay(p, ")]}'\n" + JSON.stringify([['wrb.fr', null, null, null, null, [1037]]]) + '\n')
    expect(p.info.quota).toBeTruthy()
    expect(p.sink.blocks()[0]?.kind).toBe('error')
  })
})

/* ------------------------------------------------------------------ Grok */

describe('Grok 解析器', () => {
  const line = (o: object): string => JSON.stringify(o) + '\n'
  it('思考 + token + 搜索 + 生图 + 最终 message', () => {
    const s =
      line({ result: { conversation: { conversationId: '11111111-2222-3333-4444-555555555555' } } }) +
      line({ result: { response: { token: '让我想想', isThinking: true } } }) +
      line({ result: { response: { webSearchResults: { results: [{ url: 'https://x.ai/news', title: 'xAI', preview: '…' }] } } } }) +
      line({ result: { response: { token: '答案是 ', isThinking: false } } }) +
      line({ result: { response: { token: '42<grok:render type="render_inline_citation"><argument name="citation_id">0</argument></grok:render>', isThinking: false } } }) +
      line({ result: { response: { streamingImageGenerationResponse: { imageId: 'im1', imageUrl: 'users/u/generated/im1/image.jpg', progress: 50 } } } }) +
      line({ result: { response: { streamingImageGenerationResponse: { imageId: 'im1', imageUrl: 'users/u/generated/im1/image.jpg', progress: 100 } } } }) +
      line({ result: { response: { modelResponse: { message: '答案是 42', generatedImageUrls: ['users/u/generated/im1/image.jpg'] } } } })
    const p = new GrokParser({ url: 'https://grok.com/rest/app-chat/conversations/new', prefix: 'k' })
    const { blocks } = replay(p, s, { chunk: 25 })
    expect(kinds(blocks)).toEqual(['thinking', 'search', 'markdown', 'image'])
    expect(md(blocks)).toBe('答案是 42')
    const img = blocks[3]!
    expect(img.kind === 'image' && img.asset.sourceId).toBe('https://assets.grok.com/users/u/generated/im1/image.jpg')
    expect(p.info.nativeUrl).toBe('https://grok.com/c/11111111-2222-3333-4444-555555555555')
  })

  it('未闭合的 render 标签在流式中被扣住', () => {
    expect(cleanGrokText('abc <grok:render type="x"><argument', false)).toBe('abc ')
    expect(cleanGrokText('abc <gr', false)).toBe('abc ')
    expect(cleanGrokText('a<grok:render type="x">1</grok:render>b', true)).toBe('ab')
  })
})

/* ------------------------------------------------------------------ DeepSeek */

describe('DeepSeek 解析器', () => {
  const d = (o: object, event?: string): string => (event ? `event: ${event}\n` : '') + `data: ${JSON.stringify(o)}\n\n`
  it('THINK / SEARCH / RESPONSE 片段 + APPEND/SET/BATCH + 引用', () => {
    const s =
      d({ request_message_id: 1, response_message_id: 2 }, 'ready') +
      d({ v: { response: { message_id: 2, thinking_enabled: true, search_enabled: true, fragments: [{ id: 1, type: 'SEARCH', queries: [{ query: '今日新闻' }], results: [] }] } } }) +
      d({ p: 'response/fragments/-1/results', o: 'SET', v: [{ url: 'https://news.example.com/1', title: '新闻一', cite_index: 1, site_name: '示例' }] }) +
      d({ p: 'response/fragments', o: 'APPEND', v: [{ id: 2, type: 'THINK', content: '先' }] }) +
      d({ p: 'response/fragments/-1/content', o: 'APPEND', v: '分析' }) +
      d({ v: '一下' }) +
      d({ p: 'response/fragments/-1/elapsed_secs', o: 'SET', v: 6.4 }) +
      d({ p: 'response/fragments', o: 'APPEND', v: [{ id: 3, type: 'RESPONSE', content: '今天' }] }) +
      d({ p: 'response/fragments/-1/content', o: 'APPEND', v: '有大新闻[citation:1]' }) +
      d({ v: '。' }) +
      d({ p: 'response', o: 'BATCH', v: [{ p: 'quasi_status', v: 'FINISHED' }] }) +
      d({ content: '新对话' }, 'title') +
      d({}, 'close')
    const p = new DeepSeekParser({ url: 'https://chat.deepseek.com/api/v0/chat/completion', prefix: 's', body: JSON.stringify({ chat_session_id: 'sess-1', prompt: 'x' }) })
    const { blocks } = replay(p, s, { chunk: 19 })
    expect(kinds(blocks)).toEqual(['search', 'thinking', 'markdown'])
    expect(blocks[1]!.kind === 'thinking' && blocks[1]!.text).toBe('先分析一下')
    expect(blocks[1]!.kind === 'thinking' && blocks[1]!.seconds).toBe(6)
    expect(md(blocks)).toBe('今天有大新闻[1](https://news.example.com/1)。')
    expect(p.info.nativeUrl).toBe('https://chat.deepseek.com/a/chat/s/sess-1')
  })

  it('旧版 response/content 路径', () => {
    const s = d({ v: { response: { content: '' } } }) + d({ p: 'response/thinking_content', v: '想' }) + d({ p: 'response/content', v: '好' }) + d({ v: '的' })
    const { blocks } = replay(new DeepSeekParser({ url: 'x', prefix: 's' }), s)
    expect(kinds(blocks)).toEqual(['thinking', 'markdown'])
    expect(md(blocks)).toBe('好的')
  })
})

/* ------------------------------------------------------------------ 公共件 */

describe('公共件', () => {
  it('parsePartialJson', () => {
    expect(parsePartialJson('{"id":"a","content":"<div>he')).toEqual({ id: 'a', content: '<div>he' })
    expect(parsePartialJson('{"a":[1,2,{"b":"x')).toEqual({ a: [1, 2, { b: 'x' }] })
    expect(parsePartialJson('{"a":"x","b')).toEqual({ a: 'x' })
    expect(parsePartialJson('{"a":"x\\')).toEqual({ a: 'x' })
    expect(parsePartialJson('{"a":tr')).toEqual({})
  })

  it('holdBackPartial', () => {
    expect(holdBackPartial('abc [cita', ['[citation:'])).toBe('abc ')
    expect(holdBackPartial('abc', ['[citation:'])).toBe('abc')
  })

  it('BlockSink：前缀增长发 append，改写发 upsert，消失发 remove', () => {
    const s = new BlockSink('p')
    s.sync([['a', { kind: 'markdown', text: 'he' }]])
    s.sync([['a', { kind: 'markdown', text: 'hello' }]])
    s.sync([['a', { kind: 'markdown', text: 'HELLO' }]])
    s.sync([])
    expect(s.drain().map((d) => d.op)).toEqual(['upsert', 'append', 'upsert', 'remove'])
  })

  it('请求识别', () => {
    expect(platformOf('chatgpt.com')).toBe('chatgpt')
    expect(platformOf('https://gemini.google.com/u/1/app')).toBe('gemini')
    expect(platformOf('example.com')).toBe(null)
    expect(classifyRequest('chatgpt', 'POST', 'https://chatgpt.com/backend-api/f/conversation')).toBe('new')
    expect(classifyRequest('chatgpt', 'POST', '/backend-api/conversation/resume')).toBe('resume')
    expect(classifyRequest('chatgpt', 'GET', '/backend-api/conversation/abc')).toBe(null)
    expect(classifyRequest('chatgpt', 'POST', '/backend-api/conversation/abc/textdocs')).toBe(null)
    expect(classifyRequest('claude', 'POST', '/api/organizations/o/chat_conversations/c/completion')).toBe('new')
    expect(classifyRequest('gemini', 'POST', '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=x')).toBe('new')
    expect(classifyRequest('grok', 'POST', '/rest/app-chat/conversations/new')).toBe('new')
    expect(classifyRequest('grok', 'POST', '/rest/app-chat/conversations/11111111-2222-3333-4444-555555555555/responses')).toBe('new')
    expect(classifyRequest('deepseek', 'POST', '/api/v0/chat/completion')).toBe('new')
  })
})

describe('applyFinal（L2 最终序列）', () => {
  it('按最终顺序排列、保留已就绪资源、不丢旧块', () => {
    const blocks: LzBlock[] = [
      { kind: 'markdown', id: 'm', text: 'A' },
      { kind: 'image', id: 'i', asset: { url: 'lizhi-asset://x.png', mime: 'image/png', state: 'ready', sourceId: 's' } },
      { kind: 'tool', id: 't', name: 'x' }
    ]
    applyFinal(blocks, [
      { op: 'upsert', block: { kind: 'image', id: 'i', asset: { url: '', mime: 'image/png', state: 'pending', sourceId: 's' } } },
      { op: 'upsert', block: { kind: 'markdown', id: 'm', text: 'A!' } },
      { op: 'upsert', block: { kind: 'svgx' as 'markdown', id: 'n', text: '' } }
    ])
    expect(blocks.map((b) => b.id)).toEqual(['i', 't', 'm', 'n'])
    expect(blocks[0]!.kind === 'image' && blocks[0]!.asset.state).toBe('ready')
  })

  it('applyDeltas：append 到 artifact.source / tool.output', () => {
    const blocks: LzBlock[] = []
    applyDeltas(blocks, [
      { op: 'upsert', block: { kind: 'artifact', id: 'a', type: 'html', source: '<p>' } },
      { op: 'append', id: 'a', text: 'hi</p>' },
      { op: 'upsert', block: { kind: 'tool', id: 't', name: 'py', output: '1' } },
      { op: 'append', id: 't', text: '2' }
    ])
    expect(blocks[0]!.kind === 'artifact' && blocks[0]!.source).toBe('<p>hi</p>')
    expect(blocks[1]!.kind === 'tool' && blocks[1]!.output).toBe('12')
  })
})
