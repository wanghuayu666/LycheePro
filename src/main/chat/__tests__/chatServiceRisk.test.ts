/**
 * FIXPLAN #37：发送闸门（国内平台敏感话题强制拦截、长度上限）、风控信号处置（不换号、不追发）、发送账本、来源。
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AccountInfo, LzMessage } from '@shared/types'
import { SendPacer } from '../pacing'

const userData = mkdtempSync(join(tmpdir(), 'lz-chat-risk-'))
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: {},
  ipcMain: { handle: () => undefined, removeHandler: () => undefined }
}))
vi.mock('../../ipc', () => ({ emit: () => undefined, handle: () => undefined }))

const { ChatService } = await import('../chatService')
const HOME = 'https://x.test/app'

class FakeHub {
  sent: { acc: string; text: string }[] = []
  expected: Record<string, string> = {}
  /** send 时先上报风控（不开始回合） */
  riskOnSend?: { kind: string; reason: string }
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
  async request(acc: string, msg: any): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (msg.type === 'probe') return { ok: true, result: { url: HOME, ready: true, generating: false } }
    if (msg.type !== 'send') return { ok: true }
    if (this.riskOnSend) {
      this.svc.onSignal(acc, { type: 'risk', ...this.riskOnSend })
      return { ok: false, error: '发送未确认' }
    }
    this.sent.push({ acc, text: msg.text })
    const id = this.expected[acc]!
    setTimeout(() => {
      this.svc.onTurnStart(acc, id)
      this.svc.onDeltas(id, [{ op: 'upsert', block: { kind: 'markdown', id: 'b', text: '好的' } }], { content: true })
      this.svc.onTurnEnd(acc, id, 200)
      this.svc.onTurnFinal(acc, id)
    }, 5)
    return { ok: true }
  }
}

function setup(accounts: AccountInfo[]) {
  const hub = new FakeHub()
  const risks: { id: string; kind: string; evidence?: string }[] = []
  const suspects: { id: string; kind: string }[] = []
  const ledger: any[] = []
  const svc: any = new ChatService({
    accounts: {
      list: () => accounts,
      get: (id: string) => accounts.find((a) => a.id === id),
      ensure: async () => ({}) as never,
      setStatus: () => undefined,
      setIdentity: () => undefined,
      suspectRisk: (id: string, hit: { kind: string }) => {
        suspects.push({ id, kind: hit.kind })
      },
      applyRisk: (id: string, hit: { kind: string; evidence?: string }) => {
        risks.push({ id, kind: hit.kind, ...(hit.evidence ? { evidence: hit.evidence } : {}) })
        const a = accounts.find((x) => x.id === id)!
        a.status = 'cooldown'
        a.cooldownUntil = Date.now() + 86400_000
        a.autoOff = 'risk'
        return { level: 'hold', kind: hit.kind, reason: 'x', at: Date.now() }
      }
    } as never,
    assets: { pathOf: () => null } as never,
    settings: () => ({ accountGroups: [] }) as never,
    preamble: () => '',
    hub: hub as never,
    pacer: new SendPacer(undefined, undefined, true),
    ledger: { record: (e: unknown) => ledger.push(e) } as never
  })
  hub.svc = svc
  return { svc, hub, risks, ledger, suspects }
}

const mk = (id: string, platform: AccountInfo['platform'], extra: Partial<AccountInfo> = {}): AccountInfo => ({ id, platform, label: id, enabled: true, status: 'ready', visible: false, createdAt: 0, ...extra })

let live: { dispose(): void }[] = []
afterEach(() => {
  for (const s of live) s.dispose()
  live = []
})

async function send(svc: any, cid: string, accountId: string, text: string, source?: string): Promise<LzMessage> {
  return svc.sendAndWait({ conversationId: cid, text, route: { kind: 'account', accountId }, agent: { kind: 'none' } }, false, undefined, undefined, undefined, source)
}

