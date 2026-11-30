import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentConfig, LzTask } from '@shared/types'
import { AcpExecutor } from '../acpExecutor'
import { HermesExecutor } from '../hermesExecutor'
import { classifyModelError, hasPassphrase, newPassphrase, pingPrompt, type ModelOutcome } from '../health'

const AGENT = join(__dirname, 'fake-acp-agent.mjs')

describe('health 工具函数', () => {
  it('口令与提示', () => {
    const p = newPassphrase()
    expect(p).toMatch(/^LZ-[A-Z2-9]{4}$/)
    expect(pingPrompt(p)).toContain(`只回复 ${p}`)
    expect(pingPrompt(p)).toContain('不要调用任何工具')
    expect(hasPassphrase(`好的：**${p.toLowerCase()}**`, p)).toBe(true)
    expect(hasPassphrase('你好', p)).toBe(false)
  })
  it('错误归类', () => {
    expect(classifyModelError('x', 401)).toBe('API Key 无效')
    expect(classifyModelError('Incorrect API key provided')).toBe('API Key 无效')
    expect(classifyModelError('x', 429)).toBe('模型额度不足')
    expect(classifyModelError('insufficient_quota')).toBe('模型额度不足')
    expect(classifyModelError('request timed out')).toBe('模型超时')
    expect(classifyModelError('boom', 500)).toBe('模型报错：boom')
    expect(classifyModelError('任务已取消')).toBeNull()
  })
})

/* ------------------------------ ACP ------------------------------ */

function acpCfg(extra: string[] = []): AgentConfig {
  return {
    id: 'a1',
    name: 'Fake',
    driver: 'acp',
    role: '测试',
    enabled: true,
    isDefault: true,
    command: process.execPath,
    args: [AGENT, ...extra],
    cwd: mkdtempSync(join(tmpdir(), 'lizhi-acp-')),
    model: 'deepseek/deepseek-reasoner',
    permission: 'allow_once',
    concurrency: 2,
    timeoutSec: 60
  }
}

const acps: AcpExecutor[] = []
afterEach(() => {
  for (const e of acps.splice(0)) e.dispose()
  vi.unstubAllGlobals()
})

function acp(extra: string[] = [], opts: ConstructorParameters<typeof AcpExecutor>[1] = {}): AcpExecutor {
  const healthDir = mkdtempSync(join(tmpdir(), 'lizhi-hc-'))
  const ex = new AcpExecutor(acpCfg(extra), { healthDir: () => healthDir, ...opts })
  acps.push(ex)
  return ex
}

describe('AcpExecutor.ping（假 ACP Agent）', () => {
  it('回答含口令 → ok，带模型名与耗时；会话结束后不留', async () => {
    const ex = acp()
    const r = await ex.ping()
    expect(r.ok).toBe(true)
    expect(r.model).toBe('deepseek/deepseek-reasoner')
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect((ex as any).sessions.size).toBe(0)
  })
  it('答非所问 → 回答不符', async () => {
    const r = await acp(['--ping-wrong']).ping()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('回答不符')
  })
  it('服务商 Key 无效 → API Key 无效', async () => {
    const r = await acp(['--ping-error']).ping()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('API Key 无效')
  })
  it('权限请求一律拒绝，拒绝后仍能答对', async () => {
    const r = await acp(['--ping-perm']).ping()
    expect(r.ok).toBe(true)
  })
  it('超时 → 模型超时', async () => {
    const r = await acp(['--ping-slow'], { pingTimeoutMs: 600 }).ping()
    expect(r.ok).toBe(false)
    expect(r.error).toBe('模型超时')
  })
  it('启动器不存在 → 不调用', async () => {
    const ex = new AcpExecutor({ ...acpCfg(), command: '/no/such/agent' })
    acps.push(ex)
    expect(ex.configured()).toBe(false)
    const r = await ex.ping()
    expect(r.ok).toBe(false)
    expect(r.error).toContain('找不到命令')
  })
  it('被动刷新：真实任务正常结束报告 ok；服务商报错报告 error', async () => {
    const outs: ModelOutcome[] = []
    const task = (): LzTask => ({ id: 't' + Math.random(), conversationId: 'c', messageId: 'm', title: 't', goal: 'g', agentId: 'a1', status: 'queued', createdAt: Date.now(), log: [], round: 0 })
    const ok = acp([], { onModelOutcome: (o) => outs.push(o) })
    expect((await ok.run(task(), '请写文件').done).ok).toBe(true)
    expect(outs).toEqual([{ ok: true, model: 'deepseek/deepseek-reasoner' }])
    const bad = acp(['--task-error'], { onModelOutcome: (o) => outs.push(o) })
    expect((await bad.run(task(), '请写文件').done).ok).toBe(false)
    expect(outs[1]).toMatchObject({ ok: false })
    expect((outs[1] as any).error).toContain('模型额度不足')
  })
})

/* ------------------------------ Hermes ------------------------------ */

