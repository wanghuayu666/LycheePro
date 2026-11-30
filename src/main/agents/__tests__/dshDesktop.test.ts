import { describe, expect, it } from 'vitest'
import { parseDefaultModel } from '../dsh'
import { buildAgentNotice, buildCollabPreamble } from '../../tasks/preamble'
import type { AgentConfig } from '@shared/types'

describe('parseDefaultModel（跟随桌面端模型）', () => {
  it('读出 agent-default-model 的 provider/model', () => {
    const y = [
      '- id: llm-deepseek',
      '  config:',
      '    model: not-this',
      '- id: agent-default-model',
      "  name: '@deepseek-ai/dsh-agent-default-model'",
      '  config:',
      '    provider: workbuddy',
      '    model: "sn-deepseek-v4-1-flash-1017"',
      '- id: agent-preset-registry',
      '  config:',
      '    model: nope'
    ].join('\n')
    expect(parseDefaultModel(y)).toBe('workbuddy/sn-deepseek-v4-1-flash-1017')
  })
  it('没有该条目返回 null', () => {
    expect(parseDefaultModel('[]')).toBeNull()
  })
})

const ag = (id: string, name: string, isDefault = false): AgentConfig =>
  ({ id, name, driver: id === 'h' ? 'hermes-api' : 'acp', role: '', enabled: true, isDefault, permission: 'allow_once', concurrency: 1, timeoutSec: 600 }) as AgentConfig

describe('协作前言跟随输入框选择', () => {
  const list = [ag('d', 'DeepSeek Harness', true), ag('h', 'Hermes')]
  it('选定 Hermes 时只列出 Hermes', () => {
    const p = buildCollabPreamble(list, [], { kind: 'agent', agentId: 'h' })
    expect(p).toContain('`Hermes`')
    expect(p).not.toContain('`DeepSeek Harness`')
    expect(p).toContain('用户已指定由「Hermes」执行')
  })
  it('自动时列出全部并标默认', () => {
    const p = buildCollabPreamble(list, [], { kind: 'auto' })
    expect(p).toContain('`Hermes`')
    expect(p).toContain('默认')
  })
  it('变更说明', () => {
    expect(buildAgentNotice(list, { kind: 'agent', agentId: 'h' })).toContain('「Hermes」')
    expect(buildAgentNotice(list, { kind: 'none' })).toContain('不要输出')
  })
})
