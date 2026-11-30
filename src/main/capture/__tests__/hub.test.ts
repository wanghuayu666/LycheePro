import { describe, expect, it } from 'vitest'
import type { CapDown, CapUp } from '@shared/capture'
import type { LzDelta, LzMessage } from '@shared/types'
import type { IAccountHost, IAssetStore } from '../../contracts'
import { CaptureHub, type CaptureListener } from '../hub'

function setup() {
  let upCb: ((id: string, m: CapUp) => void) | null = null
  const down: { id: string; msg: CapDown }[] = []
  const accounts = {
    onUp: (cb: (id: string, m: CapUp) => void) => {
      upCb = cb
      return () => undefined
    },
    sendDown: (id: string, msg: CapDown) => down.push({ id, msg }),
    session: () => null,
    webContents: () => null
  } as unknown as IAccountHost
  const assets = {
    putDataUrl: async (d: string) => ({ url: `lizhi-asset://${'a'.repeat(64)}.png`, mime: 'image/png', bytes: d.length }),
    putBuffer: async (b: Buffer) => ({ url: `lizhi-asset://${'b'.repeat(64)}.png`, mime: 'image/png', bytes: b.length }),
    fetch: async () => {
      throw new Error('HTTP 403')
    }
  } as unknown as IAssetStore
  const msg: LzMessage = { id: 'm1', conversationId: 'c', role: 'assistant', status: 'pending', blocks: [], createdAt: 0, updatedAt: 0 }
  const events: { deltas: LzDelta[]; info: unknown }[] = []
  const calls: string[] = []
  const listener: CaptureListener = {
    getMessage: (id) => (id === 'm1' ? msg : undefined),
    onDeltas: (_id, deltas, info) => events.push({ deltas, info }),
    onTurnStart: () => calls.push('start'),
    onTurnEnd: () => calls.push('end'),
    onTurnFinal: () => calls.push('final'),
    onSignal: (_a, m) => calls.push(`sig:${m.type}`)
  }
  const hub = new CaptureHub({ accounts, assets }, listener)
  hub.start()
  const send = (m: CapUp): void => upCb!('acc1', m)
  return { hub, send, msg, events, calls, down }
}

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('CaptureHub', () => {
  it('只绑定荔枝发起的回合；增量应用到消息', () => {
    const { hub, send, msg, events, calls } = setup()
    send({ type: 'turn_start', turnId: 't0', url: 'x' })
    expect(calls).toEqual([]) // 未声明，忽略
    hub.expect('acc1', 'm1')
    send({ type: 'turn_start', turnId: 't1', url: 'x' })
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'markdown', id: 'b1', text: 'he' } }, { op: 'append', id: 'b1', text: 'llo' }] })
    expect(msg.blocks).toEqual([{ kind: 'markdown', id: 'b1', text: 'hello' }])
    expect(events[0]!.deltas.map((d) => d.op)).toEqual(['upsert', 'append'])
    expect(calls).toEqual(['start'])
  })

  it('artifact 的 append 转成整块 upsert 发给渲染进程', () => {
    const { hub, send, events } = setup()
    hub.expect('acc1', 'm1')
    send({ type: 'turn_start', turnId: 't1', url: 'x' })
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'artifact', id: 'a', type: 'html', source: '<p>' } }] })
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'append', id: 'a', text: 'x' }] })
    // 第二次在节流窗口内：本批不发 append
    expect(events[1]?.deltas.some((d) => d.op === 'append') ?? false).toBe(false)
  })

  it('资源：主进程下载失败 → 请页面取 → 置 ready', async () => {
    const { hub, send, msg, down } = setup()
    hub.expect('acc1', 'm1')
    send({ type: 'turn_start', turnId: 't1', url: 'x' })
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'image', id: 'i', asset: { url: '', mime: 'image/png', state: 'pending', sourceId: 'https://x/y.png' } } }] })
    send({ type: 'asset_request', turnId: 't1', blockId: 'i', url: 'https://x/y.png' })
    await tick(20)
    const req = down.find((d) => d.msg.type === 'fetch_asset')
    expect(req).toBeTruthy()
    send({ type: 'reply', reqId: (req!.msg as { reqId: string }).reqId, ok: true, result: { dataUrl: 'data:image/png;base64,AAAA' } })
    await tick(20)
    const b = msg.blocks[0]!
    expect(b.kind === 'image' && b.asset.state).toBe('ready')
    expect(b.kind === 'image' && b.asset.url.startsWith('lizhi-asset://')).toBe(true)
  })

  it('turn_final 按最终序列重排；旧快照 / 截图块原样保留（Pro 不再请求截图）', () => {
    const { hub, send, msg, calls } = setup()
    hub.expect('acc1', 'm1')
    send({ type: 'turn_start', turnId: 't1', url: 'x' })
    send({ type: 'turn_delta', turnId: 't1', deltas: [{ op: 'upsert', block: { kind: 'markdown', id: 'md', text: 'A\n\nB' } }] })
    send({ type: 'turn_end', turnId: 't1', status: 200 })
    send({
      type: 'turn_final',
      turnId: 't1',
      deltas: [
        { op: 'upsert', block: { kind: 'markdown', id: 'md', text: 'A' } },
        { op: 'upsert', block: { kind: 'widget', id: 'w', platform: 'claude', widget: 'chart', data: {} } },
        { op: 'upsert', block: { kind: 'markdown', id: 'md~1', text: 'B' } }
      ]
    })
    expect(msg.blocks.map((b) => b.id)).toEqual(['md', 'w', 'md~1'])
    expect(calls).toEqual(['start', 'end', 'final'])
  })

  it('信号与请求应答', async () => {
    const { hub, send, calls, down } = setup()
    send({ type: 'quota', text: 'limit' })
    expect(calls).toContain('sig:quota')
    const p = hub.request('acc1', { type: 'probe' }, 1000)
    const reqId = (down[0]!.msg as { reqId: string }).reqId
    send({ type: 'reply', reqId, ok: true, result: { ready: true } })
    await expect(p).resolves.toEqual({ ok: true, result: { ready: true } })
  })
})

describe('收尾兜底（纯函数）', () => {
  it('settleRunningTools：运行中的工具 → 未完成并附原因，其它不动', async () => {
    const { settleRunningTools } = await import('../hub')
    const blocks: import('@shared/types').LzBlock[] = [
      { kind: 'tool', id: 't1', name: '生成图片', status: 'running' },
      { kind: 'tool', id: 't2', name: 'python', status: 'done', output: 'ok' },
      { kind: 'tool', id: 't3', name: 'x', status: 'running', output: '半截输出' },
      { kind: 'markdown', id: 'm', text: 'hi' }
    ]
    const changed = settleRunningTools(blocks)
    expect(changed.map((b) => b.id)).toEqual(['t1', 't3'])
    const t1 = blocks[0]!
    expect(t1.kind === 'tool' && t1.status).toBe('incomplete')
    expect(t1.kind === 'tool' && t1.output).toContain('未完成')
    const t3 = blocks[2]!
    expect(t3.kind === 'tool' && t3.output).toBe('半截输出')
    expect(blocks[1]!.kind === 'tool' && (blocks[1] as { status?: string }).status).toBe('done')
  })
})
