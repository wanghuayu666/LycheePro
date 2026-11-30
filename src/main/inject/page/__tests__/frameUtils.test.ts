import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { APP_FRAME_HOSTS, chunkString, decodeFrameBody, extractFrameDoc, hostMatches, isSandboxFrameUrl, parseFrameIds } from '../frameUtils'

const GEM = APP_FRAME_HOSTS.gemini
const SHIM = 'https://1a2b3c4d5e6f-h123.scf.usercontent.goog/gemini-code-immersive/shim.html?origin=https%3A%2F%2Fgemini.google.com&cache=1'
const DOC = '<!doctype html><html><head><style>body{margin:0}</style></head><body><div id="chart"></div><script>render()</script></body></html>'

describe('沙盒域名判断', () => {
  it('通配子域 / 精确匹配', () => {
    expect(hostMatches('abc-h1.scf.usercontent.goog', GEM)).toBe(true)
    expect(hostMatches('scf.usercontent.goog', GEM)).toBe(false)
    expect(hostMatches('evil-scf.usercontent.goog.example.com', GEM)).toBe(false)
    expect(hostMatches('x.claudeusercontent.com', APP_FRAME_HOSTS.claude)).toBe(true)
    expect(hostMatches('files.oaiusercontent.com', APP_FRAME_HOSTS.chatgpt)).toBe(true)
    expect(hostMatches('a.b.com', ['a.b.com'])).toBe(true)
  })
  it('iframe 地址：只认 https、白名单为空时一律不认', () => {
    expect(isSandboxFrameUrl(SHIM, GEM)).toBe(true)
    expect(isSandboxFrameUrl(SHIM.replace('https:', 'http:'), GEM)).toBe(false)
    expect(isSandboxFrameUrl('https://gemini.google.com/app', GEM)).toBe(false)
    expect(isSandboxFrameUrl(SHIM, [])).toBe(false)
    expect(isSandboxFrameUrl('not a url', GEM)).toBe(false)
  })
})

describe('组件文档提取（shim 协议）', () => {
  it('body 为 HTML 字符串', () => {
    expect(extractFrameDoc({ body: DOC, mimeType: 'text/html', unsafeDocumentWrite: true })).toEqual({ body: DOC, mimeType: 'text/html' })
  })
  it('body 为 ArrayBuffer：复制一份（原缓冲区被转移后仍可读）', async () => {
    const buf = new TextEncoder().encode(DOC).buffer
    const got = extractFrameDoc({ body: buf, mimeType: 'text/html', salt: new ArrayBuffer(8) })!
    structuredClone(buf, { transfer: [buf] }) // 模拟 postMessage 转移
    expect(buf.byteLength).toBe(0)
    expect(await decodeFrameBody(got.body)).toBe(DOC)
  })
  it('body 为 TypedArray 视图（只取视图范围）', async () => {
    const all = new TextEncoder().encode(`xx${DOC}yy`)
    const got = extractFrameDoc({ body: all.subarray(2, all.length - 2), mimeType: 'text/html' })!
    expect(await decodeFrameBody(got.body)).toBe(DOC)
  })
  it('gzip 压缩的文档会解压', async () => {
    const gz = new Uint8Array(gzipSync(Buffer.from(DOC)))
    const got = extractFrameDoc({ body: gz.buffer, mimeType: 'text/html' })!
    expect(await decodeFrameBody(got.body)).toBe(DOC)
  })
  it('不是文档：其它 mimeType、空 body、无 mimeType 且不像 HTML、非对象', () => {
    expect(extractFrameDoc({ body: DOC, mimeType: 'application/json' })).toBeNull()
    expect(extractFrameDoc({ body: '   ', mimeType: 'text/html' })).toBeNull()
    expect(extractFrameDoc({ body: 'hello' })).toBeNull()
    expect(extractFrameDoc({ type: 'resize', height: 300 })).toBeNull()
    expect(extractFrameDoc('string')).toBeNull()
    expect(extractFrameDoc(null)).toBeNull()
    expect(extractFrameDoc({ body: DOC })).toEqual({ body: DOC, mimeType: 'text/html' })
  })
})

describe('其它纯函数', () => {
  it('jslog 里的平台 id', () => {
    const js = '258014;track:impression,attention;BardVeMetadataKey:[["r_9f8e7d6c5b4a3210","c_0123456789abcdef",null,"rc_x",null,null,"zh"],null,null,null,null,null,null,"im_3f37647ad28b4fbd","bar_chart"]'
    expect(parseFrameIds(js)).toEqual({ placeholderId: 'im_3f37647ad28b4fbd', conversationId: 'c_0123456789abcdef', responseId: 'r_9f8e7d6c5b4a3210' })
    expect(parseFrameIds('nothing')).toEqual({})
  })
  it('分片', () => {
    expect(chunkString('abcdefg', 3)).toEqual(['abc', 'def', 'g'])
    expect(chunkString('ab', 3)).toEqual(['ab'])
  })
})
