import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentConfig, AgentTarget, AppSettings, LzBlock, LzMessage, LzTask } from '@shared/types'

vi.mock('../../ipc', () => ({ emit: () => undefined, handle: () => undefined }))
vi.mock('../../store/jsonStore', () => {
  class JsonDoc<T> {
    private v: T
    constructor(_file: string, fallback: T) {
      this.v = JSON.parse(JSON.stringify(fallback))
    }
    get(): T {
      return this.v
    }
    set(v: T): void {
      this.v = v
    }
  }
  return { JsonDoc, dataDir: () => '/tmp/lizhi-test' }
})

import { RunHandle } from '../../agents/runHandle'
import type { IAgentManager, IExecutor } from '../../contracts'
import { TaskService } from '../taskService'
import { ASK_TITLE, NUDGED_NOTICE, isMustTurn, nudgeText, planNoDispatch } from '../nudge'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等待超时')
    await tick()
  }
}

class Exec implements IExecutor {
  goals: string[] = []
  constructor(readonly config: AgentConfig) {}
  status() {
    return { id: this.config.id, online: true, text: 'ok' }
  }
  async test() {
    return this.status()
  }
  run(task: LzTask) {
    this.goals.push(task.goal)
    const h = new RunHandle()
    setTimeout(() => h.finish(true, '完成'), 5)
    return h
  }
  dispose() {}
}

const GROK_ASK =
  '这是你桌面上的一个文本文件，文件名是「日本优选.txt」，我目前看不到它的内容。\n\n请确认是否需要我将文件内容完整展示给你？如果要读取，需要交给本地 Agent 执行吗？'

