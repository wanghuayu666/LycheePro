import { describe, expect, it } from 'vitest'
import type { AgentConfig } from './types'
import { isWriteCommand, lockKeys, locksConflict, multiAgents, parseAgentSections, targetsOverlap, titleOf } from './multi'

const ag = (id: string, name: string, enabled = true): AgentConfig => ({ id, name, enabled, driver: 'acp', role: '' }) as unknown as AgentConfig

describe('multiAgents', () => {
  const all = [ag('a', 'DeepSeek Harness'), ag('b', 'Hermes'), ag('c', 'Off', false)]
  it('空 = 全部已启用', () => expect(multiAgents(all, { kind: 'multi', agentIds: [] }).map((a) => a.id)).toEqual(['a', 'b']))
  it('按勾选', () => expect(multiAgents(all, { kind: 'multi', agentIds: ['b', 'c'] }).map((a) => a.id)).toEqual(['b']))
  it('非 multi 返回空', () => expect(multiAgents(all, { kind: 'auto' })).toEqual([]))
})

describe('目标锁', () => {
  it('上下级目录重叠', () => {
    expect(targetsOverlap('/a/b', '/a/b/c.ts')).toBe(true)
    expect(targetsOverlap('/a/b/', '/a/b')).toBe(true)
    expect(targetsOverlap('/a/b', '/a/bc')).toBe(false)
    expect(targetsOverlap('*', '/x')).toBe(true)
  })
  it('锁键回退', () => {
    expect(lockKeys({ targets: ['/p/x.ts'] }, '/w')).toEqual(['/p/x.ts'])
    expect(lockKeys({ cwd: '/p' })).toEqual(['/p'])
    expect(lockKeys({}, '/w')).toEqual(['/w'])
    expect(lockKeys({})).toEqual(['*'])
    expect(locksConflict(['/p/a.ts'], ['/p/b.ts'])).toBe(false)
    expect(locksConflict(['/p'], ['/p/b.ts'])).toBe(true)
  })
})

describe('@分段', () => {
  const all = [ag('a', 'DeepSeek Harness'), ag('b', 'Hermes')]
  it('公共说明 + 两段', () => {
    const r = parseAgentSections('项目在 ~/x\n@DeepSeek Harness 修登录\n细节一\n@hermes：写文档', all)
    expect(r.common).toBe('项目在 ~/x')
    expect(r.sections).toEqual([
      { agentId: 'a', text: '修登录\n细节一' },
      { agentId: 'b', text: '写文档' }
    ])
  })
  it('无 @ 时没有分段', () => expect(parseAgentSections('帮我看看', all).sections).toEqual([]))
  it('标题', () => expect(titleOf('  第一行\n第二行')).toBe('第一行'))
})

describe('只读命令', () => {
  it.each([
    ['ls -la', false],
    ['grep -rn foo src', false],
    ['cat a | head', false],
    ['git log --oneline', false],
    ['git diff', false],
    ['echo hi > a.txt', true],
    ['rm -rf x', true],
    ['sed -i s/a/b/ f', true],
    ['npm install', true],
    ['git commit -m x', true],
    ['cd x && mv a b', true],
    ['node -e "1" 2>&1', false]
  ])('%s → %s', (c, w) => expect(isWriteCommand(c)).toBe(w))
})
