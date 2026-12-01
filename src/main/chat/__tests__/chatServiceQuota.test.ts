import { mkdtempSync } from 'node:fs'
import { SendPacer } from '../pacing'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo, AgentTarget, LzBlock, LzMessage } from '@shared/types'

const userData = mkdtempSync(join(tmpdir(), 'lz-chatq-'))
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: {},
  ipcMain: { handle: () => undefined, removeHandler: () => undefined }
}))
vi.mock('../../ipc', () => ({ emit: () => undefined, handle: () => undefined }))

const { ChatService, echoBlockIds, quotaCard, withQuotaCard, PageWaitTracker, pickQuotaText } = await import('../chatService')

const GROK_HOME = 'https://grok.com/'
const PROMPT = '画一张最近一个月上证指数的走势图，并标出最高点和最低点'

type Probe = { ok: boolean; result?: unknown; error?: string }

/** 假页面：探测结果、回合行为都可配置 */
class FakeHub {
  url: Record<string, string> = {}
  sent: { acc: string; text: string; at: number }[] = []
  expected: Record<string, string> = {}
  requests: string[] = []
  /** 自定义探测；不设时页面一直就绪 */
  probeFn?: (acc: string) => Probe
  /** 该账号上一轮仍未收尾（turnOf 返回它） */
  prevTurn: Record<string, { turnId: string; messageId: string } | undefined> = {}
  /** send 后的回合脚本 */
  onSend?: (acc: string, id: string) => void
  svc: any
  start(): void {}
  dispose(): void {}
  expect(acc: string, id: string): void {
    this.expected[acc] = id
  }
  cancelExpect(): void {}
  turnForMessage(): undefined {
    return undefined
  }
  turnOf(acc: string): { turnId: string; messageId: string } | null {
    return this.prevTurn[acc] ?? null
  }
  async request(acc: string, msg: any): Promise<Probe> {
    this.requests.push(msg.type)
    const cur = this.url[acc] ?? GROK_HOME
    switch (msg.type) {
      case 'probe':
        return this.probeFn ? this.probeFn(acc) : { ok: true, result: { url: cur, ready: true, generating: false } }
      case 'send': {
        this.sent.push({ acc, text: msg.text, at: Date.now() })
        const id = this.expected[acc]!
        setTimeout(() => this.onSend?.(acc, id), 5)
        return { ok: true }
      }
      default:
        return { ok: true }
    }
  }
}

const grokAcc = (id: string): AccountInfo => ({ id, platform: 'grok', label: id, enabled: true, status: 'ready', visible: false, createdAt: 0 })

function setup() {
  const accounts = [grokAcc('G')]
  const statuses: { id: string; status: string; text?: string; until?: number }[] = []
  const hub = new FakeHub()
  const svc: any = new ChatService({
    accounts: {
      list: () => accounts,
      get: (id: string) => accounts.find((a) => a.id === id),
      ensure: async () => ({}) as never,
      setStatus: (id: string, status: string, text?: string, until?: number) => statuses.push({ id, status, ...(text ? { text } : {}), ...(until ? { until } : {}) }),
      setIdentity: () => undefined
    } as never,
    assets: {} as never,
    settings: () => ({ accountGroups: [] }) as never,
    preamble: () => '',
    agentNotice: () => '',
    agentNames: () => [],
    hub: hub as never,
    pacer: new SendPacer(undefined, undefined, true)
  })
  hub.svc = svc
  return { svc, hub, statuses }
}

let live: { dispose(): void }[] = []
afterEach(() => {
  for (const s of live) s.dispose()
  live = []
})

const NONE: AgentTarget = { kind: 'none' }
const send = (svc: any, cid: string, text = PROMPT): Promise<LzMessage> => svc.sendAndWait({ conversationId: cid, text, route: { kind: 'account', accountId: 'G' }, strict: true, agent: NONE })
const errBlocks = (m: LzMessage): Extract<LzBlock, { kind: 'error' }>[] => m.blocks.filter((b): b is Extract<LzBlock, { kind: 'error' }> => b.kind === 'error')