function env(o: { settings?: Partial<AppSettings>; target?: AgentTarget; reply?: string } = {}) {
  const cfg: AgentConfig = { id: 'ag', name: 'Hermes', driver: 'hermes-api', role: '', enabled: true, isDefault: true, concurrency: 2 }
  const ex = new Exec(cfg)
  const agents: IAgentManager = { list: () => [cfg], executor: () => ex, defaultAgent: () => cfg, registerIpc: () => undefined }
  const listeners: ((m: LzMessage) => void)[] = []
  const messages = new Map<string, LzMessage>()
  const sent: any[] = []
  const other: string[] = []
  let target: AgentTarget = o.target ?? { kind: 'auto' }
  let reply = o.reply ?? '我还是想先问一下。'
  const mk = (p: Partial<LzMessage> & { text: string }): LzMessage => {
    const code = p.taskCode === undefined ? 'C' + Math.random().toString(36).slice(2, 7).toUpperCase().padEnd(5, '0') : p.taskCode
    const { text, ...rest } = p
    const m: LzMessage = {
      id: 'm-' + Math.random().toString(36).slice(2),
      conversationId: 'c1',
      role: 'assistant',
      accountId: 'acc-1',
      status: 'done',
      blocks: [{ kind: 'markdown', id: 'b', text: text.replace(/#__CODE__/g, '#' + code) }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...rest,
      ...(code ? { taskCode: code } : {})
    }
    messages.set(m.id, m)
    return m
  }
  const chat = {
    registerIpc: () => undefined,
    onAssistantDone: (cb: (m: LzMessage) => void) => {
      listeners.push(cb)
      return () => undefined
    },
    appendBlock: (id: string, block: LzBlock) => messages.get(id)?.blocks.push(block),
    getMessage: (id: string) => messages.get(id),
    agentTarget: () => target,
    sendInternal: async (opts: any) => {
      sent.push(opts)
      await tick(5)
      const m = mk({
        text: reply,
        ...(opts.allowTasks ? {} : { taskCode: '' }),
        ...(opts.nudge ? { taskIntent: 'must' as const, nudgeOf: opts.nudge.of, nudgeKind: opts.nudge.kind, ...(opts.nudge.reason ? { intentReason: opts.nudge.reason } : {}) } : {})
      })
      if (!opts.allowTasks) delete m.taskCode
      for (const l of listeners) l(m)
      return m
    },
    updateBlock: (mid: string, bid: string, patch: Partial<LzBlock>) => {
      const m = messages.get(mid)
      const i = m?.blocks.findIndex((b) => b.id === bid) ?? -1
      if (!m || i < 0) return undefined
      m.blocks[i] = { ...m.blocks[i]!, ...patch } as LzBlock
      return m.blocks[i]
    },
    userRequestFor: (mid: string) => {
      let m = messages.get(mid)
      while (m?.nudgeOf) m = messages.get(m.nudgeOf)
      return m ? { userMessageId: 'u', text: '/Users/alice/Desktop/日本优选.txt 这是什么', attachments: [], rootMessageId: m.id } : undefined
    },
    askOtherAi: async (mid: string) => {
      other.push(mid)
      return { ok: true, label: 'Claude · b' }
    }
  }
  const s: AppSettings = { maxRounds: 30, dangerousCommand: 'ask', maxResident: 8, directDispatch: false, devPort: 0, accountGroups: [], ...o.settings }
  const svc = new TaskService({ agents, chat: chat as never, settings: () => s })
  const deliver = (m: LzMessage) => listeners.forEach((l) => l(m))
  const cards = (m: LzMessage) => m.blocks.filter((b): b is Extract<LzBlock, { kind: 'error' }> => b.kind === 'error' && !!b.action)
  return {
    svc,
    ex,
    sent,
    other,
    mk,
    deliver,
    cards,
    messages,
    setTarget: (t: AgentTarget) => (target = t),
    setReply: (t: string) => (reply = t)
  }
}

const mustMsg = (e: ReturnType<typeof env>, text = '【荔枝 · 任务码 6372AT · 必须派单：lizhi-task 代码块第一行写 #6372AT】\n\n' + GROK_ASK) =>
  e.mk({ text, taskIntent: 'must', intentReason: '本机路径' })

describe('纯函数', () => {
  it('isMustTurn：新字段优先；旧消息看任务码行', () => {
    expect(isMustTurn({ taskCode: 'AB12CD', taskIntent: 'must' })).toBe(true)
    expect(isMustTurn({ taskCode: 'AB12CD', taskIntent: 'judge', sentText: '【荔枝 · 任务码 AB12CD · 必须派单：…】' })).toBe(false)
    expect(isMustTurn({ taskCode: 'AB12CD', sentText: '协议…\n【荔枝 · 任务码 AB12CD · 必须派单：lizhi-task 代码块第一行写 #AB12CD】\n\n原话' })).toBe(true)
    expect(isMustTurn({ taskCode: 'AB12CD', sentText: '【荔枝 · 任务码 AB12CD · 如需派单：…】' })).toBe(false)
    expect(isMustTurn({ sentText: '必须派单' })).toBe(false)
  })
  it('planNoDispatch', () => {
    const base = { must: true, stopped: false, round: 0, maxRounds: 30, alreadyNudged: false, asked: false, reason: '本机路径' }
    expect(planNoDispatch(base)).toEqual({ kind: 'nudge' })
    expect(planNoDispatch({ ...base, asked: true })).toEqual({ kind: 'nudge' })
    expect(planNoDispatch({ ...base, stopped: true })).toEqual({ kind: 'none' })
    expect(planNoDispatch({ ...base, alreadyNudged: true })).toEqual({ kind: 'none' })
    expect(planNoDispatch({ ...base, round: 29 }).kind).toBe('must_failed')
    expect(planNoDispatch({ ...base, maxRounds: 1 }).kind).toBe('must_failed')
    expect(planNoDispatch({ ...base, nudgeReply: 'must' })).toMatchObject({ kind: 'must_failed', why: expect.stringContaining('已自动提醒过一次') })
    expect(planNoDispatch({ ...base, nudgeReply: 'confirm' })).toMatchObject({ kind: 'must_failed', why: expect.stringContaining('你已确认') })
    expect(planNoDispatch({ ...base, must: false, asked: true })).toEqual({ kind: 'ask' })
    expect(planNoDispatch({ ...base, must: false })).toEqual({ kind: 'none' })
    expect(nudgeText('本机路径')).toBe('用户已明确要求交给执行 Agent 处理（判定：本机路径）。不要再询问用户，直接输出 lizhi-task 任务单。')
  })
})

describe('必须派单未派 → 自动追发', () => {
  let e: ReturnType<typeof env>
  beforeEach(() => {
    e = env()
  })

  it('Grok 反问、没有任务单：追发一次（同会话同账号、必须派单、计入轮次），挂信息提示；追发后派出任务', async () => {
    e.setReply('好的\n```lizhi-task\n#__CODE__\n{"title":"读文件","goal":"读取 /Users/alice/Desktop/日本优选.txt"}\n```')
    const m = mustMsg(e)
    e.deliver(m)
    expect(e.sent).toHaveLength(1)
    expect(e.sent[0]).toMatchObject({ conversationId: 'c1', accountId: 'acc-1', allowTasks: true, nudge: { of: m.id, kind: 'must', reason: '本机路径' } })
    expect(e.sent[0].text).toBe(nudgeText('本机路径'))
    expect(e.cards(m).map((b) => [b.action, b.message])).toEqual([['nudged', NUDGED_NOTICE]])
    // 必须派单档的反问不挂确认卡
    expect(e.cards(m).some((b) => b.action === 'ask')).toBe(false)
    await until(() => e.svc.list('c1').length === 1)
    const t = e.svc.list('c1')[0]!
    expect(t.round).toBe(1)
    expect(t.goal).toContain('日本优选')
  })

  it('追发后仍没派：追发回复上挂「未派单」卡，不再追发', async () => {
    const m = mustMsg(e)
    e.deliver(m)
    await until(() => e.sent.length === 1 && [...e.messages.values()].some((x) => x.nudgeOf === m.id && e.cards(x).length > 0))
    const r = [...e.messages.values()].find((x) => x.nudgeOf === m.id)!
    expect(e.cards(r).map((b) => b.action)).toEqual(['must_failed'])
    expect(e.cards(r)[0]!.message).toContain('已自动提醒过一次')
    await tick(30)
    expect(e.sent).toHaveLength(1)
  })

  it('不触发：停止派单 / 已派单 / 已追发过 / 由你判断档', async () => {
    e.setTarget({ kind: 'none' })
    e.deliver(mustMsg(e))
    expect(e.sent).toHaveLength(0)
    e.setTarget({ kind: 'auto' })
    // 已派单
    e.deliver(e.mk({ text: '```lizhi-task\n#__CODE__\n{"title":"a","goal":"b"}\n```', taskIntent: 'must', intentReason: '本机路径' }))
    expect(e.sent).toHaveLength(0)
    // 由你判断档没有反问
    e.deliver(e.mk({ text: '这是一个文本文件。', taskIntent: 'judge' }))
    expect(e.sent).toHaveLength(0)
    // 同一条只追发一次（重复送达）
    const m = mustMsg(e)
    e.deliver(m)
    e.deliver(m)
    ;(e.svc as any).handleAssistant({ ...m })
    expect(e.sent).toHaveLength(1)
  })

  it('超最大轮次：不追发，直接挂「未派单」卡', () => {
    const e1 = env({ settings: { maxRounds: 1 } })
    const m = mustMsg(e1)
    e1.deliver(m)
    expect(e1.sent).toHaveLength(0)
    expect(e1.cards(m).map((b) => b.action)).toEqual(['must_failed'])
    expect(e1.cards(m)[0]!.message).toContain('最大协作轮次')
  })

  it('旧消息（没有 taskIntent）按发出去的任务码行判断', () => {
    const m = e.mk({ text: '看不到文件。', taskCode: 'AB12CD', sentText: '【荔枝 · 任务码 AB12CD · 必须派单：lizhi-task 代码块第一行写 #AB12CD】\n\n~/a.txt 是啥' })
    e.deliver(m)
    expect(e.sent).toHaveLength(1)
  })
})

describe('未派单卡按钮（主进程）', () => {
  it('直接交给 Agent：把用户原话派给所选 Agent（自动时用默认），结果写回块，不能重复', async () => {
    const e = env({ settings: { maxRounds: 1 } })
    const m = mustMsg(e)
    e.deliver(m)
    const card = e.cards(m)[0]!
    const r = await e.svc.cardAction(m.id, card.id, 'direct')
    expect(r).toMatchObject({ ok: true, count: 1, text: '已派单给「Hermes」' })
    const t = e.svc.list('c1')[0]!
    expect(t.direct).toBe(true)
    expect(t.goal).toBe('/Users/alice/Desktop/日本优选.txt 这是什么')
    expect(e.cards(m)[0]!.result).toMatchObject({ choice: 'direct', ok: true })
    expect((await e.svc.cardAction(m.id, card.id, 'direct')).ok).toBe(false)
    expect(e.svc.list('c1')).toHaveLength(1)
    // 未派单卡不支持「交给 Agent」（那是确认卡的）
    expect((await e.svc.cardAction(m.id, card.id, 'confirm')).ok).toBe(false)
  })

  it('直接交给 Agent：停止派单时报原因；指定 Agent 时派给它', async () => {
    const e = env({ settings: { maxRounds: 1 } })
    const m = mustMsg(e)
    e.deliver(m)
    const card = e.cards(m)[0]!
    e.setTarget({ kind: 'none' })
    const r = await e.svc.cardAction(m.id, card.id, 'direct')
    expect(r.ok).toBe(false)
    expect(r.text).toContain('停止派单')
    expect(e.cards(m)[0]!.result).toMatchObject({ ok: false })
    e.setTarget({ kind: 'agent', agentId: 'ag' })
    expect((await e.svc.cardAction(m.id, card.id, 'direct')).ok).toBe(true)
  })

  it('换个 AI 再问：交给 ChatService，按最初那条回复找原话', async () => {
    const e = env({ settings: { maxRounds: 1 } })
    const m = mustMsg(e)
    e.deliver(m)
    const r = await e.svc.cardAction(m.id, e.cards(m)[0]!.id, 'other')
    expect(r).toEqual({ ok: true, text: '已发给「Claude · b」' })
    expect(e.other).toEqual([m.id])
  })
})

describe('由你判断档：AI 反问 → 派单确认卡', () => {
  it('挂确认卡；「交给 Agent」给同一个 AI 发必须派单的内部消息，回复里的任务单入队', async () => {
    const e = env()
    const m = e.mk({ text: GROK_ASK, taskIntent: 'judge' })
    e.deliver(m)
    expect(e.sent).toHaveLength(0)
    const card = e.cards(m)[0]!
    expect(card.action).toBe('ask')
    expect(card.title).toBe(ASK_TITLE)
    e.setReply('```lizhi-task\n#__CODE__\n{"title":"读文件","goal":"读取桌面文件"}\n```')
    const r = await e.svc.cardAction(m.id, card.id, 'confirm')
    expect(r).toEqual({ ok: true, text: '已发送，等待 AI 输出任务单' })
    expect(e.sent[0]).toMatchObject({ conversationId: 'c1', accountId: 'acc-1', allowTasks: true, nudge: { of: m.id, kind: 'confirm' } })
    expect(e.sent[0].text).toBe('用户确认交给执行 Agent，请直接输出 lizhi-task 任务单。')
    await until(() => e.svc.list('c1').length === 1)
    expect(e.svc.list('c1')[0]!.round).toBe(1)
    expect((await e.svc.cardAction(m.id, card.id, 'confirm')).ok).toBe(false)
    expect(e.sent).toHaveLength(1)
  })

  it('「不用」：收起卡片；之后不能再点', async () => {
    const e = env()
    const m = e.mk({ text: '要不要让 Hermes 跑一下？', taskIntent: 'judge' })
    e.deliver(m)
    const card = e.cards(m)[0]!
    expect(await e.svc.cardAction(m.id, card.id, 'dismiss')).toEqual({ ok: true, text: '已收起' })
    expect(e.cards(m)[0]!.dismissed).toBe(true)
    expect((await e.svc.cardAction(m.id, card.id, 'confirm')).ok).toBe(false)
    expect(e.sent).toHaveLength(0)
  })

  it('确认后 AI 仍不派：确认回复上挂「未派单」卡', async () => {
    const e = env()
    const m = e.mk({ text: '需要我交给本地 Agent 执行吗？', taskIntent: 'judge' })
    e.deliver(m)
    await e.svc.cardAction(m.id, e.cards(m)[0]!.id, 'confirm')
    await until(() => [...e.messages.values()].some((x) => x.nudgeOf === m.id && e.cards(x).length > 0))
    const r = [...e.messages.values()].find((x) => x.nudgeOf === m.id)!
    expect(e.cards(r)[0]!.action).toBe('must_failed')
    expect(e.cards(r)[0]!.message).toContain('你已确认交给 Agent')
    expect(e.sent).toHaveLength(1)
  })

  it('不挂：只是描述打算 / 问别的事 / 停止派单', () => {
    const e = env()
    const a = e.mk({ text: '我会交给 Agent 执行，稍等。', taskIntent: 'judge' })
    const b = e.mk({ text: '需要我展开讲讲吗？', taskIntent: 'judge' })
    e.deliver(a)
    e.deliver(b)
    expect(e.cards(a)).toHaveLength(0)
    expect(e.cards(b)).toHaveLength(0)
    e.setTarget({ kind: 'none' })
    const c = e.mk({ text: GROK_ASK, taskIntent: 'judge' })
    e.deliver(c)
    expect(e.cards(c)).toHaveLength(0)
  })
})
