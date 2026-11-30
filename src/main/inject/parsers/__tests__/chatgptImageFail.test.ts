import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LzBlock } from '@shared/types'
import { ChatGptParser, imageFailReason } from '../chatgpt'
import { memoryRegistry } from '../common'
import { md, replay } from './helpers'

const fx = (n: string): string => readFileSync(join(__dirname, 'fixtures', n), 'utf8')
const mk = (): ChatGptParser => new ChatGptParser({ url: 'https://chatgpt.com/backend-api/f/conversation', prefix: 't1', registry: memoryRegistry(), origin: 'https://chatgpt.com' })
const imgTool = (bs: LzBlock[]): Extract<LzBlock, { kind: 'tool' }> | undefined => bs.find((b): b is Extract<LzBlock, { kind: 'tool' }> => b.kind === 'tool' && b.name === '生成图片')

/** 构造与真实流同格式的 SSE（delta 编码 v1）：image_gen 调用 → 工具回文字（可选）→ 助手最终正文逐段追加 */
function failSse(opts: { toolText?: string; reply: string; toolMeta?: Record<string, unknown> }): string {
  const lines: string[] = ['event: delta_encoding\ndata: "v1"\n\n']
  const ev = (o: unknown): void => {
    lines.push(`event: delta\ndata: ${JSON.stringify(o)}\n\n`)
  }
  ev({ p: '', o: 'add', v: { message: { id: 'u1', author: { role: 'user' }, content: { content_type: 'text', parts: ['画一只猫'] }, status: 'finished_successfully', recipient: 'all' }, conversation_id: 'cv1' }, c: 0 })
  ev({ v: { message: { id: 'g1', author: { role: 'assistant' }, content: { content_type: 'code', language: 'json', text: '' }, status: 'in_progress', end_turn: null, metadata: { model_slug: 'gpt-6' }, recipient: 't2uay3k.sj1i4kz' }, conversation_id: 'cv1' }, c: 1 })
  ev({ p: '/message/content/text', o: 'append', v: '{"size":"1024' })
  ev({ v: 'x1024","n":1}' })
  ev({ p: '', o: 'patch', v: [{ p: '/message/status', o: 'replace', v: 'finished_successfully' }, { p: '/message/end_turn', o: 'replace', v: false }] })
  let c = 2
  if (opts.toolText !== undefined) {
    ev({ o: 'add', v: { message: { id: 'tl1', author: { role: 'tool', name: 't2uay3k.sj1i4kz' }, content: { content_type: 'text', parts: [opts.toolText] }, status: 'finished_successfully', end_turn: null, metadata: opts.toolMeta ?? {}, recipient: 'all' }, conversation_id: 'cv1' }, c: c++ })
  }
  ev({ v: { message: { id: 'a1', author: { role: 'assistant' }, content: { content_type: 'text', parts: [''] }, status: 'in_progress', end_turn: false, metadata: { is_visually_hidden_from_conversation: true }, recipient: 'all', channel: 'final' }, conversation_id: 'cv1' }, c: c++ })
  const half = Math.ceil(opts.reply.length / 2)
  ev({ o: 'patch', v: [{ p: '/message/content/parts/0', o: 'append', v: opts.reply.slice(0, half) }, { p: '/message/metadata/is_visually_hidden_from_conversation', o: 'remove' }] })
  ev({ v: [{ p: '/message/content/parts/0', o: 'append', v: opts.reply.slice(half) }] })
  ev({ v: [{ p: '/message/status', o: 'replace', v: 'finished_successfully' }, { p: '/message/end_turn', o: 'replace', v: true }] })
  lines.push('data: {"type":"message_stream_complete","conversation_id":"cv1"}\n\n', 'data: [DONE]\n\n')
  return lines.join('')
}

const QUOTA = '你的套餐目前额度不足，暂时无法创建图像，不过 23:24 后会有更多额度可用。'
const POLICY = '生成的图片可能违反了我们的内容政策。如果你认为这是误判，请重试或修改提示词。'

