import { mkdtempSync } from 'node:fs'
import { SendPacer } from '../pacing'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo, AgentTarget, LzMessage } from '@shared/types'

const userData = mkdtempSync(join(tmpdir(), 'lz-chat-'))
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: {},
  ipcMain: { handle: () => undefined, removeHandler: () => undefined }
}))
vi.mock('../../ipc', () => ({ emit: () => undefined, handle: () => undefined }))

const { ChatService, announcedFor, planAnnounce } = await import('../chatService')

const PRE = '【荔枝 · 协作执行协议（测试）】'
const NOTICE = '【荔枝 · 执行端变更】（测试）'
const HOME = 'https://gemini.google.com/app'

/** 假页面：每个账号一个地址；send 时按设定回调回合开始 / 结束 */
class FakeHub {
  url: Record<string, string> = {}
  sent: { acc: string; text: string }[] = []
  expected: Record<string, string> = {}
  /** 下一次 send 失败 */
  failNext = false
  /** 下一次 send 后页面实际落在的线程（不设则续聊原线程 / 新对话生成新线程） */
  landOn?: string
  /** open_thread 打开后又跳回首页（Gemini 现象） */
  bounceAfterOpen = false
  svc: any
  private n = 0
  start(): void {}
  dispose(): void {}
  expect(acc: string, id: string): void {
    this.expected[acc] = id
  }
  cancelExpect(): void {}
  turnForMessage(): undefined {
    return undefined
  }
  async request(acc: string, msg: any): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const cur = this.url[acc] ?? HOME
    switch (msg.type) {
      case 'probe':
        return { ok: true, result: { url: cur, ready: true, generating: false } }
      case 'open_thread':
        this.url[acc] = msg.url
        if (this.bounceAfterOpen) setTimeout(() => (this.url[acc] = HOME), 200)
        return { ok: true }
      case 'new_chat':
        this.url[acc] = HOME
        return { ok: true }
      case 'send': {
        if (this.failNext) {
          this.failNext = false
          return { ok: false, error: '发送未确认' }
        }
        this.sent.push({ acc, text: msg.text })
        const id = this.expected[acc]!
        const land = this.landOn ?? (/\/app\/[0-9a-f]{6,}/.test(cur) ? cur : `${HOME}/${(0xabc000 + ++this.n).toString(16)}`)
        this.landOn = undefined
        setTimeout(() => {
          this.svc.onTurnStart(acc, id)
          this.url[acc] = land
          this.svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'markdown', id: 'b', text: '好的' } }], { content: true, nativeUrl: land })
          this.svc.onTurnEnd(acc, id, 200, land)
          this.svc.onTurnFinal(acc, id)
        }, 5)
        return { ok: true }
      }
      default:
        return { ok: true }
    }
  }
}

const acc = (id: string): AccountInfo => ({ id, platform: 'gemini', label: id, enabled: true, status: 'ready', visible: false, createdAt: 0 })

function setup() {
  const accounts = [acc('A'), acc('B')]
  const hub = new FakeHub()
  const svc: any = new ChatService({
    accounts: {
      list: () => accounts,
      get: (id: string) => accounts.find((a) => a.id === id),
      ensure: async () => ({}) as never,
      setStatus: () => undefined,
      setIdentity: () => undefined
    } as never,
    assets: {} as never,
    settings: () => ({ accountGroups: [] }) as never,
    preamble: () => PRE,
    agentNotice: () => NOTICE,
    agentNames: () => ['Hermes'],
    hub: hub as never,
    pacer: new SendPacer(undefined, undefined, true)
  })
  hub.svc = svc
  return { svc, hub }
}

let live: { dispose(): void }[] = []
afterEach(() => {
  for (const s of live) s.dispose()
  live = []
})

const AUTO: AgentTarget = { kind: 'auto' }
const PIN: AgentTarget = { kind: 'agent', agentId: 'x' }
/** 必须派单档的原话（本机路径） */
const MUST = '看看 ~/a.txt'

async function send(svc: any, conversationId: string, accountId: string, agent: AgentTarget, text = '你好'): Promise<LzMessage> {
  return svc.sendAndWait({ conversationId, text, route: { kind: 'account', accountId }, strict: true, agent })
}

