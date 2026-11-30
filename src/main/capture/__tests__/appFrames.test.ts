import { describe, expect, it } from 'vitest'
import type { CapDown, CapUp } from '@shared/capture'
import type { AppWidgetData, LzBlock, LzDelta, LzMessage } from '@shared/types'
import type { IAccountHost, IAssetStore } from '../../contracts'
import { applyFinal } from '../apply'
import { AppFrameAssembler, findAppWidget, withAppFrame, withAppMiss, type AppFrameMsg } from '../appFrames'
import { CaptureHub, type CaptureListener } from '../hub'

const DOC = '<!doctype html><html><body><script>draw()</script></body></html>'
const app = (id: string, data: AppWidgetData, extra: Partial<Extract<LzBlock, { kind: 'widget' }>> = {}): Extract<LzBlock, { kind: 'widget' }> => ({ kind: 'widget', id, platform: 'gemini', widget: 'app', data, partial: true, ...extra })
const frameMsg = (o: Partial<AppFrameMsg> = {}): AppFrameMsg => ({ type: 'app_frame', key: 'k1', part: 0, parts: 1, html: DOC, ...o })
const dataOf = (b: LzBlock | undefined): AppWidgetData => ((b as { data?: AppWidgetData } | undefined)?.data ?? {}) as AppWidgetData

describe('组件文档：分片重组', () => {
  it('单片直接成文档；多片乱序到齐后拼接，元信息取第 0 片', () => {
    const a = new AppFrameAssembler()
    expect(a.push(frameMsg({ placeholderId: 'im_1' }))!.html).toBe(DOC)
    expect(a.push({ type: 'app_frame', key: 'k2', part: 1, parts: 3, html: 'BB' })).toBeNull()
    expect(a.push({ type: 'app_frame', key: 'k2', part: 0, parts: 3, html: 'AA', placeholderId: 'im_2', height: 315 })).toBeNull()
    const d = a.push({ type: 'app_frame', key: 'k2', part: 2, parts: 3, html: 'CC' })!
    expect(d).toMatchObject({ html: 'AABBCC', placeholderId: 'im_2', height: 315 })
  })
  it('暂存过期丢弃', () => {
    const a = new AppFrameAssembler(1000)
    const d = a.push(frameMsg(), 0)!
    a.hold('acc', d)
    expect(a.hasPending('acc')).toBe(true)
    expect(a.take('acc', 5000)).toEqual([])
  })
})

describe('组件文档：关联', () => {
  const blocks: LzBlock[] = [
    { kind: 'markdown', id: 'm', text: 'a' },
    app('w0', { placeholderId: 'im_a' }),
    app('w1', { placeholderId: 'im_b' })
  ]
  it('按占位 id；id 对不上时不按顺序硬塞', () => {
    expect(findAppWidget(blocks, { placeholderId: 'im_b' })).toBe(2)
    expect(findAppWidget(blocks, { placeholderId: 'im_zzz' })).toBe(-1)
  })
  it('没有 id：按序号，再取第一个还没文档的', () => {
    const bs: LzBlock[] = [app('w0', {}), app('w1', {})]
    expect(findAppWidget(bs, { index: 1 })).toBe(1)
    expect(findAppWidget(bs, {})).toBe(0)
    bs[0] = app('w0', { html: 'lizhi-asset://x.html' })
    expect(findAppWidget(bs, {})).toBe(1)
    expect(findAppWidget(bs, {}, false)).toBe(-1)
  })
  it('写入文档：partial=false、清掉未能载入标记；已有文档时超时标记不覆盖', () => {
    const b = withAppFrame(app('w', { placeholderId: 'im_a', missing: true }), { key: 'k', html: DOC, at: 0, url: 'https://x.scf.usercontent.goog/s', height: 315, title: 'T' }, 'lizhi-asset://a.html')
    expect(b.partial).toBe(false)
    expect(b.data).toEqual({ placeholderId: 'im_a', html: 'lizhi-asset://a.html', frameUrl: 'https://x.scf.usercontent.goog/s', frameHeight: 315, title: 'T' })
    expect(withAppMiss(b)).toBe(b)
    expect(dataOf(withAppMiss(app('w', {})))).toEqual({ missing: true })
  })
  it('turn_final 用解析器版本覆盖时保留主进程写入的文档', () => {
    const bs: LzBlock[] = [app('w', { placeholderId: 'im_a', html: 'lizhi-asset://a.html', frameHeight: 300 }, { partial: false })]
    applyFinal(bs, [{ op: 'upsert', block: app('w', { placeholderId: 'im_a', title: 'T' }) }])
    expect(bs[0]).toMatchObject({ partial: false, data: { placeholderId: 'im_a', title: 'T', html: 'lizhi-asset://a.html', frameHeight: 300 } })
  })
})