describe('限额提示卡 / 回显（纯函数）', () => {
  it('页面提示卡文字（标题\\n说明）原样作标题 / 说明，按钮打开原网页', () => {
    const c = quotaCard('grok', '免费版限额已达上限\n请稍后重试，或升级以获得更高的限额和高级功能。', 123, 'G', 'https://grok.com/c/x')
    expect(c).toMatchObject({ notice: 'quota', title: '免费版限额已达上限', detail: '请稍后重试，或升级以获得更高的限额和高级功能。', until: 123 })
    expect(c.link).toMatchObject({ label: '升级', accountId: 'G', url: 'https://grok.com/c/x' })
  })
  it('Grok 只有流里的错误文字：用原网页标准文案；其它平台：额度已达上限 + 原文', () => {
    expect(quotaCard('grok', 'Too many requests', undefined, 'G')).toMatchObject({ title: '免费版限额已达上限', detail: '请稍后重试，或升级以获得更高的限额和高级功能。' })
    expect(quotaCard('chatgpt', 'reached your limit', undefined, 'C')).toMatchObject({ title: '额度已达上限', detail: 'reached your limit', link: { label: '查看原网页' } })
  })
  it('withQuotaCard：替换笼统错误，保留派单卡，沿用已有限额卡 id', () => {
    const blocks: LzBlock[] = [
      { kind: 'error', id: 'e1', message: 'Grok 生成失败（incomplete）' },
      { kind: 'error', id: 'd1', message: '派单', dispatch: true },
      { kind: 'error', id: 'q1', message: 'old', notice: 'quota' }
    ]
    const out = withQuotaCard(blocks, quotaCard('grok', undefined, undefined, 'G'))
    expect(out.map((b) => b.id)).toEqual(['d1', 'q1'])
    expect((out[1] as any).title).toBe('免费版限额已达上限')
  })
  it('echoBlockIds：L1 没有正文时，整块出现在发出原文里的 markdown 是回显', () => {
    const sent = `【荔枝 · 本轮直接回答】\n\n${PROMPT}`
    const blocks: LzBlock[] = [
      { kind: 'markdown', id: 'm1', text: PROMPT },
      { kind: 'error', id: 'e1', message: 'x' }
    ]
    expect(echoBlockIds(blocks, sent, '', PROMPT)).toEqual(['m1'])
    // L1 有 AI 正文：不判
    expect(echoBlockIds(blocks, sent, '这是回答', PROMPT)).toEqual([])
    // AI 自己的话不在原文里：不判
    expect(echoBlockIds([{ kind: 'markdown', id: 'm2', text: '上证指数最近一个月最高 3500' }], sent, '', PROMPT)).toEqual([])
    // 很短的巧合片段不判（除非与用户原话完全相同）
    expect(echoBlockIds([{ kind: 'markdown', id: 'm3', text: '上证指数' }], sent, '', PROMPT)).toEqual([])
    expect(echoBlockIds([{ kind: 'markdown', id: 'm4', text: '你好' }], '你好', '', '你好')).toEqual(['m4'])
  })
  it('pickQuotaText：多行的页面提示卡优先', () => {
    expect(pickQuotaText('免费版限额已达上限\n请稍后重试', 'rate limit')).toBe('免费版限额已达上限\n请稍后重试')
    expect(pickQuotaText('rate limit', '免费版限额已达上限\n请稍后重试')).toBe('免费版限额已达上限\n请稍后重试')
    expect(pickQuotaText(undefined, 'x')).toBe('x')
  })
})

describe('网页未就绪的原因（PageWaitTracker）', () => {
  it('一直在生成 / 无响应 / 未到目标页 / 跳转中', () => {
    const t = new PageWaitTracker(0)
    t.probe(1000, { url: 'https://gemini.google.com/app/e7af' }, 'generating')
    t.probe(31_000, { url: 'https://gemini.google.com/app/e7af' }, 'generating')
    expect(t.reason(46_000, '', false)).toMatch(/一直显示正在生成（已 45 秒）/)
    expect(t.navigating(46_000)).toBe(false)
    t.noResponse(47_000, '页面无响应（超时）')
    expect(t.navigating(47_000)).toBe(true)
    expect(t.reason(47_000, '', false)).toMatch(/页面无响应/)
    t.probe(48_000, { url: 'https://gemini.google.com/app' }, 'pred')
    expect(t.reason(48_000, '点了「新对话」但页面仍停在原会话', false)).toBe('点了「新对话」但页面仍停在原会话')
    // 刚报过 hello（页面重新注入）也算跳转中
    expect(t.navigating(50_000, 49_000)).toBe(true)
  })
})

