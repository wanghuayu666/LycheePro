import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AssetStore, decodeDataUrl, sniffMime } from '../assets'

describe('AssetStore', () => {
  const store = new AssetStore(mkdtempSync(join(tmpdir(), 'lz-assets-')))
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(100, 7)])

  it('sha256 命名、去重、嗅探 MIME', async () => {
    const a = await store.putBuffer(png, 'application/octet-stream')
    const b = await store.putBuffer(png, '')
    expect(a.url).toBe(b.url)
    expect(a.url).toMatch(/^lizhi-asset:\/\/[0-9a-f]{64}\.png$/)
    expect(a.mime).toBe('image/png')
    expect(store.pathOf(a.url)).toBeTruthy()
    expect(store.pathOf(a.url + '/')).toBeTruthy()
    expect(store.pathOf('lizhi-asset://../../etc/passwd')).toBeNull()
  })

  it('data URL', async () => {
    const r = await store.putDataUrl(`data:image/png;base64,${png.toString('base64')}`, 'x.png')
    expect(r.bytes).toBe(png.length)
    expect(decodeDataUrl('data:text/plain,%E4%BD%A0')!.buf.toString()).toBe('你')
    expect(sniffMime(Buffer.from('<svg xmlns="x"></svg>'))).toBe('image/svg+xml')
  })

  it('协议响应支持 Range', async () => {
    const a = await store.putBuffer(png, 'image/png')
    const full = await store.serve(new Request(a.url + '/'))
    expect(full.status).toBe(200)
    expect(Buffer.from(await full.arrayBuffer()).length).toBe(png.length)
    const part = await store.serve(new Request(a.url + '/', { headers: { range: 'bytes=0-7' } }))
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe(`bytes 0-7/${png.length}`)
    expect(Buffer.from(await part.arrayBuffer()).toString('hex')).toBe('89504e470d0a1a0a')
    const bad = await store.serve(new Request(a.url + '/', { headers: { range: 'bytes=999-' } }))
    expect(bad.status).toBe(416)
    expect((await store.serve(new Request('lizhi-asset://nope.png/'))).status).toBe(404)
  })
})
