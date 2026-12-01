import { describe, expect, it } from 'vitest'
import { clampLabel, displayLabels, isAutoLabel, labelUnits } from './labels'

const a = (id: string, over: Record<string, unknown> = {}) => ({ id, platform: 'chatgpt' as const, label: 'ChatGPT', createdAt: 1, ...over })

describe('标签名', () => {
  it('宽度：8 个英文或 6 个汉字，混排折算', () => {
    expect(clampLabel('abcdefghijk')).toBe('abcdefgh')
    expect(clampLabel('一二三四五六七八')).toBe('一二三四五六')
    expect(labelUnits('ab一二三四')).toBe(22)
    expect(clampLabel('ab一二三四五')).toBe('ab一二三四')
    expect(clampLabel('  a   b ')).toBe('a b')
  })
  it('系统名视为没填', () => {
    expect(isAutoLabel('ChatGPT', 'chatgpt')).toBe(true)
    expect(isAutoLabel('chatgpt 2', 'chatgpt')).toBe(true)
    expect(isAutoLabel('', 'chatgpt')).toBe(true)
    expect(isAutoLabel('主力', 'chatgpt')).toBe(false)
  })
  it('自动取邮箱前缀前 8 位；未登录；重名加序号；自定义优先', () => {
    const out = displayLabels([
      a('x', { identity: 'alice-example-a@example.com' }),
      a('y', { identity: 'alice-example-b@example.com', createdAt: 2 }),
      a('z', { createdAt: 3 }),
      a('w', { label: '主力号码超过六个字', createdAt: 4 }),
      a('v', { identity: 'tag@example.com', platform: 'claude', label: 'Claude', createdAt: 5 })
    ])
    expect(out).toEqual({ x: 'alice-ex', y: 'alice--2', z: '未登录', w: '主力号码超过', v: 'tag' })
  })
})