describe('ChatService：Grok 限额', () => {
  it('回显的用户原话不进回复；限额信号 → 提示卡 + 账号冷却 1 小时', async () => {
    const { svc, hub, statuses } = setup()
    live.push(svc)
    hub.onSend = (acc, id) => {
      svc.onTurnStart(acc, id)
      // L1：WebSocket 收尾 status=incomplete（net.ts 拼的笼统错误）；L2：DOM 兜底取到了用户气泡
      svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'error', id: 'k-err', message: 'Grok 生成失败（incomplete）' } }], { content: false })
      svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'markdown', id: 'l2-md', text: PROMPT } }], { content: true })
      // 页面提示卡信号
      svc.onSignal(acc, { type: 'quota', text: '免费版限额已达上限\n请稍后重试，或升级以获得更高的限额和高级功能。' })
      svc.onTurnEnd(acc, id, 200)
      svc.onTurnFinal(acc, id)
    }
    const before = Date.now()
    const m = await send(svc, svc.create().id)
    expect(m.status).toBe('error')
    expect(m.blocks.some((b) => b.kind === 'markdown')).toBe(false)
    const errs = errBlocks(m)
    expect(errs).toHaveLength(1)
    expect(errs[0]).toMatchObject({ notice: 'quota', title: '免费版限额已达上限', detail: '请稍后重试，或升级以获得更高的限额和高级功能。', link: { label: '升级', accountId: 'G' } })
    expect(m.error).toContain('免费版限额已达上限')
    const cd = statuses.find((s) => s.status === 'cooldown')!
    expect(cd.text).toBe('额度受限：免费版限额已达上限')
    expect(cd.until! - before).toBeGreaterThanOrEqual(60 * 60_000 - 1000)
    expect(cd.until! - before).toBeLessThan(60 * 60_000 + 5000)
  })

  it('限额信号晚于收尾到达：刚结束的空回复补画提示卡', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    hub.onSend = (acc, id) => {
      svc.onTurnStart(acc, id)
      svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'error', id: 'k-err', message: 'Grok 生成失败（incomplete）' } }], { content: false })
      svc.onTurnEnd(acc, id, 200)
      svc.onTurnFinal(acc, id)
    }
    const m = await send(svc, svc.create().id)
    svc.onSignal('G', { type: 'quota', text: '免费版限额已达上限\n请稍后重试，或升级以获得更高的限额和高级功能。', until: Date.now() + 2 * 3600_000 })
    const after = svc.getMessage(m.id) as LzMessage
    expect(after.status).toBe('error')
    expect(errBlocks(after)).toHaveLength(1)
    expect(errBlocks(after)[0]!.notice).toBe('quota')
    expect(errBlocks(after)[0]!.until).toBeGreaterThan(Date.now() + 3600_000)
  })
})

describe('ChatService：连续发送时的「网页未就绪」（F3）', () => {
  const okTurn = (svc: any) => (acc: string, id: string) => {
    svc.onTurnStart(acc, id)
    svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'markdown', id: 'b', text: '好的，这是回答' } }], { content: true })
    svc.onTurnEnd(acc, id, 200)
    svc.onTurnFinal(acc, id)
  }

  it('上一轮在该账号上仍在收尾：排队等它结束再发', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    hub.onSend = okTurn(svc)
    const cid = svc.create().id
    const first = await send(svc, cid, '第一条')
    hub.prevTurn['G'] = { turnId: 't-prev', messageId: first.id }
    const t0 = Date.now()
    setTimeout(() => (hub.prevTurn['G'] = undefined), 800)
    const m = await send(svc, cid, '你好')
    expect(m.status).toBe('done')
    expect(hub.sent[1]!.at - t0).toBeGreaterThanOrEqual(750)
  })

  it('旧回合一直没收尾、那条消息早已结束：不排队', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    hub.onSend = okTurn(svc)
    hub.prevTurn['G'] = { turnId: 't-gone', messageId: 'no-such-message' }
    const t0 = Date.now()
    await send(svc, svc.create().id, '你好')
    expect(hub.sent[0]!.at - t0).toBeLessThan(500)
  })

  it('页面在跳转（探测无响应）：超时后宽限等 hello 与输入框，不立即判未就绪', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    const t0 = Date.now()
    hub.probeFn = () => (Date.now() - t0 < 1600 ? { ok: false, error: '页面无响应（超时）' } : { ok: true, result: { url: GROK_HOME, ready: true, generating: false } })
    const p = await svc.waitPage('G', 1000)
    expect(p.url).toBe(GROK_HOME)
  })

  it('页面一直显示正在生成：错误信息带原因', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    hub.probeFn = () => ({ ok: true, result: { url: 'https://grok.com/c/abc', ready: true, generating: true } })
    await expect(svc.waitPage('G', 1200)).rejects.toThrow(/^网页未就绪（https:\/\/grok\.com\/c\/abc）：页面一直显示正在生成/)
  })

  it('页面判断生成早已结束（stale）：重新打开当前会话一次后就绪', async () => {
    const { svc, hub } = setup()
    live.push(svc)
    let reloaded = false
    const orig = hub.request.bind(hub)
    hub.request = async (acc: string, msg: any) => {
      if (msg.type === 'reload_page') reloaded = true
      return orig(acc, msg)
    }
    hub.probeFn = () => ({ ok: true, result: { url: GROK_HOME, ready: true, generating: !reloaded, stale: !reloaded } })
    const p = await svc.waitPage('G', 2000)
    expect(reloaded).toBe(true)
    expect(p.generating).toBe(false)
  }, 15_000)
})
