import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const emitted: any[] = []
vi.mock('electron', () => ({
  app: { getVersion: () => '0.1.0' },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('ENC:' + [...s].reverse().join('')),
    decryptString: (b: Buffer) => [...b.toString().slice(4)].reverse().join('')
  }
}))
vi.mock('../../ipc', () => ({ emit: (n: string, p: unknown) => emitted.push({ n, p }), handle: () => undefined }))
vi.mock('../../store/jsonStore', () => {
  const files = new Map<string, unknown>()
  class JsonDoc<T> {
    constructor(readonly file: string, fallback: T) {
      files.set(file, JSON.parse(JSON.stringify(fallback)))
    }
    get(): T {
      return files.get(this.file) as T
    }
    set(v: T): void {
      files.set(this.file, v)
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'lz-ah-'))
  return { JsonDoc, dataDir: (...p: string[]) => join(dir, ...p) }
})

import type { AgentConfig, LzTask } from '@shared/types'
import { AgentManager } from '../agentManager'

const AGENT = join(__dirname, 'fake-acp-agent.mjs')
const managers: AgentManager[] = []
afterEach(() => {
  managers.splice(0).forEach((m) => m.dispose())
  vi.unstubAllGlobals()
})

function manager(): AgentManager {
  const old = process.env.LIZHI_DSH_BIN
  process.env.LIZHI_DSH_BIN = '/no/such/dsh'
  const m = new AgentManager({ refreshMs: 60_000 })
  if (old === undefined) delete process.env.LIZHI_DSH_BIN
  else process.env.LIZHI_DSH_BIN = old
  managers.push(m)
  // 默认两条都停用，避免本机真实 dsh / Hermes 干扰
  for (const a of m.list()) m.save({ ...a, enabled: false })
  return m
}

function acp(m: AgentManager, name: string, extra: string[] = [], isDefault = false): AgentConfig {
  return m.save({ id: '', name, driver: 'acp', role: '测试', enabled: true, isDefault, command: process.execPath, args: [AGENT, ...extra], cwd: mkdtempSync(join(tmpdir(), 'lz-ah-cwd-')), model: 'deepseek/deepseek-chat', permission: 'allow_once', concurrency: 1, timeoutSec: 60 } as AgentConfig)
}

const st = (m: AgentManager, id: string) => m.status().find((s) => s.id === id)!
const task = (agentId: string): LzTask => ({ id: 't' + Math.random(), conversationId: 'c', messageId: 'm', title: 't', goal: 'g', agentId, status: 'queued', createdAt: Date.now(), log: [], round: 0 })

describe('AgentManager 真连通', () => {
  it('启动检测：未启用 → unconfigured；检测中 → checking；完成 → model_ok（模型名、耗时、时间）/ error', async () => {
    const m = manager()
    const good = acp(m, 'Good', [], true)
    const bad = acp(m, 'Bad', ['--ping-error'])
    const off = m.list().find((a) => !a.enabled)!
    const p = m.startupCheck()
    expect(st(m, good.id).health).toBe('checking')
    expect(st(m, off.id).health).toBe('unconfigured')
    await p
    const g = st(m, good.id)
    expect(g).toMatchObject({ health: 'model_ok', online: true, model: 'deepseek/deepseek-chat' })
    expect(g.latencyMs).toBeGreaterThanOrEqual(0)
    expect(g.modelCheckedAt).toBeGreaterThan(0)
    const b = st(m, bad.id)
    expect(b.health).toBe('error')
    expect(b.healthError).toContain('API Key 无效')
    expect(b.online).toBe(true) // online 保持线路层含义
    expect(emitted.some((e) => e.n === 'agents:changed' && e.p.some((x: any) => x.health === 'checking'))).toBe(true)
  })

  it('自动派单优先模型正常的 Agent', async () => {
    const m = manager()
    const def = acp(m, 'Default', ['--ping-wrong'], true)
    const ok = acp(m, 'Ok')
    expect(m.defaultAgent()?.id).toBe(def.id)
    await m.startupCheck()
    expect(st(m, def.id).health).toBe('error')
    expect(m.defaultAgent()?.id).toBe(ok.id)
  })

  it('被动刷新：任务因额度失败 → error；任务正常结束 → model_ok', async () => {
    const m = manager()
    const a = acp(m, 'Busy', ['--task-error'], true)
    const r1 = m.executor(a.id)!.run(task(a.id), '请写文件')
    await r1.done
    expect(st(m, a.id)).toMatchObject({ health: 'error' })
    expect(st(m, a.id).healthError).toContain('模型额度不足')
    const b = acp(m, 'Fine')
    expect(st(m, b.id).health).toBe('line')
    await m.executor(b.id)!.run(task(b.id), '请写文件').done
    expect(st(m, b.id).health).toBe('model_ok')
    expect(st(m, b.id).modelCheckedAt).toBeGreaterThan(0)
  })

  it('设置页测试连接：完整 L1→L3，结果写回状态', async () => {
    const m = manager()
    const a = acp(m, 'T', [], true)
    const r = await m.test(a.id)
    expect(r).toMatchObject({ health: 'model_ok', online: true, model: 'deepseek/deepseek-chat' })
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect(r.text).toContain('fake-agent')
    expect(st(m, a.id).health).toBe('model_ok')
  })

  it('线路探测只降级：断线 → error（线路不通）；恢复 → line（模型未验证），不会升成 model_ok', async () => {
    let up = true
    vi.stubGlobal('fetch', async (u: string, init: RequestInit = {}) => {
      const url = String(u).replace('http://10.8.8.8:8642', '')
      if (!up) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      if (url === '/health') return new Response('{}')
      if (url === '/v1/models') return new Response('{"data":[]}')
      if (url === '/api/sessions') return new Response('{"session":{"id":"s1"}}')
      const pass = /LZ-[A-Z0-9]{4}/.exec(String(init.body))![0]
      return new Response(`event: assistant.delta\ndata: ${JSON.stringify({ delta: pass })}\n\nevent: run.completed\ndata: {}\n\n`)
    })
    const m = manager()
    const h = m.save({ id: '', name: 'H', driver: 'hermes-api', role: '', enabled: true, isDefault: true, baseUrl: 'http://10.8.8.8:8642', model: 'm-1', concurrency: 1, timeoutSec: 60 } as AgentConfig)
    await m.refresh()
    expect(st(m, h.id).health).toBe('line')
    await m.startupCheck()
    expect(st(m, h.id)).toMatchObject({ health: 'model_ok', model: 'm-1' })
    // 线路正常时探测不改变 model_ok
    await m.refresh()
    expect(st(m, h.id).health).toBe('model_ok')
    up = false
    await m.refresh()
    expect(st(m, h.id)).toMatchObject({ health: 'error', online: false })
    expect(st(m, h.id).healthError).toContain('线路不通')
    up = true
    await m.refresh()
    const s = st(m, h.id)
    expect(s.health).toBe('line')
    expect(s.text).toContain('线路恢复，模型未验证')
    expect(s.healthError).toBeUndefined()
    // 再探测一次也不会自己升绿
    await m.refresh()
    expect(st(m, h.id).health).toBe('line')
  })

  it('模型报错造成的 error 不会被线路探测清掉', async () => {
    const m = manager()
    const a = acp(m, 'E', ['--ping-error'], true)
    await m.startupCheck()
    await m.refresh()
    expect(st(m, a.id).health).toBe('error')
    expect(st(m, a.id).healthError).toContain('API Key 无效')
  })
})
