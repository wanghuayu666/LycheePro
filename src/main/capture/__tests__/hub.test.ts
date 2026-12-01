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

describe('CaptureHub 可信输入', () => {
  function fakeWc(attached = true) {
    const cdp: { method: string; params: Record<string, unknown> }[] = []
    const inserted: string[] = []
    const events: unknown[] = []
    let focusCalls = 0
    const wc = {
      isDestroyed: () => false,
      focus: () => {
        focusCalls++
      },
      insertText: async (t: string) => {
        inserted.push(t)
      },
      sendInputEvent: (e: unknown) => events.push(e),
      debugger: {
        isAttached: () => attached,
        sendCommand: async (method: string, params: Record<string, unknown> = {}) => {
          cdp.push({ method, params })
          return {}
        }
      }
    }
    return { wc, cdp, inserted, events, focusCalls: () => focusCalls }
  }

  function setupInput(attached = true) {
    let upCb: ((id: string, m: CapUp) => void) | null = null
    const down: { id: string; msg: CapDown }[] = []
    const f = fakeWc(attached)
    const accounts = {
      onUp: (cb: (id: string, m: CapUp) => void) => {
        upCb = cb
        return () => undefined
      },
      sendDown: (id: string, msg: CapDown) => down.push({ id, msg }),
      session: () => null,
      webContents: () => f.wc
    } as unknown as IAccountHost
    const listener = { getMessage: () => undefined, onDeltas: () => undefined, onTurnStart: () => undefined, onTurnEnd: () => undefined, onTurnFinal: () => undefined, onSignal: () => undefined } as CaptureListener
    const hub = new CaptureHub({ accounts, assets: {} as IAssetStore }, listener)
    hub.start()
    return { send: (m: CapUp) => upCb!('acc1', m), down, ...f }
  }

  const waitReply = async (down: { msg: CapDown }[], n = 1): Promise<void> => {
    for (let i = 0; i < 400 && down.filter((d) => d.msg.type === 'host_reply').length < n; i++) await tick(10)
  }

  it('多行文字：行间可信 Shift+Enter，insertText 不含换行（中文按 1–3 字上屏），不调 webContents.focus', async () => {
    const s = setupInput(true)
    s.send({ type: 'input_request', reqId: 'r1', action: 'type_text', text: '第一行\n第二行' })
    await waitReply(s.down)
    expect(s.down.at(-1)!.msg).toMatchObject({ type: 'host_reply', reqId: 'r1', ok: true })
    expect(s.inserted.join('')).toBe('第一行第二行')
    expect(s.inserted.every((t) => !t.includes('\n') && Array.from(t).length <= 3)).toBe(true)
    expect(s.focusCalls()).toBe(0)
    const keys = s.cdp.filter((c) => c.method === 'Input.dispatchKeyEvent')
    expect(keys.map((k) => k.params.type)).toEqual(['keyDown', 'keyUp'])
    expect(keys[0]!.params).toMatchObject({ key: 'Enter', modifiers: 8 })
    expect(s.cdp[0]).toEqual({ method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } })
  })

  it('insert_text 遇换行同样按行插入', async () => {
    const s = setupInput(true)
    s.send({ type: 'input_request', reqId: 'r2', action: 'insert_text', text: 'a\n\nb' })
    await waitReply(s.down)
    expect(s.inserted).toEqual(['a', 'b'])
    expect(s.cdp.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyDown').length).toBe(2)
  })

  it('无调试协议：按键退回 sendInputEvent 带 shift 修饰，仍不调 focus', async () => {
    const s = setupInput(false)
    s.send({ type: 'input_request', reqId: 'r3', action: 'type_text', text: 'x\ny' })
    await waitReply(s.down)
    expect(s.inserted).toEqual(['x', 'y'])
    expect(s.focusCalls()).toBe(0)
    expect(s.events).toEqual([
      { type: 'keyDown', keyCode: 'Return', modifiers: ['shift'] },
      { type: 'char', keyCode: '\r', modifiers: ['shift'] },
      { type: 'keyUp', keyCode: 'Return', modifiers: ['shift'] }
    ])
  })

  it('页面报告 hidden：不开焦点仿真（不制造「hidden + 有焦点」）', async () => {
    const s = setupInput(true)
    s.send({ type: 'input_request', reqId: 'r5', action: 'key', key: 'Enter', hidden: true })
    await waitReply(s.down)
    expect(s.cdp.some((c) => c.method === 'Emulation.setFocusEmulationEnabled')).toBe(false)
    expect(s.cdp.some((c) => c.method === 'Input.dispatchKeyEvent')).toBe(true)
  })

  it('回车发送走 CDP 无修饰', async () => {
    const s = setupInput(true)
    s.send({ type: 'input_request', reqId: 'r4', action: 'key', key: 'Enter' })
    await waitReply(s.down)
    expect(s.focusCalls()).toBe(0)
    const keys = s.cdp.filter((c) => c.method === 'Input.dispatchKeyEvent')
    expect(keys[0]!.params).toMatchObject({ type: 'keyDown', key: 'Enter', modifiers: 0 })
  })
})