describe('按账号决定附什么（纯函数）', () => {
  it('planAnnounce', () => {
    expect(planAnnounce({ key: 'auto', agentKind: 'auto', freshThread: true, age: 3 })).toEqual({ prefix: 'preamble', next: { announced: 'auto', age: 0 } })
    expect(planAnnounce({ key: 'none', agentKind: 'none', freshThread: true, age: 0 }).prefix).toBe('none')
    expect(planAnnounce({ key: 'auto', agentKind: 'auto', freshThread: false, age: 0 }).prefix).toBe('preamble')
    expect(planAnnounce({ key: 'auto', agentKind: 'auto', freshThread: false, announced: 'none', age: 0 }).prefix).toBe('preamble')
    expect(planAnnounce({ key: 'agent:x', agentKind: 'agent', freshThread: false, announced: 'auto', age: 2 })).toEqual({ prefix: 'notice', next: { announced: 'agent:x', age: 2 } })
    expect(planAnnounce({ key: 'auto', agentKind: 'auto', freshThread: false, announced: 'auto', age: 10 }).prefix).toBe('preamble')
    expect(planAnnounce({ key: 'auto', agentKind: 'auto', freshThread: false, announced: 'auto', age: 4 })).toEqual({ prefix: 'none', next: { announced: 'auto', age: 5 } })
    expect(planAnnounce({ key: 'none', agentKind: 'none', freshThread: false, announced: 'auto', age: 1 }).prefix).toBe('notice')
    expect(planAnnounce({ key: 'none', agentKind: 'none', freshThread: false, announced: 'none', age: 1 }).prefix).toBe('none')
  })
  it('旧字段兼容：只沿用「停止派单」，其余视为未知', () => {
    expect(announcedFor({ agentAnnounced: 'agent:h' }, 'A')).toBeUndefined()
    expect(announcedFor({ agentAnnounced: 'none' }, 'A')).toBe('none')
    expect(announcedFor({ agentAnnounced: 'none', agentAnnouncedBy: { A: 'unknown' } }, 'A')).toBeUndefined()
    expect(announcedFor({ agentAnnouncedBy: { A: 'auto' } }, 'A')).toBe('auto')
  })
})

describe('ChatService：按账号告知执行端', () => {
  it('只在确需派单时附协作前言（FIXPLAN #37）：由你判断档不附前言、不发码，账号仍记为不知道协议', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    const m = await send(svc, cid, 'A', AUTO)
    expect(hub.sent[0]!.text).toBe('你好')
    expect(m.taskCode).toBeUndefined()
    expect(svc.conversations().find((c: any) => c.id === cid).agentAnnouncedBy?.A).toBeUndefined()
    await send(svc, cid, 'A', AUTO, MUST)
    expect(hub.sent[1]!.text.startsWith(PRE)).toBe(true)
    expect(hub.sent[1]!.text).toMatch(/必须派单/)
  })
  it('换执行端后，每个账号都收到变更说明；之后不再重复', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    await send(svc, cid, 'A', AUTO, MUST)
    await send(svc, cid, 'B', AUTO, MUST)
    expect(hub.sent[0]!.text.startsWith(PRE)).toBe(true)
    expect(hub.sent[1]!.text.startsWith(PRE)).toBe(true)
    await send(svc, cid, 'A', PIN, MUST)
    await send(svc, cid, 'B', PIN, MUST)
    expect(hub.sent[2]!.text.startsWith(NOTICE)).toBe(true)
    expect(hub.sent[3]!.text.startsWith(NOTICE)).toBe(true)
    await send(svc, cid, 'B', PIN, MUST)
    expect(hub.sent[4]!.text.startsWith('【荔枝 · 任务码')).toBe(true)
    const conv = svc.conversations().find((c: any) => c.id === cid)
    expect(conv.agentAnnouncedBy).toEqual({ A: 'agent:x', B: 'agent:x' })
    expect(conv.protoAgeBy).toEqual({ A: 0, B: 1 })
  })

  it('发送失败不记，下次重发变更说明', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    await send(svc, cid, 'A', AUTO, MUST)
    hub.failNext = true
    const failed = await send(svc, cid, 'A', PIN, MUST)
    expect(failed.status).toBe('error')
    expect(svc.conversations().find((c: any) => c.id === cid).agentAnnouncedBy).toEqual({ A: 'auto' })
    await send(svc, cid, 'A', PIN, MUST)
    expect(hub.sent.at(-1)!.text.startsWith(NOTICE)).toBe(true)
  })

  it('发送后落到另一个线程：下一次补发完整协议', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    await send(svc, cid, 'A', AUTO, MUST)
    hub.landOn = `${HOME}/fff999`
    const m = await send(svc, cid, 'A', AUTO, MUST)
    expect(hub.sent[1]!.text.startsWith('【荔枝 · 任务码')).toBe(true)
    expect(m.nativeUrl).toBe(`${HOME}/fff999`)
    const conv = svc.conversations().find((c: any) => c.id === cid)
    expect(conv.agentAnnouncedBy.A).toBe('unknown')
    expect(conv.nativeThreads.A).toBe(`${HOME}/fff999`)
    await send(svc, cid, 'A', AUTO, MUST)
    expect(hub.sent[2]!.text.startsWith(PRE)).toBe(true)
  })

  it('打开原线程后页面又跳回首页：本轮直接按新线程附完整协议', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    await send(svc, cid, 'A', AUTO, MUST)
    hub.url.A = HOME
    hub.bounceAfterOpen = true
    await send(svc, cid, 'A', AUTO, MUST)
    expect(hub.sent[1]!.text.startsWith(PRE)).toBe(true)
  })

  it('判定原因写进消息', async () => {
    const { svc } = setup()
    live.push(svc)
    const cid = svc.create().id
    const m = await send(svc, cid, 'A', AUTO, '/Users/alice/Desktop/count_ui_images.py 这是啥')
    expect(m.intentReason).toBe('本机路径')
    expect(m.sentText).toContain(`必须派单：lizhi-task 代码块第一行写 #${m.taskCode}`)
  })
})