function hermesCfg(): AgentConfig {
  return { id: 'h1', name: 'Hermes', driver: 'hermes-api', role: '', enabled: true, isDefault: false, baseUrl: 'http://10.9.9.9:8642', model: '', permission: 'allow_once', concurrency: 1, timeoutSec: 60 }
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>
function mockFetch(h: Handler) {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal('fetch', async (u: string, init: RequestInit = {}) => {
    const url = String(u).replace('http://10.9.9.9:8642', '')
    calls.push({ url, init })
    return h(url, init)
  })
  return calls
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } })
const sse = (frames: [string, unknown][]) =>
  new Response(frames.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream', 'X-Hermes-Run-Id': 'r1' } })
const passOf = (init: RequestInit) => /LZ-[A-Z0-9]{4}/.exec(String(JSON.parse(String(init.body)).message ?? JSON.parse(String(init.body)).messages?.[0]?.content))![0]

describe('HermesExecutor.ping（mock fetch）', () => {
  it('会话接口：答对口令 → ok，会话键 lizhi-healthcheck，拒绝审批', async () => {
    const calls = mockFetch(async (url, init) => {
      if (url === '/health') return json({ status: 'ok' })
      if (url === '/v1/models') return json({ data: [{ id: 'hermes-agent' }] })
      if (url === '/api/sessions') return json({ session: { id: 's9', model: 'claude-x' } })
      if (url.endsWith('/approval')) return json({})
      if (url === '/api/sessions/s9/chat/stream') {
        return sse([
          ['approval.request', { run_id: 'r1', request_id: 'q1', command: 'ls' }],
          ['assistant.delta', { delta: passOf(init) }],
          ['run.completed', {}]
        ])
      }
      return json({ error: 'no' }, 404)
    })
    const r = await new HermesExecutor(hermesCfg()).ping()
    expect(r).toMatchObject({ ok: true, model: 'claude-x' })
    const stream = calls.find((c) => c.url.endsWith('/chat/stream'))!
    expect((stream.init.headers as Record<string, string>)['X-Hermes-Session-Key']).toBe('lizhi-healthcheck')
    await new Promise((r) => setTimeout(r, 10))
    const appr = calls.find((c) => c.url.endsWith('/approval'))
    expect(JSON.parse(String(appr!.init.body))).toMatchObject({ choice: 'deny', request_id: 'q1' })
  })
  it('不支持会话接口 → 回退 /v1/chat/completions', async () => {
    mockFetch(async (url, init) => {
      if (url === '/health') return json({})
      if (url === '/v1/models') return json({ data: [] })
      if (url === '/api/sessions') return json({ error: 'nf' }, 404)
      if (url === '/v1/chat/completions') {
        const p = passOf(init)
        return new Response(`data: ${JSON.stringify({ model: 'gpt-y', choices: [{ delta: { content: p } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200 })
      }
      return json({}, 404)
    })
    const r = await new HermesExecutor(hermesCfg()).ping()
    expect(r).toMatchObject({ ok: true, model: 'gpt-y' })
  })
  it('401 → API Key 无效；429 → 模型额度不足；线路断 → 线路不通；答错 → 回答不符', async () => {
    mockFetch(async (url) => (url === '/health' ? json({}) : json({ error: { message: 'bad key' } }, 401)))
    expect((await new HermesExecutor(hermesCfg()).ping()).error).toBe('API Key 无效')
    mockFetch(async (url) => {
      if (url === '/health' || url === '/v1/models') return json({ data: [] })
      if (url === '/api/sessions') return json({ session: { id: 's1' } })
      return json({ error: { message: 'Rate limit exceeded' } }, 429)
    })
    expect((await new HermesExecutor(hermesCfg()).ping()).error).toContain('模型额度不足')
    mockFetch(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    })
    expect((await new HermesExecutor(hermesCfg()).ping()).error).toContain('线路不通')
    mockFetch(async (url) => {
      if (url === '/health' || url === '/v1/models') return json({ data: [] })
      if (url === '/api/sessions') return json({ session: { id: 's1' } })
      return sse([['assistant.completed', { content: '我不知道' }], ['run.completed', {}]])
    })
    expect((await new HermesExecutor(hermesCfg()).ping()).error).toContain('回答不符')
  })
  it('模型流里报错 → 模型报错 / 额度', async () => {
    mockFetch(async (url) => {
      if (url === '/health' || url === '/v1/models') return json({ data: [] })
      if (url === '/api/sessions') return json({ session: { id: 's1' } })
      return sse([['run.failed', { error: { message: 'insufficient_quota' } }]])
    })
    expect((await new HermesExecutor(hermesCfg()).ping()).error).toContain('模型额度不足')
  })
  it('未配置地址', async () => {
    const ex = new HermesExecutor({ ...hermesCfg(), baseUrl: '' })
    expect(ex.configured()).toBe(false)
    expect((await ex.ping()).error).toBe('未配置地址')
  })
})
