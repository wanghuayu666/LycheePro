import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AgentConfig, LzTask } from '@shared/types'
import type { ExecutorEvent } from '../../contracts'
import { SseParser, normalizeBase, parseDotEnv, readLocalHermes } from '../hermes/api'
import { HermesExecutor } from '../hermesExecutor'
import { setDangerPolicy } from '../policy'

describe('Hermes 协议助手', () => {
  it('normalizeBase', () => {
    expect(normalizeBase(' http://1.2.3.4:8642/v1/ ')).toBe('http://1.2.3.4:8642')
    expect(normalizeBase('http://h:1/v1/chat/completions')).toBe('http://h:1')
    expect(normalizeBase('192.168.1.20:8642')).toBe('http://192.168.1.20:8642')
    expect(normalizeBase('')).toBe('')
  })
  it('parseDotEnv / readLocalHermes', () => {
    expect(parseDotEnv('# c\nexport A="1"\nB=2 # x\nC=\'3\'\n')).toEqual({ A: '1', B: '2', C: '3' })
    const home = mkdtempSync(join(tmpdir(), 'lz-home-'))
    expect(readLocalHermes(home)).toBeNull()
    mkdirSync(join(home, '.hermes'))
    writeFileSync(join(home, '.hermes', '.env'), 'API_SERVER_PORT=9000\nAPI_SERVER_KEY=sk-test\n')
    expect(readLocalHermes(home)).toEqual({ baseUrl: 'http://127.0.0.1:9000', apiKey: 'sk-test' })
  })
  it('SseParser：跨块、CRLF、多行 data、注释', () => {
    const p = new SseParser()
    const frames = [...p.push('event: a\r\ndata: {"x"'), ...p.push(':1}\r\n\r\n: ping\n\ndata: l1\ndata: l2\n'), ...p.push('\n'), ...p.end()]
    expect(frames).toEqual([
      { event: 'a', data: '{"x":1}' },
      { data: 'l1\nl2' }
    ])
  })
})

describe('HermesExecutor（假 Hermes 服务）', () => {
  let server: Server
  let base = ''
  const approvals: any[] = []
  const stops: string[] = []
  const auth: (string | undefined)[] = []
  let slowRes: ServerResponse | null = null

  const body = (req: IncomingMessage) =>
    new Promise<any>((res) => {
      let s = ''
      req.on('data', (c) => (s += c))
      req.on('end', () => res(s ? JSON.parse(s) : {}))
    })

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      auth.push(req.headers.authorization)
      const url = req.url ?? ''
      if (url === '/health') return res.end(JSON.stringify({ status: 'ok', version: '1.2' }))
      if (url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'hermes-agent' }] }))
      if (url === '/api/sessions' && req.method === 'POST') return res.end(JSON.stringify({ session: { id: 's1' } }))
      if (url.startsWith('/v1/runs/') && url.endsWith('/approval')) {
        approvals.push(await body(req))
        return res.end('{}')
      }
      if (url.startsWith('/v1/runs/') && url.endsWith('/stop')) {
        stops.push(url)
        slowRes?.write('event: run.cancelled\ndata: {}\n\n')
        slowRes?.end()
        return res.end('{}')
      }
      if (url === '/api/sessions/s1/chat/stream') {
        const b = await body(req)
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'X-Hermes-Run-Id': 'r1' })
        const ev = (name: string, data: unknown) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
        if (String(b.message).includes('SLOW')) {
          slowRes = res
          ev('assistant.delta', { delta: '开始…' })
          return
        }
        ev('run.started', { run_id: 'r1' })
        ev('tool.progress', { tool_name: '_thinking', delta: '思考中' })
        ev('assistant.delta', { delta: '你好，' })
        ev('tool.started', { tool_name: 'terminal', preview: 'ls -la' })
        ev('approval.request', { run_id: 'r1', request_id: 'q1', command: 'sudo rm -rf /tmp/x', description: '危险' })
        await new Promise((r) => setTimeout(r, 100))
        ev('tool.completed', { tool_name: 'terminal', preview: 'total 0' })
        ev('assistant.delta', { delta: '完成' })
        ev('assistant.completed', { content: '你好，完成\n<<<LIZHI_REPORT>>>{"status":"success","summary":"OK"}<<<END_LIZHI_REPORT>>>' })
        ev('run.completed', {})
        return res.end()
      }
      res.statusCode = 404
      res.end('{"error":"not found"}')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const addr = server.address() as any
    base = `http://127.0.0.1:${addr.port}`
  })
  afterAll(() => {
    server.close()
    setDangerPolicy(() => 'ask')
  })

  const cfg = (): AgentConfig => ({ id: 'h', name: 'Hermes', driver: 'hermes-api', role: '', enabled: true, isDefault: false, baseUrl: base, permission: 'allow_once', timeoutSec: 30 })
  const task = (): LzTask => ({ id: 't1', conversationId: 'c', messageId: 'm', title: 'T', goal: 'g', agentId: 'h', status: 'queued', createdAt: 0, log: [], round: 0 })

  it('test() / probe()', async () => {
    const ex = new HermesExecutor(cfg(), { getApiKey: () => 'sk-x' })
    const st = await ex.test()
    expect(st.online).toBe(true)
    expect(st.text).toContain('v1.2')
    expect(auth.at(-1)).toBe('Bearer sk-x')
    expect((await ex.probe()).online).toBe(true)
  })

  it('流式运行 + 危险命令审批（人工允许）', async () => {
    setDangerPolicy(() => 'ask')
    const ex = new HermesExecutor(cfg(), { getApiKey: () => 'sk-x' })
    const run = ex.run(task(), 'go')
    const evs: ExecutorEvent[] = []
    run.onEvent((e) => {
      evs.push(e)
      if (e.type === 'permission') run.respond(e.id, true)
    })
    const r = await run.done
    expect(r.ok).toBe(true)
    expect(r.summary).toContain('OK')
    expect(evs.some((e) => e.type === 'thinking')).toBe(true)
    expect(evs.filter((e) => e.type === 'tool').map((e: any) => e.status)).toEqual(['running', 'done'])
    expect(evs.some((e) => e.type === 'permission')).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(approvals.at(-1)).toEqual({ choice: 'once', request_id: 'q1' })
  })

  it('全局危险命令 allow_once → 自动允许', async () => {
    setDangerPolicy(() => 'allow_once')
    const ex = new HermesExecutor(cfg())
    const run = ex.run(task(), 'go')
    let asked = false
    run.onEvent((e) => e.type === 'permission' && (asked = true))
    await run.done
    expect(asked).toBe(false)
    await new Promise((r) => setTimeout(r, 50))
    expect(approvals.at(-1)?.choice).toBe('once')
  })

  it('取消：调用 /v1/runs/{id}/stop', async () => {
    const ex = new HermesExecutor(cfg())
    const run = ex.run(task(), 'SLOW')
    await new Promise<void>((res) => run.onEvent((e) => e.type === 'message' && res()))
    run.cancel()
    const r = await run.done
    expect(r.ok).toBe(false)
    expect(r.summary).toContain('取消')
    expect(stops).toContain('/v1/runs/r1/stop')
  })

  it('未配置地址', async () => {
    const ex = new HermesExecutor({ ...cfg(), baseUrl: '' })
    expect(ex.status().online).toBe(false)
    expect((await ex.run(task(), 'x').done).ok).toBe(false)
  })
})
