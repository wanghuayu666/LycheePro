import { describe, expect, it } from 'vitest'
import type { AgentConfig, AgentStatus, LzTask } from '../../../shared/types'
import { agentRowState } from './logic'

const agent = (over: Partial<AgentConfig> = {}): AgentConfig => ({ id: 'g1', name: 'Hermes', driver: 'hermes-api', role: '', enabled: true, isDefault: true, ...over })
const st = (over: Partial<AgentStatus> = {}): AgentStatus => ({ id: 'g1', online: true, text: '已连接', ...over })
const task = (status: LzTask['status'], title = '任务', agentId = 'g1') => ({ agentId, status, title })

describe('agentRowState', () => {
  it('执行中优先：蓝点，多个时带数量，title 列出任务标题', () => {
    const r = agentRowState(agent(), st({ health: 'error', healthError: '超时' }), [task('running', '改首页'), task('running', '跑测试'), task('waiting_approval')])
    expect(r.conn).toBe('busy')
    expect(r.text).toBe('执行中 · 2')
    expect(r.title).toContain('· 改首页')
    expect(r.title).toContain('· 跑测试')
    expect(r.title).toContain('超时')
  })

  it('单个执行中不带数量；排队追加「· 排队 N」', () => {
    const r = agentRowState(agent(), st({ health: 'model_ok' }), [task('running'), task('queued'), task('queued')])
    expect(r.text).toBe('执行中 · 排队 2')
  })

  it('待审批次之：黄点', () => {
    const r = agentRowState(agent(), st({ health: 'model_ok' }), [task('waiting_approval'), task('done')])
    expect(r.conn).toBe('attention')
    expect(r.text).toBe('待审批')
  })

  it('只统计本 Agent 的任务', () => {
    const r = agentRowState(agent(), st({ health: 'model_ok' }), [task('running', 'x', 'other')])
    expect(r.text).toBe('在线')
    expect(r.running).toBe(0)
  })

  it('按 health 映射：在线 / 检测中 / 未验证 / 失败 / 未配置', () => {
    expect(agentRowState(agent(), st({ health: 'model_ok' }), [])).toMatchObject({ conn: 'online', text: '在线', online: true })
    expect(agentRowState(agent(), st({ health: 'checking' }), [])).toMatchObject({ conn: 'offline', text: '检测中', online: false })
    const line = agentRowState(agent(), st({ health: 'line' }), [])
    expect(line).toMatchObject({ conn: 'attention', text: '未验证', online: false })
    expect(line.title).toContain('线路通，模型未验证')
    const err = agentRowState(agent(), st({ health: 'error', healthError: '401 无效密钥' }), [])
    expect(err).toMatchObject({ conn: 'error', text: '失败' })
    expect(err.title).toContain('401 无效密钥')
    expect(agentRowState(agent(), st({ health: 'unconfigured' }), [])).toMatchObject({ conn: 'offline', text: '未配置' })
  })

  it('已停用', () => {
    expect(agentRowState(agent({ enabled: false }), st({ health: 'model_ok' }), [])).toMatchObject({ conn: 'offline', text: '已停用', online: false })
  })

  it('没有 health 时退回线路 online', () => {
    expect(agentRowState(agent(), st({ online: true }), [])).toMatchObject({ conn: 'online', text: '在线', online: true })
    expect(agentRowState(agent(), st({ online: false }), [])).toMatchObject({ conn: 'error', text: '离线', online: false })
    expect(agentRowState(agent(), undefined, [])).toMatchObject({ conn: 'offline', text: '未连接', online: false })
  })

  it('title 带模型名、耗时、验证时间', () => {
    const now = Date.now()
    const r = agentRowState(agent(), st({ health: 'model_ok', model: 'gpt-5', latencyMs: 820, modelCheckedAt: now - 5 * 60_000 }), [], now)
    expect(r.title).toContain('模型：gpt-5')
    expect(r.title).toContain('820 毫秒')
    expect(r.title).toContain('5 分钟前')
  })
})
