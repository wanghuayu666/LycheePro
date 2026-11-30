import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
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
      if (!files.has(file)) files.set(file, JSON.parse(JSON.stringify(fallback)))
    }
    get(): T {
      return files.get(this.file) as T
    }
    set(v: T): void {
      files.set(this.file, v)
    }
    update(fn: (v: T) => T | void): T {
      const r = fn(this.get())
      if (r !== undefined) files.set(this.file, r)
      return this.get()
    }
  }
  const dir = mkdtempSync(join(tmpdir(), 'lz-am-'))
  return { JsonDoc, dataDir: () => dir, __files: files }
})

import { AgentManager, sanitizeAgent } from '../agentManager'
import { HermesExecutor } from '../hermesExecutor'
import * as store from '../../store/jsonStore'

const managers: AgentManager[] = []
afterEach(() => managers.splice(0).forEach((m) => m.dispose()))

describe('AgentManager', () => {
  it('首次启动写默认两条，isDefault 唯一；API Key 加密存储且不回传', async () => {
    const m = new AgentManager({ refreshMs: 60_000 })
    managers.push(m)
    const list = m.list()
    expect(list.map((a) => a.driver).sort()).toEqual(['acp', 'hermes-api'])
    expect(list.filter((a) => a.isDefault)).toHaveLength(1)
    const hermes = list.find((a) => a.driver === 'hermes-api')!
    expect(hermes.baseUrl).toBe('')
    expect(hermes.hasApiKey).toBe(false)

    const saved = m.save({ ...hermes, baseUrl: '192.168.1.20:8642/v1', apiKey: 'sk-secret', isDefault: true })
    expect(saved.baseUrl).toBe('http://192.168.1.20:8642')
    expect(saved.hasApiKey).toBe(true)
    expect(JSON.stringify(m.list())).not.toContain('sk-secret')
    expect(m.list().filter((a) => a.isDefault).map((a) => a.id)).toEqual([hermes.id])
    // 密文落盘
    const files = (store as any).__files as Map<string, unknown>
    const secretsFile = [...files.keys()].find((k) => k.endsWith('agent-secrets.json'))!
    expect(JSON.stringify(files.get(secretsFile))).not.toContain('sk-secret')
    // 执行器能拿到明文
    const ex = m.executor(hermes.id) as HermesExecutor
    expect(ex.conn().apiKey).toBe('sk-secret')
    // apiKey 不传则保留，'' 则清除
    m.save({ ...m.list().find((a) => a.id === hermes.id)!, name: 'H2' })
    expect(m.list().find((a) => a.id === hermes.id)!.hasApiKey).toBe(true)
    m.save({ ...m.list().find((a) => a.id === hermes.id)!, apiKey: '' })
    expect(m.list().find((a) => a.id === hermes.id)!.hasApiKey).toBe(false)

    // 删除默认后重新指定默认
    m.remove(hermes.id)
    expect(m.list()).toHaveLength(1)
    expect(m.list()[0].isDefault).toBe(true)
    expect(m.defaultAgent()?.driver).toBe('acp')
    expect(emitted.some((e) => e.n === 'agents:changed')).toBe(true)
  })

  it('detectDsh 读取 LIZHI_DSH_BIN', () => {
    const m = new AgentManager({ refreshMs: 60_000 })
    managers.push(m)
    const bin = join(mkdtempSync(join(tmpdir(), 'lz-dsh-')), 'dsh')
    writeFileSync(bin, '#!/bin/sh\n')
    chmodSync(bin, 0o755)
    const old = process.env.LIZHI_DSH_BIN
    process.env.LIZHI_DSH_BIN = bin
    try {
      expect(m.detectDsh()).toBe(bin)
    } finally {
      if (old === undefined) delete process.env.LIZHI_DSH_BIN
      else process.env.LIZHI_DSH_BIN = old
    }
  })

  it('sanitizeAgent 约束取值', () => {
    const c = sanitizeAgent({ driver: 'acp', name: ' X ', concurrency: 99, timeoutSec: 1, permission: 'bad' as any, reasoning: 'high', args: ['a', '', 'b'] })
    expect(c).toMatchObject({ name: 'X', concurrency: 16, timeoutSec: 30, permission: 'allow_once', reasoning: 'high', args: ['a', 'b'] })
  })
})