describe('ChatService：派单提醒（内部消息）', () => {
  it('nudge：必须派单码、记下被提醒的消息、内部消息标为荔枝提醒、带判定原因', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    const first = await send(svc, cid, 'A', AUTO, '/Users/alice/Desktop/日本优选.txt 这是什么')
    expect(first.taskIntent).toBe('must')
    expect(first.intentReason).toBe('本机路径')
    const reply: LzMessage = await svc.sendInternal({ conversationId: cid, accountId: 'A', text: '提醒', allowTasks: true, nudge: { of: first.id, kind: 'must', reason: '本机路径' } })
    expect(hub.sent.at(-1)!.text).toMatch(/^【荔枝 · 任务码 [A-Z0-9]{6} · 必须派单/)
    expect(reply.taskIntent).toBe('must')
    expect(reply.nudgeOf).toBe(first.id)
    expect(reply.nudgeKind).toBe('must')
    expect(reply.intentReason).toBe('本机路径')
    const msgs: LzMessage[] = svc.messages(cid)
    expect(msgs.filter((m) => m.role === 'user').map((m) => m.lizhiNote)).toEqual([undefined, 'nudge'])
    // 用户原话顺着 nudgeOf 找回最初那条
    expect(svc.userRequestFor(reply.id)).toMatchObject({ text: '/Users/alice/Desktop/日本优选.txt 这是什么', rootMessageId: first.id })
  })

  it('普通回传仍按「由你判断」发码；updateBlock 改写块', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    const first = await send(svc, cid, 'A', AUTO)
    // 由你判断档且账号不知道协议：不附前言、不发码（FIXPLAN #37）
    expect(first.taskIntent).toBeUndefined()
    await svc.sendInternal({ conversationId: cid, accountId: 'A', text: '回传', allowTasks: true })
    expect(hub.sent.at(-1)!.text).toMatch(/如需派单/)
    svc.appendBlock(first.id, { kind: 'error', id: 'k', message: 'x', dispatch: true, action: 'ask' })
    const b = svc.updateBlock(first.id, 'k', { dismissed: true })
    expect(b).toMatchObject({ kind: 'error', id: 'k', action: 'ask', dismissed: true })
    expect(svc.updateBlock(first.id, 'nope', {})).toBeUndefined()
  })

  it('换个 AI 再问：发给另一个可用账号，原话不变', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const cid = svc.create().id
    const first = await send(svc, cid, 'A', AUTO, '看看 ~/a.txt')
    const r = await svc.askOtherAi(first.id)
    expect(r.ok).toBe(true)
    await new Promise((res) => setTimeout(res, 300))
    const last = hub.sent.at(-1)!
    expect(last.acc).toBe('B')
    expect(last.text.endsWith('看看 ~/a.txt')).toBe(true)
  })
})
