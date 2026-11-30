/**
 * 真机可选测试：LIZHI_REAL=1 时连接本机真实的 DeepSeek Harness（dsh）与本机 Hermes。
 * 默认跳过。
 */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentConfig, LzTask } from '@shared/types'
import { AcpExecutor } from '../acpExecutor'
import { findDshBin } from '../dsh'
import { readLocalHermes } from '../hermes/api'
import { HermesExecutor } from '../hermesExecutor'
import { buildExecutorPrompt } from '../prompt'

const REAL = process.env.LIZHI_REAL === '1'

describe.skipIf(!REAL)('真机', () => {
  it('dsh：探测、连接、执行一个小任务', async () => {
    const bin = findDshBin()
    console.log('dsh =', bin)
    expect(bin).toBeTruthy()
    const cwd = mkdtempSync(join(tmpdir(), 'lizhi-real-'))
    const cfg: AgentConfig = { id: 'dsh', name: 'DSH', driver: 'acp', role: '', enabled: true, isDefault: true, cwd, profile: process.env.LIZHI_PROFILE || '', permission: 'allow_once', reasoning: (process.env.LIZHI_REASONING as any) || 'profile', concurrency: 1, timeoutSec: 600 }
    const ex = new AcpExecutor(cfg)
    try {
      const st = await ex.test()
      console.log('test:', st.text)
      expect(st.online).toBe(true)
      const task: LzTask = { id: 'real1', conversationId: 'c', messageId: 'm', title: '写文件', goal: '在当前工作目录创建 hello.txt，内容为 hi-lizhi（不要其它内容）', agentId: 'dsh', status: 'queued', createdAt: Date.now(), log: [], round: 0 }
      const run = ex.run(task, buildExecutorPrompt(task, { cwd }))
      const kinds: Record<string, number> = {}
      run.onEvent((e) => {
        kinds[e.type] = (kinds[e.type] ?? 0) + 1
        if (e.type === 'log' || e.type === 'tool') console.log(e.type, JSON.stringify(e).slice(0, 200))
        if (e.type === 'permission') run.respond(e.id, true)
      })
      const r = await run.done
      console.log('events:', kinds)
      console.log('result:', r.ok, r.summary.slice(0, 600))
      expect(readFileSync(join(cwd, 'hello.txt'), 'utf8').trim()).toBe('hi-lizhi')
    } finally {
      ex.dispose()
    }
  }, 620_000)

  it('Hermes：读取本机 .env 并测试连接', async () => {
    const local = readLocalHermes()
    console.log('hermes local:', local ? { baseUrl: local.baseUrl, hasKey: !!local.apiKey } : null)
    if (!local) return
    const ex = new HermesExecutor({ id: 'h', name: 'H', driver: 'hermes-api', role: '', enabled: true, isDefault: false, baseUrl: local.baseUrl })
    const st = await ex.test()
    console.log('hermes test:', st.text)
  }, 30_000)
})
