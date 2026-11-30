import { describe, expect, it } from 'vitest'
import { grokConversationOf, GrokParser, isGrokGeneration, isGrokResume } from '../grok'
import { kinds, replay } from './helpers'
import type { LzBlock } from '@shared/types'
import { applyDeltas } from '../../../capture/apply'

const CID = '11111111-2222-3333-4444-555555555555'
const BASE = `https://grok.com/rest/app-chat/conversations/${CID}`
const line = (o: object): string => JSON.stringify(o) + '\n'
const md = (bs: LzBlock[]): string => bs.filter((b) => b.kind === 'markdown').map((b) => (b.kind === 'markdown' ? b.text : '')).join('\n')

describe('Grok 续传 / 加载请求识别（推测）', () => {
  it('生成请求仍是 new，不算续传', () => {
    expect(isGrokGeneration('POST', 'https://grok.com/rest/app-chat/conversations/new')).toBe(true)
    expect(isGrokGeneration('POST', `${BASE}/responses`)).toBe(true)
    expect(isGrokResume('POST', `${BASE}/responses`)).toBe(false)
    expect(isGrokResume('POST', 'https://grok.com/rest/app-chat/conversations/new')).toBe(false)
  })
  it('同会话的加载 / 续传请求', () => {
    expect(isGrokResume('POST', `${BASE}/load-responses`)).toBe(true)
    expect(isGrokResume('GET', `${BASE}/responses`)).toBe(true)
    expect(isGrokResume('GET', `${BASE}/responses/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`)).toBe(true)
    expect(isGrokResume('GET', `${BASE}/responses/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/stream`)).toBe(true)
    expect(isGrokResume('GET', `${BASE}/stream?x=1`)).toBe(true)
    expect(isGrokResume('POST', `${BASE}/reconnect`)).toBe(true)
  })
  it('无关请求不算', () => {
    expect(isGrokResume('GET', `${BASE}/response-node?includeThreads=true`)).toBe(false)
    expect(isGrokResume('GET', 'https://grok.com/rest/app-chat/conversations?pageSize=60')).toBe(false)
    expect(isGrokResume('DELETE', `${BASE}/responses/aaaaaaaa-bbbb`)).toBe(false)
    expect(isGrokResume('GET', 'https://grok.com/rest/rate-limits')).toBe(false)
  })
  it('会话 id 提取 / 只接同会话', () => {
    expect(grokConversationOf(`${BASE}/load-responses`)).toBe(CID)
    const p = new GrokParser({ url: `${BASE}/responses`, prefix: 'k' })
    expect(p.acceptsResume(`${BASE}/load-responses`)).toBe(true)
    expect(p.acceptsResume('https://grok.com/rest/app-chat/conversations/99999999-2222-3333-4444-555555555555/load-responses')).toBe(false)
  })
})

describe('Grok 续传解析（构造样例）', () => {
  it('首个请求只有思考，续传 NDJSON 接着送正文：同一解析器续接，正文不丢', () => {
    const p = new GrokParser({ url: `${BASE}/responses`, prefix: 'k' })
    const first = line({ result: { response: { token: '权衡选项', isThinking: true, responseId: 'r-1' } } })
    const r1 = replay(p, first, { chunk: 7 })
    expect(kinds(r1.blocks)).toEqual(['thinking'])
    const blocks = r1.blocks
    p.beginStream()
    const second =
      line({ result: { response: { token: '这是', isThinking: false, responseId: 'r-1' } } }) +
      line({ result: { response: { token: '研究结论', isThinking: false, responseId: 'r-1' } } }) +
      line({ result: { response: { modelResponse: { responseId: 'r-1', message: '这是研究结论。', sender: 'assistant' } } } })
    for (let i = 0; i < second.length; i += 11) {
      p.feed(second.slice(i, i + 11))
      applyDeltas(blocks, p.sink.drain())
    }
    p.end()
    applyDeltas(blocks, p.sink.drain())
    expect(kinds(blocks)).toEqual(['thinking', 'markdown'])
    expect(md(blocks)).toBe('这是研究结论。')
  })

  it('load-responses 返回整段（缩进）JSON：按 responseId 取本轮助手回复', () => {
    const p = new GrokParser({ url: `${BASE}/responses`, prefix: 'k' })
    replay(p, line({ result: { response: { token: '想', isThinking: true, responseId: 'r-2' } } }))
    p.beginStream()
    const body = JSON.stringify(
      {
        responses: [
          { responseId: 'r-0', sender: 'ASSISTANT', message: '旧回复（饮料销量 3D 柱状图）', createTime: '2026-11-29T10:24:00Z' },
          { responseId: 'u-2', sender: 'human', message: '这是啥', createTime: '2026-11-29T15:14:00Z' },
          { responseId: 'r-2', sender: 'ASSISTANT', message: '脚本统计参考UI里 10 种格式图片的数量。', createTime: '2026-11-29T15:14:01Z', webSearchResults: [{ url: 'https://example.com/a', title: 'A' }] }
        ]
      },
      null,
      2
    )
    const { blocks } = replay(p, body, { chunk: 40 })
    const all = p.sink.blocks()
    expect(md(all)).toBe('脚本统计参考UI里 10 种格式图片的数量。')
    expect(all.some((b) => b.kind === 'search')).toBe(true)
    expect(blocks.length).toBeGreaterThan(0)
  })

  it('不知道 responseId 时：只认本轮开始之后创建的助手回复', () => {
    const since = Date.parse('2026-11-29T15:14:00Z')
    const mk = (): GrokParser => {
      const p = new GrokParser({ url: `${BASE}/responses`, prefix: 'k' })
      p.since = since
      return p
    }
    const old = mk()
    replay(old, JSON.stringify({ responses: [{ responseId: 'r-0', sender: 'ASSISTANT', message: '旧回复', createTime: '2026-11-29T10:24:00Z' }] }))
    expect(md(old.sink.blocks())).toBe('')
    const fresh = mk()
    replay(fresh, JSON.stringify({ responses: [{ responseId: 'r-3', sender: 'ASSISTANT', message: '新回复', createTime: '2026-11-29T15:20:00Z' }] }))
    expect(md(fresh.sink.blocks())).toBe('新回复')
  })

  it('单条回复对象 {"result":{"response":{sender, message}}}', () => {
    const p = new GrokParser({ url: `${BASE}/load-responses`, prefix: 'k' })
    replay(p, line({ result: { response: { responseId: 'r-9', sender: 'assistant', message: '完整回复' } } }))
    expect(md(p.sink.blocks())).toBe('完整回复')
  })
})
