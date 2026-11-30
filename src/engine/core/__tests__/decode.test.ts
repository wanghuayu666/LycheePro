import { describe, expect, it } from 'vitest'
import { adapterFor, adapters, classifyRequest, createDecoder, platformOf, registerAdapter } from '../decode'

describe('平台适配器注册表', () => {
  it('内置五个平台，按平台 id / 地址 / 域名自动选择', () => {
    expect(adapters().map((a) => a.platform).sort()).toEqual(['chatgpt', 'claude', 'deepseek', 'gemini', 'grok'])
    expect(adapterFor('claude')?.platform).toBe('claude')
    expect(adapterFor('https://gemini.google.com/u/1/app/abc')?.platform).toBe('gemini')
    expect(adapterFor('chat.deepseek.com')?.platform).toBe('deepseek')
    expect(adapterFor('https://example.com/')).toBeNull()
    expect(platformOf('chat.openai.com')).toBe('chatgpt')
    expect(platformOf('grok.com')).toBe('grok')
  })

  it('生成请求识别（方法大小写不敏感）', () => {
    expect(classifyRequest('chatgpt', 'post', '/backend-api/f/conversation')).toBe('new')
    expect(classifyRequest('claude', 'POST', '/api/organizations/o/chat_conversations/c/completion')).toBe('new')
    expect(classifyRequest('claude', 'GET', '/api/organizations/o/chat_conversations/c')).toBeNull()
  })

  it('解码器把网络流解成引擎节点增量', () => {
    const d = createDecoder('claude', { url: '/api/organizations/o/chat_conversations/c/completion', prefix: 't1' })
    d.feed('event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n')
    d.feed('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好"}}\n\n')
    d.end()
    const nodes = d.sink.blocks()
    expect(nodes.some((n) => n.kind === 'markdown' && n.text.includes('你好'))).toBe(true)
  })

  it('注册新适配器即可接入新平台（替换同名平台）', () => {
    const orig = adapterFor('grok')!
    registerAdapter({ ...orig, classify: (m) => (m === 'PUT' ? 'new' : null) })
    expect(classifyRequest('grok', 'put', '/x')).toBe('new')
    registerAdapter(orig)
    expect(classifyRequest('grok', 'put', '/x')).toBeNull()
  })
})
