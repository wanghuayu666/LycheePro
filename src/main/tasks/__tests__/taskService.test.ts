import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentConfig, AppSettings, LzMessage, LzTask } from '@shared/types'

const emitted: { name: string; payload: any }[] = []
vi.mock('../../ipc', () => ({
  emit: (name: string, payload: unknown) => emitted.push({ name, payload }),
  handle: () => undefined
}))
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
    update(fn: (v: T) => T | void): T {
      const r = fn(this.v)
      if (r !== undefined) this.v = r as T
      return this.v
    }
  }
  return { JsonDoc, dataDir: () => '/tmp/lizhi-test' }
})

import { RunHandle } from '../../agents/runHandle'
import type { IAgentManager, IChatService, IExecutor } from '../../contracts'
import { TaskService } from '../taskService'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等待超时')
    await tick()
  }
}

/** 按任务 goal 中的关键字模拟执行 */
class FakeExecutor implements IExecutor {
  running = 0
  maxRunning = 0
  prompts: string[] = []
  constructor(readonly config: AgentConfig) {}
  status() {
    return { id: this.config.id, online: true, text: 'ok' }
  }
  async test() {
    return this.status()
  }
  run(task: LzTask, prompt: string) {
    this.prompts.push(prompt)
    const h = new RunHandle()
    this.running++
    this.maxRunning = Math.max(this.maxRunning, this.running)
    const end = (ok: boolean, s: string) => {
      this.running--
      h.finish(ok, s)
    }
    h.cancelHook = () => setTimeout(() => end(false, '任务已取消'), 5)
    void (async () => {
      await tick(10)
      h.emit({ type: 'message', text: '执行' })
      h.emit({ type: 'message', text: '中…' })
      h.emit({ type: 'tool', id: 'x', title: 'shell', status: 'running' })
      h.emit({ type: 'tool', id: 'x', title: 'shell', status: 'done', detail: 'ok' })
      if (task.goal.includes('hang')) return
      if (task.goal.includes('perm')) {
        const ok = await h.askPermission('运行命令：sudo ls')
        if (h.isSettled) return
        return end(ok, ok ? '已执行' : '被拒绝')
      }
      h.emit({ type: 'diff', path: '/w/a.txt', oldText: 'a\n', newText: 'a\nb\n' })
      await tick(10)
      if (task.goal.includes('fail')) return end(false, '出错了')
      end(true, `完成：${task.title}`)
    })()
    return h
  }
  dispose() {}
}