function setup() {
  let upCb: ((id: string, m: CapUp) => void) | null = null
  const accounts = {
    onUp: (cb: (id: string, m: CapUp) => void) => {
      upCb = cb
      return () => undefined
    },
    sendDown: (_id: string, _msg: CapDown) => undefined,
    session: () => null,
    webContents: () => null
  } as unknown as IAccountHost
  const stored: { mime: string; text: string }[] = []
  const assets = {
    putDataUrl: async () => ({ url: 'lizhi-asset://d.png', mime: 'image/png', bytes: 1 }),
    putBuffer: async (b: Buffer, mime: string) => {
      stored.push({ mime, text: b.toString('utf8') })
      return { url: mime === 'text/html' ? `lizhi-asset://${'c'.repeat(64)}.html` : `lizhi-asset://${'b'.repeat(64)}.png`, mime, bytes: b.length }
    },
    fetch: async () => {
      throw new Error('x')
    }
  } as unknown as IAssetStore
  const msg: LzMessage = { id: 'm1', conversationId: 'c', role: 'assistant', status: 'pending', blocks: [], createdAt: 0, updatedAt: 0 }
  const events: { deltas: LzDelta[]; info: { final?: boolean } }[] = []
  const listener: CaptureListener = {
    getMessage: (id) => (id === 'm1' ? msg : undefined),
    onDeltas: (_id, deltas, info) => events.push({ deltas, info }),
    onTurnStart: () => undefined,
    onTurnEnd: () => undefined,
    onTurnFinal: () => undefined,
    onSignal: () => undefined
  }
  const hub = new CaptureHub({ accounts, assets }, listener)
  hub.start()
  const send = (m: CapUp): void => upCb!('acc1', m)
  hub.expect('acc1', 'm1')
  send({ type: 'turn_start', turnId: 't1', url: 'x' })
  return { hub, send, msg, events, stored }
}

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))
const W = app('g-wg-0', { tag: 'TemplateWidget', templateName: 'bar_chart', placeholderId: 'im_3f37647ad28b4fbd', title: '示例：季度销售额' })

describe('CaptureHub：沙盒组件文档', () => {
  it('流式中到达：存成 html 资源，写进对应块并下发；定稿时不被覆盖', async () => {
    const { send, msg, events, stored } = setup()
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'markdown', id: 'g-md', text: 'a' } }, { op: 'upsert', block: W }] })
    send(frameMsg({ placeholderId: 'im_3f37647ad28b4fbd', height: 315, url: 'https://x.scf.usercontent.goog/shim.html' }))
    await tick()
    expect(stored[0]).toEqual({ mime: 'text/html', text: DOC })
    const b = msg.blocks.find((x) => x.id === 'g-wg-0')!
    expect(b).toMatchObject({ partial: false, data: { html: expect.stringMatching(/^lizhi-asset:\/\/c+\.html$/), frameHeight: 315 } })
    expect(events.at(-1)!.deltas[0]).toMatchObject({ op: 'upsert', block: { id: 'g-wg-0', partial: false } })
    send({ type: 'turn_final', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'markdown', id: 'g-md', text: 'a' } }, { op: 'upsert', block: W }] })
    expect(dataOf(msg.blocks.find((x) => x.id === 'g-wg-0')).html).toMatch(/\.html$/)
  })

  it('定稿后才到（定稿后补充）：照样写进消息，info.final=true（ChatService 据此下发 chat:message）', async () => {
    const { send, msg, events } = setup()
    send({ type: 'turn_final', turnId: 't1', deltas: [{ op: 'upsert', block: W }] })
    send(frameMsg({ placeholderId: 'im_3f37647ad28b4fbd' }))
    await tick()
    expect(dataOf(msg.blocks[0]).html).toMatch(/\.html$/)
    expect(events.at(-1)!.info.final).toBe(true)
  })

  it('文档先于组件块到达：暂存，块出现后自动补上', async () => {
    const { send, msg } = setup()
    send(frameMsg({ placeholderId: 'im_3f37647ad28b4fbd' }))
    await tick()
    expect(msg.blocks).toEqual([])
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: W }] })
    expect(dataOf(msg.blocks[0]).html).toMatch(/\.html$/)
  })

  it('分片到齐才处理', async () => {
    const { send, msg } = setup()
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: W }] })
    send({ type: 'app_frame', key: 'big', part: 1, parts: 2, html: 'body>' })
    await tick()
    expect(dataOf(msg.blocks[0]).html).toBeUndefined()
    send({ type: 'app_frame', key: 'big', part: 0, parts: 2, html: '<html><', placeholderId: 'im_3f37647ad28b4fbd' })
    await tick()
    expect(dataOf(msg.blocks[0]).html).toMatch(/\.html$/)
  })

  it('定稿 20 秒后仍没文档：标记未能载入（不截图）；之后文档到了仍会补上', async () => {
    const { send, msg } = setup()
    send({ type: 'turn_final', turnId: 't1', deltas: [{ op: 'upsert', block: W }] })
    send({ type: 'app_frame_miss', turnId: 't1', blockId: 'g-wg-0', placeholderId: 'im_3f37647ad28b4fbd' })
    await tick()
    expect(dataOf(msg.blocks[0])).toEqual(expect.objectContaining({ missing: true }))
    expect(dataOf(msg.blocks[0]).shot).toBeUndefined()
    send(frameMsg({ placeholderId: 'im_3f37647ad28b4fbd' }))
    await tick()
    const d = dataOf(msg.blocks[0])
    expect(d.html).toMatch(/\.html$/)
    expect(d.missing).toBeUndefined()
  })
})