describe('外发闸门：国内平台敏感话题（强制）', () => {
  it('用户手打含节点链接：不发到国内平台、不换号，会话里提示；账本记 blocked', async () => {
    const { svc, hub, ledger } = setup([mk('D', 'deepseek'), mk('C', 'claude')])
    live.push(svc)
    const cid = svc.create().id
    const m = await send(svc, cid, 'D', '帮我看看这些 vmess:// 节点能不能用')
    expect(hub.sent).toHaveLength(0)
    expect(m.status).toBe('error')
    expect(m.error).toContain('内容含敏感话题')
    expect(m.error).toContain('未发送到 DeepSeek')
    expect(ledger.some((e) => e.ev === 'blocked' && e.reason === 'sensitive')).toBe(true)
  })
  it('开发端口（dev）同样拦截，任何来源都不能绕过', async () => {
    const { svc, hub } = setup([mk('D', 'deepseek', { autoOff: undefined })])
    live.push(svc)
    const m = await send(svc, svc.create().id, 'D', '翻墙工具推荐', 'dev')
    expect(hub.sent).toHaveLength(0)
    expect(m.error).toContain('内容含敏感话题')
  })
  it('自动回传（relay）发往国内平台：同样拦截', async () => {
    const { svc, hub } = setup([mk('D', 'deepseek')])
    live.push(svc)
    const cid = svc.create().id
    const m = await svc.sendInternal({ conversationId: cid, accountId: 'D', text: '结果：这是 Clash 订阅，含 trojan 节点', tag: 'lizhi-task-result' })
    expect(hub.sent).toHaveLength(0)
    expect(m.status).toBe('error')
  })
  it('海外平台：同样内容照常发送；账本记 send（只记长度与来源）', async () => {
    const { svc, hub, ledger } = setup([mk('C', 'claude')])
    live.push(svc)
    const m = await send(svc, svc.create().id, 'C', '帮我看看这些 vmess:// 节点能不能用')
    expect(m.status).toBe('done')
    expect(hub.sent).toHaveLength(1)
    const e = ledger.find((x) => x.ev === 'send')
    expect(e).toMatchObject({ accountId: 'C', platform: 'claude', source: 'user' })
    expect(JSON.stringify(e)).not.toContain('vmess')
  })
  it('单条超过平台上限：用户消息拒发', async () => {
    const { svc, hub } = setup([mk('D', 'deepseek')])
    live.push(svc)
    const m = await send(svc, svc.create().id, 'D', '字'.repeat(4100))
    expect(hub.sent).toHaveLength(0)
    expect(m.error).toContain('单条上限 4000')
  })
})

describe('风控信号处置', () => {
  it('发送时撞到风控挑战：调用 applyRisk，不换号重试', async () => {
    const { svc, hub, risks, ledger } = setup([mk('A', 'claude'), mk('B', 'claude')])
    live.push(svc)
    hub.riskOnSend = { kind: 'challenge', reason: '平台要求风控挑战（CHALLENGE_REQUIRED）' }
    const m = await svc.sendAndWait({ conversationId: svc.create().id, text: '你好', route: { kind: 'auto' }, agent: { kind: 'none' } })
    expect(m.status).toBe('error')
    expect(risks).toEqual([{ id: risks[0]!.id, kind: 'challenge' }])
    // 只试了一个账号
    expect(new Set(risks.map((r) => r.id)).size).toBe(1)
    expect(ledger.some((e) => e.ev === 'risk' && e.level === 'hold')).toBe(true)
  })
  it('登录流程中的验证码（需要登录状态）只记账本，不处置', () => {
    const { svc, risks, ledger } = setup([mk('A', 'deepseek', { status: 'needs_login' })])
    live.push(svc)
    svc.onSignal('A', { type: 'risk', kind: 'captcha', reason: '网页要求完成人机验证（数美滑块）' })
    expect(risks).toHaveLength(0)
    expect(ledger.at(-1)).toMatchObject({ ev: 'risk', level: 'ignored' })
  })
  it('禁言信号（平台明确错误码，definitive）：直接 applyRisk(kind=muted)', () => {
    const { svc, risks, suspects } = setup([mk('A', 'deepseek')])
    live.push(svc)
    svc.onSignal('A', { type: 'risk', kind: 'muted', reason: '账号被禁言', until: Date.now() + 1000, definitive: true, endpoint: '/api/v0/chat/completion', source: 'net' })
    expect(risks).toEqual([{ id: 'A', kind: 'muted' }])
    expect(suspects).toHaveLength(0)
  })
})

