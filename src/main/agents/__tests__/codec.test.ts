import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  LineDecoder,
  classify,
  contentText,
  encodeMessage,
  makeRequest,
  mapSessionUpdate,
  matchModelValue,
  matchReasoningValue,
  newSessionMapState,
  pickPermissionOption,
  toolCallCommandText
} from '../acp/codec'
import { JsonRpcPeer, RpcRemoteError, RpcTimeoutError } from '../acp/rpc'
import { tailBytes } from '../acp/clientCaps'
import { composeSummary, extractReport } from '../prompt'

describe('JSON-RPC 编解码', () => {
  it('encode 一行一条，无内嵌换行', () => {
    const s = encodeMessage(makeRequest(1, 'x', { t: 'a\nb' }))
    expect(s.endsWith('\n')).toBe(true)
    expect(s.slice(0, -1).includes('\n')).toBe(false)
  })

  it('LineDecoder 处理半行、CRLF、多字节字符跨 chunk、非 JSON 行', () => {
    const d = new LineDecoder()
    const bad: string[] = []
    d.onInvalidLine = (l) => bad.push(l)
    const full = Buffer.from('{"a":"荔枝"}\r\nhello\n{"b":2}')
    const out: unknown[] = []
    // 逐字节喂入，强制多字节字符被切开
    for (const byte of full) out.push(...d.push(Buffer.from([byte])))
    out.push(...d.end())
    expect(out).toEqual([{ a: '荔枝' }, { b: 2 }])
    expect(bad).toEqual(['hello'])
  })

  it('classify', () => {
    expect(classify({ jsonrpc: '2.0', id: 1, method: 'a' })).toBe('request')
    expect(classify({ jsonrpc: '2.0', method: 'a' })).toBe('notification')
    expect(classify({ jsonrpc: '2.0', id: 1, result: null })).toBe('response')
    expect(classify({ jsonrpc: '2.0', id: 1, error: { code: 1, message: 'x' } })).toBe('response')
    expect(classify([1])).toBe('invalid')
    expect(classify(null)).toBe('invalid')
  })

  it('JsonRpcPeer 双向：请求 / 响应 / 错误 / 对端请求 / 超时 / 关闭', async () => {
    const aIn = new PassThrough()
    const bIn = new PassThrough()
    const a = new JsonRpcPeer(aIn, bIn)
    const b = new JsonRpcPeer(bIn, aIn)
    b.requestHandler = async (m, p) => {
      if (m === 'add') return p.x + p.y
      if (m === 'boom') throw new RpcRemoteError('炸了', -32000, { details: '细节' })
      if (m === 'never') return new Promise(() => undefined)
      throw new RpcRemoteError('nope', -32601)
    }
    const notes: string[] = []
    b.notificationHandler = (m) => notes.push(m)
    expect(await a.request('add', { x: 1, y: 2 })).toBe(3)
    await expect(a.request('boom')).rejects.toThrow(/炸了（细节）/)
    await expect(a.request('missing')).rejects.toThrow(/nope/)
    await expect(a.request('never', {}, 50)).rejects.toBeInstanceOf(RpcTimeoutError)
    a.notify('ping', {})
    await new Promise((r) => setTimeout(r, 10))
    expect(notes).toEqual(['ping'])
    const p = a.request('never')
    a.close('关了')
    await expect(p).rejects.toThrow('关了')
  })
})

describe('session/update 映射', () => {
  it('message / thinking / plan / tool / diff', () => {
    const st = newSessionMapState()
    expect(mapSessionUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '你好' } }, st)).toEqual([{ type: 'message', text: '你好' }])
    expect(mapSessionUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } }, st)).toEqual([{ type: 'thinking', text: '想' }])
    expect(mapSessionUpdate({ sessionUpdate: 'plan', entries: [{ content: 'a', status: 'pending', priority: 'high' }] }, st)).toEqual([
      { type: 'plan', entries: [{ content: 'a', status: 'pending' }] }
    ])
    const e1 = mapSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'x', title: '读文件', kind: 'read', status: 'pending', locations: [{ path: '/a.txt', line: 3 }] }, st)
    expect(e1[0]).toMatchObject({ type: 'tool', id: 'x', title: '读文件', status: 'pending', detail: '/a.txt:3' })
    // update 不带标题时沿用之前的标题
    const diff = { type: 'diff', path: '/a.txt', oldText: 'o', newText: 'n' }
    const e2 = mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed', content: [diff, { type: 'content', content: { type: 'text', text: 'ok' } }] }, st)
    expect(e2[0]).toMatchObject({ type: 'tool', id: 'x', title: '读文件', status: 'done', detail: 'ok' })
    expect(e2[1]).toEqual({ type: 'diff', path: '/a.txt', oldText: 'o', newText: 'n' })
    // 同一 diff 不重复上报
    const e3 = mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', content: [diff] }, st)
    expect(e3.filter((e) => e.type === 'diff')).toHaveLength(0)
    expect(mapSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'failed' }, st)[0]).toMatchObject({ status: 'error' })
    expect(st.message).toBe('你好')
    expect(mapSessionUpdate({ sessionUpdate: 'available_commands_update' }, st)).toEqual([])
  })

  it('contentText 支持嵌套与资源', () => {
    expect(contentText([{ type: 'content', content: { type: 'text', text: 'a' } }, { type: 'text', text: 'b' }])).toBe('ab')
    expect(contentText({ type: 'resource', resource: { uri: 'x', text: 'r' } })).toBe('r')
    expect(contentText({ type: 'image', data: '..' })).toBe('')
  })

  it('toolCallCommandText 提取命令', () => {
    expect(toolCallCommandText({ title: 'shell', rawInput: { command: ['rm', '-rf', 'x'] } })).toContain('rm -rf x')
  })
})