describe('ChatGPT 生图失败（没出图）', () => {
  it('额度不足：工具只回文字 → 生图工具失败，原因取工具文字，不再等待', () => {
    const p = mk()
    const { blocks } = replay(p, failSse({ toolText: QUOTA, reply: QUOTA }), { chunk: 53 })
    const t = imgTool(blocks)
    expect(t?.status).toBe('error')
    expect(t?.output).toContain('额度不足')
    expect(p.pendingAsync()).toBe(false)
    expect(p.pendingImage()).toBe(false)
    expect(blocks.some((b) => b.kind === 'image')).toBe(false)
    expect(md(blocks)).toContain('23:24')
  })

  it('内容政策：没有工具消息，只有助手正文 → 生图工具失败，原因取正文', () => {
    const p = mk()
    const { blocks } = replay(p, failSse({ reply: POLICY }), { chunk: 41 })
    const t = imgTool(blocks)
    expect(t?.status).toBe('error')
    expect(t?.output).toContain('内容政策')
    expect(p.pendingAsync()).toBe(false)
  })

  it('流还没结束时，助手正文一出完就已判失败（不必等流结束）', () => {
    const p = mk()
    const s = failSse({ toolText: POLICY, reply: POLICY })
    p.feed(s.slice(0, s.indexOf('message_stream_complete') - 20))
    expect(imgTool(p.sink.blocks())?.status).toBe('error')
    expect(p.pendingAsync()).toBe(false)
  })

  it('正文还在流式中（未 end_turn）：生图工具保持运行中', () => {
    const p = mk()
    const s = failSse({ reply: POLICY })
    p.feed(s.slice(0, s.indexOf('"o":"replace","v":"finished_successfully"},{"p":"/message/end_turn","o":"replace","v":true')))
    expect(imgTool(p.sink.blocks())?.status).toBe('running')
  })

  it('有异步任务元数据：不判失败，继续等异步结果', () => {
    const p = mk()
    replay(p, failSse({ toolText: '图片正在生成…', reply: '图片正在生成，请稍候。', toolMeta: { async_task_type: 'image_gen', image_gen_task_id: 'task_1' } }))
    expect(imgTool(p.sink.blocks())?.status).toBe('running')
    expect(p.pendingAsync()).toBe(true)
    // 收尾等满仍无图
    p.failPendingImages('生图未完成（等待 180 秒无结果）')
    const t = imgTool(p.sink.blocks())
    expect(t?.status).toBe('error')
    expect(t?.output).toBe('生图未完成（等待 180 秒无结果）')
    expect(p.pendingAsync()).toBe(false)
  })

  it('流在生图调用后就断了（无异步元数据、无正文）：结束时判未完成并提示收尾再取会话', () => {
    const p = mk()
    const s = failSse({ reply: POLICY })
    p.feed(s.slice(0, s.indexOf('"id":"a1"') - 40))
    p.end()
    const t = imgTool(p.sink.blocks())
    expect(t?.status).toBe('error')
    expect(t?.output).toContain('没有返回图片')
    expect(p.imageCut).toBe(true)
    expect(p.pendingAsync()).toBe(false)
  })

  it('成功样例回归：03-image-gen 工具带图 → done 且有图', () => {
    const p = mk()
    const { blocks } = replay(p, fx('03-image-gen.sse'), { chunk: 97 })
    expect(imgTool(blocks)?.status).toBe('done')
    expect(blocks.some((b) => b.kind === 'image')).toBe(true)
    expect(p.pendingAsync()).toBe(false)
    expect(p.imageCut).toBe(false)
  })

  it('成功样例回归：会话全量 JSON 回填同样 done', () => {
    const p = mk()
    p.feedJson!(JSON.parse(fx('03-image-gen.conversation.json')))
    p.end()
    expect(imgTool(p.sink.blocks())?.status).toBe('done')
  })

  it('原因摘要：优先工具文字，否则正文前 200 字', () => {
    expect(imageFailReason(' 额度不足 ', '正文')).toBe('额度不足')
    expect(imageFailReason('', 'x'.repeat(500))).toHaveLength(200)
    expect(imageFailReason('', '')).toBe('生图失败（没有返回图片）')
  })
})