describe('永久停用二次确认（FIXPLAN #38，所有平台通用）', () => {
  it('ChatGPT 15:59 场景：单一结构化信号 is_deactivated=true → 只记「疑似」，不停用、不打断', () => {
    const { svc, risks, suspects, ledger } = setup([mk('A', 'chatgpt'), mk('B', 'chatgpt')])
    live.push(svc)
    svc.onSignal('A', { type: 'risk', kind: 'banned', reason: '账号已被封禁 / 停用', evidence: 'is_deactivated=true', endpoint: '/backend-api/me', source: 'net' })
    expect(risks).toHaveLength(0)
    expect(suspects).toEqual([{ id: 'A', kind: 'banned' }])
    expect(ledger.at(-1)).toMatchObject({ ev: 'risk', level: 'suspect', endpoint: '/backend-api/me', evidence: 'is_deactivated=true' })
    // 另一个账号的信号不能凑成「第二个信号」
    svc.onSignal('B', { type: 'risk', kind: 'banned', reason: 'x', evidence: 'is_deactivated=true', endpoint: '/backend-api/accounts/check/v4-2023-04-27', source: 'net' })
    expect(risks).toHaveLength(0)
  })
  it('同一接口重复返回不算独立信号', () => {
    const { svc, risks, suspects } = setup([mk('A', 'claude')])
    live.push(svc)
    for (let i = 0; i < 3; i++) svc.onSignal('A', { type: 'risk', kind: 'banned', reason: 'x', evidence: 'is_disabled=true', endpoint: '/api/account', source: 'net' })
    expect(risks).toHaveLength(0)
    expect(suspects).toHaveLength(3)
  })
  it('10 分钟内另一接口（或页面文案）再报 → 确认并永久停用，证据带两个通道', () => {
    const { svc, risks, ledger } = setup([mk('A', 'deepseek')])
    live.push(svc)
    const until = Date.now() + 7 * 86400_000
    svc.onSignal('A', { type: 'risk', kind: 'muted', reason: '账号被禁言', until, evidence: 'mute_until', endpoint: '/api/v0/chat/status', source: 'net' })
    expect(risks).toHaveLength(0)
    svc.onSignal('A', { type: 'risk', kind: 'muted', reason: '账号被禁言', evidence: 'is_muted=true', endpoint: '/api/v0/users/current', source: 'net' })
    expect(risks).toHaveLength(1)
    expect(risks[0]!.kind).toBe('muted')
    expect(risks[0]!.evidence).toContain('/api/v0/chat/status')
    expect(risks[0]!.evidence).toContain('/api/v0/users/current')
    expect(ledger.at(-1)).toMatchObject({ ev: 'risk', level: 'ban' })
  })
  it('接口信号 + 页面文案 → 确认', () => {
    const { svc, risks } = setup([mk('A', 'chatgpt')])
    live.push(svc)
    svc.onSignal('A', { type: 'risk', kind: 'banned', reason: 'x', evidence: 'is_deactivated=true', endpoint: '/backend-api/me', source: 'net' })
    svc.onSignal('A', { type: 'risk', kind: 'banned', reason: '账号已被封禁 / 停用', source: 'page' })
    expect(risks.map((r) => r.kind)).toEqual(['banned'])
  })
  it('超过 10 分钟的旧信号不参与确认', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(Date.parse('Tue 2026-12-01 4:00 PM CST (UTC+08:00)'))
      const { svc, risks, suspects } = setup([mk('A', 'grok')])
      live.push(svc)
      svc.onSignal('A', { type: 'risk', kind: 'banned', reason: 'x', evidence: 'is_banned=true', endpoint: '/rest/a', source: 'net' })
      vi.setSystemTime(Date.parse('Tue 2026-12-01 4:11 PM CST (UTC+08:00)'))
      svc.onSignal('A', { type: 'risk', kind: 'banned', reason: 'x', evidence: 'is_banned=true', endpoint: '/rest/b', source: 'net' })
      expect(risks).toHaveLength(0)
      expect(suspects).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
  it('风控挑战 / 验证码（hold）不需要二次确认', () => {
    const { svc, risks, suspects } = setup([mk('A', 'chatgpt')])
    live.push(svc)
    svc.onSignal('A', { type: 'risk', kind: 'challenge', reason: '平台要求风控挑战', endpoint: '/backend-api/sentinel/chat-requirements', source: 'net' })
    expect(risks.map((r) => r.kind)).toEqual(['challenge'])
    expect(suspects).toHaveLength(0)
  })
  it('出过风控的账号（autoOff）：自动回传拒绝，用户手动指定仍可发', async () => {
    const { svc, hub } = setup([mk('A', 'claude', { autoOff: 'risk' })])
    live.push(svc)
    const cid = svc.create().id
    const r = await svc.sendInternal({ conversationId: cid, accountId: 'A', text: '回传' })
    expect(r.status).toBe('error')
    expect(r.error).toMatch(/恢复自动使用/)
    expect(hub.sent).toHaveLength(0)
    const u = await send(svc, cid, 'A', '你好')
    expect(u.status).toBe('done')
  })
})