function makeEnv(settings: Partial<AppSettings> = {}, concurrency = 2) {
  const cfg: AgentConfig = { id: 'ag', name: 'DeepSeek Harness', driver: 'acp', role: '写代码', enabled: true, isDefault: true, concurrency }
  const ex = new FakeExecutor(cfg)
  const agents: IAgentManager = {
    list: () => [cfg],
    executor: (id) => (id === 'ag' ? ex : undefined),
    defaultAgent: () => cfg,
    registerIpc: () => undefined
  }
  const listeners: ((m: LzMessage) => void)[] = []
  const blocks: { messageId: string; block: any }[] = []
  const sent: any[] = []
  let replyText = '收到，全部完成。'
  const messages = new Map<string, LzMessage>()
  const chat: IChatService = {
    registerIpc: () => undefined,
    onAssistantDone: (cb) => {
      listeners.push(cb)
      return () => undefined
    },
    appendBlock: (messageId, block) => blocks.push({ messageId, block }),
    getMessage: (id) => messages.get(id),
    sendInternal: async (opts) => {
      sent.push(opts)
      await tick(5)
      // 真实 ChatService：允许继续派单的回传才发任务码
      const m = msg(replyText, opts.conversationId, !!opts.allowTasks)
      // 和真实 ChatService 一样：先触发 onAssistantDone，再 resolve
      for (const l of listeners) l(m)
      return m
    }
  }
  const msg = (text: string, conversationId = 'c1', withCode = true): LzMessage => {
    const code = 'T' + Math.random().toString(36).slice(2, 7).toUpperCase().padEnd(5, '0')
    text = text.replace(/#__CODE__/g, '#' + code)
    const m: LzMessage = {
      ...(withCode ? { taskCode: code } : {}),
      id: 'm-' + Math.random().toString(36).slice(2),
      conversationId,
      role: 'assistant',
      accountId: 'acc-1',
      status: 'done',
      blocks: [{ kind: 'markdown', id: 'b', text }],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
    messages.set(m.id, m)
    return m
  }
  const s: AppSettings = { maxRounds: 30, dangerousCommand: 'ask', maxResident: 8, directDispatch: false, devPort: 0, accountGroups: [], ...settings }
  const svc = new TaskService({ agents, chat, settings: () => s })
  const deliver = (m: LzMessage) => listeners.forEach((l) => l(m))
  return { svc, ex, blocks, sent, msg, deliver, setReply: (t: string) => (replyText = t) }
}

const fence = (obj: unknown) => '思路如下\n```lizhi-task\n#__CODE__\n' + JSON.stringify(obj) + '\n```'

beforeEach(() => {
  emitted.length = 0
})

describe('TaskService', () => {
  it('解析 → 卡片 → 依赖顺序执行 → 回灌同会话同账号 → 继续派单（第 1 轮）', async () => {
    const env = makeEnv()
    const m = env.msg(fence([{ title: 'A', goal: '做 A' }, { title: 'B', goal: '做 B', depends_on: ['A'] }]))
    env.setReply(fence({ title: 'C', goal: '修正' }))
    env.deliver(m)
    const tasks = env.svc.list('c1')
    expect(tasks.map((t) => t.title)).toEqual(['A', 'B'])
    expect(env.blocks.filter((b) => b.messageId === m.id && b.block.kind === 'task')).toHaveLength(2)
    expect(tasks[1].dependsOn).toEqual([tasks[0].id])
    expect(env.svc.get(tasks[1].id)!.status).toBe('queued')
    await until(() => env.sent.length === 1)
    const a = env.svc.get(tasks[0].id)!
    const b = env.svc.get(tasks[1].id)!
    expect(a.status).toBe('done')
    expect(b.status).toBe('done')
    expect(b.startedAt!).toBeGreaterThanOrEqual(a.endedAt!)
    // 流式 message 合并为一个步骤
    expect(a.log.filter((s) => s.kind === 'message').map((s) => s.text)).toEqual(['执行中…'])
    expect(a.log.filter((s) => s.kind === 'tool')).toHaveLength(1)
    expect(a.log.find((s) => s.kind === 'diff')?.text).toContain('+1 -0')
    const fb = env.sent[0]
    expect(fb).toMatchObject({ conversationId: 'c1', accountId: 'acc-1', tag: 'lizhi-task-result' })
    expect(fb.text).toContain('第 1/30 轮')
    expect(fb.text).toContain('完成：A')
    expect(fb.text).toContain('/w/a.txt')
    // 自动回传只发摘要（FIXPLAN #37）：不带 diff、≤1500 字
    expect(fb.text).not.toContain('```diff')
    expect(fb.text.length).toBeLessThanOrEqual(1500)
    // 回复里的新任务单以第 1 轮入队
    await until(() => env.svc.list('c1').length === 3)
    const c = env.svc.list('c1')[2]
    expect(c.round).toBe(1)
    await until(() => env.sent.length === 2)
    expect(env.sent[1].text).toContain('第 2/30 轮')
    expect(emitted.some((e) => e.name === 'tasks:changed')).toBe(true)
    // 执行提示词包含目标与汇报约定
    expect(env.ex.prompts[0]).toContain('做 A')
    expect(env.ex.prompts[0]).toContain('<<<LIZHI_REPORT>>>')
  })

  it('失败的任务使依赖它的任务 skipped，仍然回灌', async () => {
    const env = makeEnv()
    env.deliver(env.msg(fence([{ title: 'A', goal: 'fail' }, { title: 'B', goal: 'x', depends_on: ['A'] }, { title: 'C', goal: 'y', depends_on: ['B'] }])))
    await until(() => env.sent.length === 1)
    const [a, b, c] = env.svc.list('c1')
    expect([a.status, b.status, c.status]).toEqual(['failed', 'skipped', 'skipped'])
    expect(env.sent[0].text).toContain('失败 1，跳过 2')
  })

  it('权限审批：waiting_approval → approve → done', async () => {
    const env = makeEnv()
    env.deliver(env.msg(fence({ title: 'P', goal: 'perm' })))
    const id = env.svc.list()[0].id
    await until(() => env.svc.get(id)!.status === 'waiting_approval')
    const step = env.svc.get(id)!.log.find((s) => s.kind === 'permission')!
    expect(step.status).toBe('pending')
    env.svc.approve(id, step.id, true)
    expect(env.svc.get(id)!.status).toBe('running')
    await until(() => env.svc.get(id)!.status === 'done')
    expect(env.svc.get(id)!.log.find((s) => s.id === step.id)!.status).toBe('done')
  })

  it('Agent 并发上限', async () => {
    const env = makeEnv({}, 1)
    env.deliver(env.msg(fence([{ title: 'A', goal: 'a' }, { title: 'B', goal: 'b' }, { title: 'C', goal: 'c' }])))
    await until(() => env.sent.length === 1)
    expect(env.ex.maxRunning).toBe(1)
  })

  it('maxRounds：到达上限后不再执行新任务单', async () => {
    const env = makeEnv({ maxRounds: 1 })
    env.setReply(fence({ title: 'again', goal: '再来' }))
    env.deliver(env.msg(fence({ title: 'A', goal: 'a' })))
    await until(() => env.sent.length === 1)
    expect(env.sent[0].text).toContain('请不要再输出任务单')
    await until(() => env.blocks.some((b) => b.block.kind === 'error'))
    expect(env.svc.list()).toHaveLength(1)
    expect(env.blocks.find((b) => b.block.kind === 'error')!.block.message).toContain('最大协作轮次')
  })

  it('stopAll：全部取消且不回灌；retry 恢复被跳过的后续任务', async () => {
    const env = makeEnv()
    env.deliver(env.msg(fence([{ title: 'A', goal: 'hang' }, { title: 'B', goal: 'b', depends_on: ['A'] }])))
    const [a, b] = env.svc.list()
    await until(() => env.svc.get(a.id)!.status === 'running')
    env.svc.stopAll()
    expect(env.svc.get(a.id)!.status).toBe('cancelled')
    expect(['cancelled', 'skipped']).toContain(env.svc.get(b.id)!.status)
    await tick(50)
    expect(env.sent).toHaveLength(0)
    expect(env.ex.running).toBe(0)
  })

  it('retry：失败任务重跑并恢复连带跳过的任务', async () => {
    const env = makeEnv()
    env.deliver(env.msg(fence([{ title: 'A', goal: 'fail' }, { title: 'B', goal: 'b', depends_on: ['A'] }])))
    await until(() => env.sent.length === 1)
    const [a, b] = env.svc.list()
    expect(env.svc.get(b.id)!.status).toBe('skipped')
    // 改成能成功（模拟用户修好了环境）
    env.svc.get(a.id)!.goal = 'ok now'
    env.svc.retry(a.id)
    expect(env.svc.get(b.id)!.status).toBe('queued')
    await until(() => env.sent.length === 2)
    expect(env.svc.get(a.id)!.status).toBe('done')
    expect(env.svc.get(b.id)!.status).toBe('done')
  })

  it('cancel 单个任务；未知 Agent 回退默认；解析失败给出错误块；非 done 消息忽略', async () => {
    const env = makeEnv()
    env.deliver(env.msg(fence({ title: 'A', goal: 'hang', agent: '不存在的' })))
    const a = env.svc.list()[0]
    expect(a.agentId).toBe('ag')
    expect(a.log.some((s) => s.text?.includes('改用默认'))).toBe(true)
    await until(() => env.svc.get(a.id)!.status === 'running')
    env.svc.cancel(a.id)
    expect(env.svc.get(a.id)!.status).toBe('cancelled')
    env.deliver(env.msg('```lizhi-task\n#__CODE__\n不是 JSON\n```'))
    expect(env.blocks.some((b) => b.block.kind === 'error' && b.block.message.includes('解析失败'))).toBe(true)
    const streaming = env.msg(fence({ title: 'X', goal: 'x' }))
    streaming.status = 'streaming'
    env.deliver(streaming)
    expect(env.svc.list()).toHaveLength(1)
  })

  it('循环依赖标记失败', () => {
    const env = makeEnv()
    env.deliver(env.msg(fence([{ title: 'A', goal: 'a', depends_on: ['B'] }, { title: 'B', goal: 'b', depends_on: ['A'] }])))
    expect(env.svc.list().map((t) => t.status)).toEqual(['failed', 'failed'])
  })

  it('任务码：没写码 / 写错码 / 协议示例都不派单，同一码只派一次', () => {
    const env = makeEnv()
    env.deliver(env.msg('```lizhi-task\n{"title":"无码","goal":"x"}\n```'))
    env.deliver(env.msg('```lizhi-task\n#ZZZZ99\n{"title":"错码","goal":"x"}\n```'))
    env.deliver(env.msg('```lizhi-task\n#任务码\n[{"title":"初始化项目","goal":"x"}]\n```'))
    expect(env.svc.list()).toHaveLength(0)
    const errs = env.blocks.filter((b) => b.block.kind === 'error').map((b) => b.block.message)
    expect(errs.some((e) => e.includes('没有写本轮任务码'))).toBe(true)
    expect(errs.some((e) => e.includes('任务码不符'))).toBe(true)
    const m = env.msg(fence({ title: 'A', goal: 'hang' }))
    env.deliver(m)
    const again = { ...m, id: m.id + '-dup' }
    env.deliver(again)
    expect(env.svc.list()).toHaveLength(1)
    expect(env.svc.list()[0].code).toBe(`${m.taskCode}-1`)
  })

  it('任务码：只解析网络流原文，网页回显的协议示例不派', () => {
    const env = makeEnv()
    const m = env.msg('【荔枝 · 协作执行协议】\n```lizhi-task\n#__CODE__\n{"title":"回显","goal":"x"}\n```\n【协议结束，以下是用户消息】\n好的')
    m.rawText = '好的，这是纯聊天。'
    env.deliver(m)
    expect(env.svc.list()).toHaveLength(0)
  })
})

describe('TaskService · 占位符任务单', () => {
  const AI = '思路\n```lizhi-task\n#任务码\n[{"title":"分析","goal":"hang"}]\n```'
  it('AI 自写占位符：满足条件时按本轮码自动派单，只留信息提示（无按钮），且只能派一次', () => {
    const env = makeEnv()
    const m = env.msg(AI)
    m.intentReason = '本机路径'
    env.deliver(m)
    expect(env.svc.list().map((t) => t.title)).toEqual(['分析'])
    expect(env.svc.list()[0]!.code).toBe(`${m.taskCode}-1`)
    const errs = env.blocks.filter((b) => b.messageId === m.id && b.block.kind === 'error')
    expect(errs).toHaveLength(1)
    expect(errs[0]!.block.dispatch).toBe(true)
    expect(errs[0]!.block.info).toBe(true)
    expect(errs[0]!.block.message.startsWith('任务码写成了占位符，已按本轮码自动派单')).toBe(true)
    expect(errs[0]!.block.message).toContain(m.taskCode)
    expect(errs[0]!.block.message).toContain('判定：本机路径')
    expect(env.svc.forceDispatch(m.id).ok).toBe(false)
    expect(env.svc.list()).toHaveLength(1)
  })
  it('不满足自动派单条件（停止派单）：提示 +「确认派单」，换回执行 Agent 后可按本轮码派，且只能派一次', () => {
    const env = makeEnv()
    let target: any = { kind: 'none' }
    ;(env.svc as any).deps.chat.agentTarget = () => target
    const m = env.msg(AI)
    env.deliver(m)
    expect(env.svc.list()).toHaveLength(0)
    const errs = env.blocks.filter((b) => b.messageId === m.id && b.block.kind === 'error')
    expect(errs).toHaveLength(1)
    expect(errs[0]!.block.info).toBeUndefined()
    expect(errs[0]!.block.message).toContain('任务单把任务码写成了占位符，未派单')
    expect(errs[0]!.block.message).toContain(m.taskCode)
    target = { kind: 'auto' }
    const r = env.svc.forceDispatch(m.id)
    expect(r).toEqual({ ok: true, count: 1 })
    expect(env.svc.list().map((t) => t.title)).toEqual(['分析'])
    expect(env.svc.forceDispatch(m.id).ok).toBe(false)
    expect(env.svc.list()).toHaveLength(1)
  })
  it('码已用过的占位符任务单：不自动派', () => {
    const env = makeEnv()
    const m = env.msg('```lizhi-task\n#__CODE__\n{"title":"甲","goal":"hang"}\n```')
    env.deliver(m)
    expect(env.svc.list()).toHaveLength(1)
    const again = { ...m, id: 'm-again', blocks: [{ kind: 'markdown' as const, id: 'b', text: AI }] }
    ;(env.svc as any).handleAssistant(again)
    expect(env.svc.list()).toHaveLength(1)
  })
  it('只有一行「#本轮码」、没有 JSON：不报错；真写了坏 JSON 的任务单照旧报错', () => {
    const env = makeEnv()
    const m = env.msg('#__CODE__\n\n我无法访问你的本地文件。')
    env.deliver(m)
    expect(env.blocks.filter((b) => b.messageId === m.id)).toHaveLength(0)
    const bad = env.msg('```lizhi-task\n#__CODE__\n{"title": 坏的\n```')
    env.deliver(bad)
    const errs = env.blocks.filter((b) => b.messageId === bad.id && b.block.kind === 'error')
    expect(errs).toHaveLength(1)
    expect(errs[0]!.block.message).toContain('任务单解析失败')
  })
  it('回显示例：静默，不提示，强制派单也不派', () => {
    const env = makeEnv()
    const m = env.msg('```lizhi-task\n#本轮6位码\n[{"title":"初始化项目","goal":"在 ~/Lizhi/workspace/demo 创建 Vite + React 项目并能启动"}]\n```')
    env.deliver(m)
    expect(env.blocks.filter((b) => b.block.kind === 'error')).toHaveLength(0)
    expect(env.svc.forceDispatch(m.id).ok).toBe(false)
    expect(env.svc.list()).toHaveLength(0)
  })
  it('强制派单仍受「停止派单」与最大轮次约束', () => {
    const env = makeEnv({ maxRounds: 1 })
    const m = env.msg(AI)
    env.deliver(m)
    // 第 0 轮 < 1：可以派；换一条模拟已在第 1 轮
    const m2 = env.msg(AI)
    ;(env.svc as any).handleAssistant(m2, 1)
    const r2 = env.svc.forceDispatch(m2.id)
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('最大协作轮次')
    const noCode = env.msg(AI, 'c1', false)
    expect(env.svc.forceDispatch(noCode.id).ok).toBe(false)
  })
})
