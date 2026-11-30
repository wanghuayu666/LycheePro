import { describe, expect, it } from 'vitest'
import type { AccountInfo, AgentConfig } from '../../../shared/types'
import { accountChips, accountConn, describePlan, exactSlash, mentionCandidates, slashCandidates, trailingMention } from './logic'

const acc = (over: Partial<AccountInfo>): AccountInfo => ({
  id: 'a1',
  platform: 'chatgpt',
  label: 'ChatGPT',
  enabled: true,
  status: 'ready',
  visible: false,
  createdAt: 0,
  ...over
})
const agent = (over: Partial<AgentConfig>): AgentConfig => ({ id: 'g1', name: 'Hermes', driver: 'hermes-api', role: '', enabled: true, isDefault: true, ...over })

describe('trailingMention', () => {
  it('识别末尾 @查询', () => {
    expect(trailingMention('你好 @cha')).toEqual({ start: 3, query: 'cha' })
    expect(trailingMention('@')).toEqual({ start: 0, query: '' })
    expect(trailingMention('a@b.com')).toBeNull()
    expect(trailingMention('@gpt 你好')).toBeNull()
  })
})

describe('mentionCandidates', () => {
  it('按平台名 / 身份匹配，排除停用', () => {
    const list = [acc({ id: '1', identity: 'x@gmail.com' }), acc({ id: '2', platform: 'gemini', label: 'G' }), acc({ id: '3', enabled: false })]
    expect(mentionCandidates(list, 'gem').map((a) => a.id)).toEqual(['2'])
    expect(mentionCandidates(list, 'gmail').map((a) => a.id)).toEqual(['1'])
    expect(mentionCandidates(list, '')).toHaveLength(2)
  })
})

describe('slash', () => {
  it('候选与精确匹配', () => {
    expect(slashCandidates('/s').map((c) => c.name)).toEqual(['/stop'])
    expect(slashCandidates('/new x')).toEqual([])
    expect(exactSlash(' /new ')?.name).toBe('/new')
    expect(exactSlash('/nope')).toBeNull()
  })
})

describe('describePlan', () => {
  const accounts = [acc({ id: 'a1', identity: 'c@gmail.com' })]
  const agents = [agent({}), agent({ id: 'g2', name: 'DeepSeek Harness', driver: 'acp', isDefault: false })]
  it('指定账号 + 停止派单', () => {
    expect(describePlan({ route: { kind: 'account', accountId: 'a1' }, agent: { kind: 'none' }, direct: false, accounts, agents })).toBe(
      'ChatGPT · c（只和它对话，不可用时不切换） → 停止派单（只对话）'
    )
  })
  it('自动 + 默认 Agent', () => {
    expect(describePlan({ route: { kind: 'auto' }, agent: { kind: 'auto' }, direct: false, accounts, agents })).toBe(
      '自动轮询（按会话在全部账号里轮流） → 需要执行时派给默认 Agent：Hermes'
    )
  })
  it('直接派单', () => {
    expect(describePlan({ route: { kind: 'auto' }, agent: { kind: 'agent', agentId: 'g2' }, direct: true, accounts, agents })).toBe(
      '跳过网页 AI → 直接派单给 DeepSeek Harness'
    )
  })
})

describe('accountChips', () => {
  const base = { enabled: true, visible: false, resident: true } as const
  it('ready resident → 内嵌 + 就绪', () => {
    expect(accountChips({ ...base, status: 'ready' })).toEqual({ mode: { text: '内嵌', tone: 'neutral', title: '网页常驻在荔枝Pro后台' }, status: { text: '就绪', tone: 'online' } })
  })
  it('native open → 显示中; 休眠是独立状态（灰色静态「休眠」，不叫加载）', () => {
    expect(accountChips({ ...base, status: 'busy' }, { nativeOpen: true }).mode?.text).toBe('显示中')
    expect(accountChips({ ...base, status: 'busy' }).status.text).toBe('生成中')
    const z = accountChips({ ...base, resident: false, status: 'sleeping' })
    expect(z.mode).toBeUndefined()
    expect(z.status).toMatchObject({ text: '休眠', tone: 'muted' })
    expect(accountConn({ enabled: true, status: 'sleeping' })).toBe('offline')
  })
  it('needs_login → 未登录; disabled → 已停用 without mode', () => {
    expect(accountChips({ ...base, status: 'needs_login' }).status).toEqual({ text: '未登录', tone: 'attention' })
    expect(accountChips({ ...base, enabled: false, status: 'ready' })).toEqual({ status: { text: '已停用', tone: 'muted' } })
  })
  it('cooldown shows recovery time', () => {
    const until = new Date(2026, 10, 29, 10, 42).getTime()
    expect(accountChips({ ...base, status: 'cooldown', cooldownUntil: until }, { now: until - 60_000 }).status.text).toBe('冷却中 · 10:42 恢复')
  })
  it('error keeps detail as title', () => {
    expect(accountChips({ ...base, status: 'error', statusText: '页面崩溃' }).status).toEqual({ text: '异常', tone: 'error', title: '页面崩溃' })
  })
})
