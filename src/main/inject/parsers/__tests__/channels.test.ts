import { describe, expect, it } from 'vitest'
import { GeminiChannelFramer, geminiChannelPayloads, geminiChannelUpdate, GeminiParser, isGeminiChannel } from '../gemini'
import { GrokParser } from '../grok'
import { md } from './helpers'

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
function frame(text: string, done: boolean, rid = 'r_1'): string {
  const cand = msg([[1, 'rc_1'], [2, msg([[1, text]])]])
  const resp = msg([[2, msg([[1, 'c_abc'], [2, rid]])], [5, cand]])
  const env = msg([[1, done ? 1 : 0], [2, msg([[1, rid]])], [4, msg([[4, resp]])]])
  const top = msg([[1, 3], [7, msg([[1, env]])]])
  const b64 = btoa(String.fromCharCode(...msg([[2, top]])))
  const body = JSON.stringify([[5, [b64]]])
  return `${body.length}\n${body}`
}

describe('Gemini 新通道（processSession）', () => {
  it('识别回传长连接', () => {
    expect(isGeminiChannel('GET', 'https://geminiweb-pa.clients6.google.com/v1/processSession?gsessionid=x&VER=8&RID=rpc&SID=y&AID=0&CI=0&TYPE=xmlhttp&zx=z&t=1')).toBe(true)
    expect(isGeminiChannel('POST', 'https://geminiweb-pa.clients6.google.com/v1/processSession?VER=8&RID=1&t=1')).toBe(false)
  })
  it('分帧 + 解码 + 交给 GeminiParser', () => {
    const stream = '14\n[[1,["noop"]]]' + frame('```lizhi-task\n{"a":1}\n', false) + frame('```lizhi-task\n{"a":1}\n```\n\n你好，很高兴见到你！', true)
    const f = new GeminiChannelFramer()
    const frames = [...f.push(stream.slice(0, 40)), ...f.push(stream.slice(40))]
    const ups = frames.flatMap(geminiChannelPayloads).map(geminiChannelUpdate).filter((x) => x !== null)
    expect(ups.length).toBe(2)
    expect(ups[1]!.done).toBe(true)
    expect(ups[1]!.responseId).toBe('r_1')
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    for (const u of ups) p.feed(u!.line)
    p.end()
    expect(md(p.sink.blocks())).toContain('你好，很高兴见到你！')
    expect(md(p.sink.blocks())).toContain('```lizhi-task')
    expect(p.info.conversationId).toBe('c_abc')
  })
})

describe('Grok WebSocket 合成行', () => {
  it('正文与思考分开', () => {
    const p = new GrokParser({ url: 'wss://grok.com/ws/mgw/', prefix: 'k' })
    p.feed(JSON.stringify({ result: { conversation: { conversationId: '19fc3a5e-c853-48d2-9cc3-f6a48398b764' } } }) + '\n')
    p.feed(JSON.stringify({ result: { response: { token: '想一想', isThinking: true } } }) + '\n')
    for (const t of ['```', 'lizhi-task\n', '{"a":1}\n', '```\n\n', '你好']) p.feed(JSON.stringify({ result: { response: { token: t, isThinking: false } } }) + '\n')
    p.end()
    expect(md(p.sink.blocks())).toBe('```lizhi-task\n{"a":1}\n```\n\n你好')
    expect(p.sink.blocks().some((b) => b.kind === 'thinking')).toBe(true)
  })
})

describe('Gemini 正文清理', () => {
  it('去掉 GenerateWidget 说明与新图片占位', () => {
    const inner = (t: string) => JSON.stringify([['wrb.fr', null, JSON.stringify([null, ['c_1', 'r_1'], null, null, [['rc', [t]]]])]]) + '\n'
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(inner('图如下\n\n<GenerateWidget component_placeholder_id="im_1" type="inline_visualization">\n**Idea:** x\n</GenerateWidget>\n\n结尾 http://googleusercontent.com/image_generation_content/0_1046\n'))
    p.end()
    const t = md(p.sink.blocks())
    expect(t).not.toContain('GenerateWidget')
    expect(t).not.toContain('1046')
    expect(t).toContain('结尾')
  })
})

describe('Gemini 新通道生成图', () => {
  it('取 .13.8.1.1.4.4 的图片地址，后一帧覆盖前一帧', () => {
    const mk = (url: string): string => {
      const img = msg([[1, msg([[4, msg([[4, url]])]])], [2, msg([[1, 'http://googleusercontent.com/image_generation_content/1_1067']])]])
      const cand = msg([[1, 'rc_1'], [2, msg([[1, '画好了 http://googleusercontent.com/image_generation_content/1_1067']])], [13, msg([[8, msg([[1, img]])]])]])
      const resp = msg([[2, msg([[1, 'c_abc'], [2, 'r_9']])], [5, cand]])
      const env = msg([[1, 1], [2, msg([[1, 'r_9']])], [4, msg([[4, resp]])]])
      return btoa(String.fromCharCode(...msg([[2, msg([[1, 3], [7, msg([[1, env]])]])]])))
    }
    const p = new GeminiParser({ url: 'x', prefix: 'g' })
    p.feed(geminiChannelUpdate(mk('https://lh3.googleusercontent.com/gg-dl/A'))!.line)
    p.feed(geminiChannelUpdate(mk('https://lh3.googleusercontent.com/gg-dl/B'))!.line)
    p.end()
    const imgs = p.sink.blocks().filter((b) => b.kind === 'image')
    expect(imgs.length).toBe(1)
    expect(imgs[0]!.kind === 'image' && imgs[0]!.asset.sourceId).toBe('https://lh3.googleusercontent.com/gg-dl/B')
    expect(md(p.sink.blocks()).trim()).toBe('画好了')
  })
})
