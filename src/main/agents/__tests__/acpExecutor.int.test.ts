import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentConfig, LzTask } from '@shared/types'
import type { ExecutorEvent } from '../../contracts'
import { AcpExecutor } from '../acpExecutor'
import { setDangerPolicy } from '../policy'

const AGENT = join(__dirname, 'fake-acp-agent.mjs')

function cfg(over: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id: 'a1',
    name: 'Fake',
    driver: 'acp',
    role: '测试',
    enabled: true,
    isDefault: true,
    command: process.execPath,
    args: [AGENT],
    cwd: mkdtempSync(join(tmpdir(), 'lizhi-acp-')),
    reasoning: 'high',
    model: 'deepseek/deepseek-reasoner',
    permission: 'allow_once',
    concurrency: 2,
    timeoutSec: 60,
    ...over
  }
}

function task(goal = '写文件'): LzTask {
  return { id: 't-' + Math.random().toString(36).slice(2), conversationId: 'c', messageId: 'm', title: '测试', goal, agentId: 'a1', status: 'queued', createdAt: Date.now(), log: [], round: 0 }
}

const executors: AcpExecutor[] = []
afterEach(() => {
  for (const e of executors.splice(0)) e.dispose()
  setDangerPolicy(() => 'ask')
})

describe('AcpExecutor（假 ACP Agent）', () => {
  it('test() 建立连接并识别 Agent', async () => {
    const ex = new AcpExecutor(cfg())
    executors.push(ex)
    const st = await ex.test()
    expect(st.online).toBe(true)
    expect(st.text).toContain('fake-agent')
  })

  it('完整流程：配置项、权限、fs、终端、diff、汇报', async () => {
    const c = cfg()
    const ex = new AcpExecutor(c)
    executors.push(ex)
    const run = ex.run(task(), '请写文件')
    const events: ExecutorEvent[] = []
    run.onEvent((e) => events.push(e))
    const r = await run.done
    expect(r.ok).toBe(true)
    expect(r.summary).toContain('完成了')
    const msg = events.filter((e) => e.type === 'message').map((e) => (e as any).text).join('')
    // 推理强度 high → 'high'；模型 provider/model → JSON 数组取值
    expect(msg).toContain('"reasoning_effort":"high"')
    expect(msg).toContain('deepseek-reasoner')
    expect(msg).toContain('perm=yes')
    expect(msg).toContain('read=line2')
    expect(msg).toContain('term=hi-2')
    expect(msg).toContain('exit=3')
    expect(events.some((e) => e.type === 'plan' && e.entries.length === 2)).toBe(true)
    expect(events.some((e) => e.type === 'thinking')).toBe(true)
    const tools = events.filter((e) => e.type === 'tool') as Extract<ExecutorEvent, { type: 'tool' }>[]
    expect(tools.some((t) => t.id === 't1' && t.status === 'done')).toBe(true)
    const diffs = events.filter((e) => e.type === 'diff') as Extract<ExecutorEvent, { type: 'diff' }>[]
    expect(diffs.map((d) => d.path.split('/').pop())).toEqual(expect.arrayContaining(['hello.txt', 'agent-edit.txt']))
    expect(readFileSync(join(c.cwd!, 'hello.txt'), 'utf8')).toBe('line1\nline2\nline3\n')
  })

  it('取消：session/cancel 后以 cancelled 结束', async () => {
    const ex = new AcpExecutor(cfg())
    executors.push(ex)
    const run = ex.run(task(), 'SLOW')
    const got: ExecutorEvent[] = []
    run.onEvent((e) => got.push(e))
    await new Promise<void>((res) => {
      const t = setInterval(() => {
        if (got.some((e) => e.type === 'message')) {
          clearInterval(t)
          res()
        }
      }, 20)
    })
    run.cancel()
    const r = await run.done
    expect(r.ok).toBe(false)
    expect(r.summary).toContain('取消')
  })

  it('危险命令：allow_once 策略 + 全局 ask → 产生 permission 事件，拒绝后 Agent 收到 reject', async () => {
    setDangerPolicy(() => 'ask')
    const ex = new AcpExecutor(cfg())
    executors.push(ex)
    const run = ex.run(task(), 'DANGER')
    run.onEvent((e) => {
      if (e.type === 'permission') {
        expect(e.title).toContain('rm -rf')
        run.respond(e.id, false)
      }
    })
    const r = await run.done
    expect(r.summary).toContain('permission=no')
  })

  it('危险命令：全局 allow_once → 自动允许', async () => {
    setDangerPolicy(() => 'allow_once')
    const ex = new AcpExecutor(cfg())
    executors.push(ex)
    const run = ex.run(task(), 'DANGER')
    let asked = false
    run.onEvent((e) => {
      if (e.type === 'permission') asked = true
    })
    const r = await run.done
    expect(asked).toBe(false)
    expect(r.summary).toContain('permission=yes')
  })

  it('客户端终端执行危险命令需审批，拒绝则 terminal/create 报错', async () => {
    const ex = new AcpExecutor(cfg())
    executors.push(ex)
    const run = ex.run(task(), 'TERM')
    run.onEvent((e) => {
      if (e.type === 'permission') run.respond(e.id, false)
    })
    const r = await run.done
    expect(r.summary).toContain('term-error=')
  })

  it('ask 策略：普通权限也要人工审批', async () => {
    const ex = new AcpExecutor(cfg({ permission: 'ask' }))
    executors.push(ex)
    const run = ex.run(task(), '写文件')
    let n = 0
    run.onEvent((e) => {
      if (e.type === 'permission') {
        n++
        run.respond(e.id, true)
      }
    })
    const r = await run.done
    expect(n).toBeGreaterThanOrEqual(1)
    expect(r.ok).toBe(true)
  })

  it('并发：一个进程多个会话', async () => {
    const ex = new AcpExecutor(cfg({ concurrency: 2 }))
    executors.push(ex)
    const [a, b] = [ex.run(task(), '一'), ex.run(task(), '二')]
    const [ra, rb] = await Promise.all([a.done, b.done])
    expect(ra.ok && rb.ok).toBe(true)
  })

  it('找不到命令时离线', async () => {
    const ex = new AcpExecutor(cfg({ command: '/nonexistent/acp-agent' }))
    executors.push(ex)
    expect(ex.status().online).toBe(false)
    const r = await ex.run(task(), 'x').done
    expect(r.ok).toBe(false)
  })
})