describe('权限与配置项匹配', () => {
  const opts = [
    { optionId: 'a1', name: '允许', kind: 'allow_once' },
    { optionId: 'a2', name: '总是', kind: 'allow_always' },
    { optionId: 'r1', name: '拒绝', kind: 'reject_once' }
  ]
  it('pickPermissionOption', () => {
    expect(pickPermissionOption(opts, 'allow_once')).toBe('a1')
    expect(pickPermissionOption(opts, 'allow_always')).toBe('a2')
    expect(pickPermissionOption(opts, 'reject')).toBe('r1')
    expect(pickPermissionOption([opts[1]], 'allow_once')).toBe('a2')
    expect(pickPermissionOption([], 'allow_once')).toBeUndefined()
  })

  const cfgOpts = [
    {
      id: 'model',
      category: 'model',
      currentValue: '["deepseek","deepseek-chat"]',
      options: [
        { group: 'deepseek', options: [{ value: '["deepseek","deepseek-chat"]', name: 'DeepSeek Chat' }, { value: '["deepseek","deepseek-reasoner"]', name: 'R1' }] }
      ]
    },
    { id: 'reasoning_effort', name: '推理', currentValue: 'off', options: [{ value: 'off' }, { value: 'low' }, { value: 'high' }, { value: 'max' }] }
  ]
  it('matchReasoningValue：同义词与按位置回退', () => {
    expect(matchReasoningValue(cfgOpts, 'high')).toEqual({ configId: 'reasoning_effort', value: 'high' })
    expect(matchReasoningValue(cfgOpts, 'low')).toEqual({ configId: 'reasoning_effort', value: 'low' })
    // 没有 medium：去掉 off 后取中间
    expect(matchReasoningValue(cfgOpts, 'medium')).toEqual({ configId: 'reasoning_effort', value: 'high' })
    expect(matchReasoningValue([{ id: 'x', options: [] }], 'low')).toBeNull()
    expect(matchReasoningValue([{ id: 'effort', category: 'thought_level', options: [{ value: 'minimal' }, { value: 'normal' }, { value: 'deep' }] }], 'medium')?.value).toBe('normal')
  })
  it('matchModelValue：取值 / provider/model / 显示名 / 后缀', () => {
    expect(matchModelValue(cfgOpts, 'deepseek/deepseek-reasoner')?.value).toBe('["deepseek","deepseek-reasoner"]')
    expect(matchModelValue(cfgOpts, 'R1')?.value).toBe('["deepseek","deepseek-reasoner"]')
    expect(matchModelValue(cfgOpts, 'deepseek-chat')?.value).toBe('["deepseek","deepseek-chat"]')
    expect(matchModelValue(cfgOpts, 'other/new-model')?.value).toBe('["other","new-model"]')
    expect(matchModelValue([], 'x')).toBeNull()
  })
})

describe('工具函数', () => {
  it('tailBytes 不切断 UTF-8', () => {
    const r = tailBytes(Buffer.from('荔枝荔枝'), 7)
    expect(r.truncated).toBe(true)
    expect(r.text).toBe('荔枝')
  })
  it('extractReport 容错尾逗号，composeSummary 合并输出', () => {
    const t = '做了事\n<<<LIZHI_REPORT>>>\n{"status":"failed","summary":"没成","issues":["x",],}\n<<<END_LIZHI_REPORT>>>'
    expect(extractReport(t)).toMatchObject({ status: 'failed', summary: '没成', issues: ['x'] })
    const c = composeSummary(t)
    expect(c.ok).toBe(false)
    expect(c.summary).toContain('没成')
    expect(c.summary).toContain('做了事')
    expect(composeSummary('只有输出').ok).toBeNull()
  })
})
