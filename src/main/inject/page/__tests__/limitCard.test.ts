import { describe, expect, it, vi } from 'vitest'

// signals 依赖页面桥接（浏览器环境）；这里只测纯函数
vi.mock('../bridge', () => ({ up: () => undefined }))
vi.mock('../automation', () => ({ pageModel: () => null }))
vi.mock('../platformApi', () => ({ identityFromApis: async () => null }))
const { LIMIT_CARD_BUTTON_RE, LIMIT_CARD_TITLE_RE, parseCooldown, splitLimitCard } = await import('../signals')

describe('限额提示卡识别（Grok「免费版限额已达上限」）', () => {
  it('标题短句', () => {
    expect(LIMIT_CARD_TITLE_RE.test('免费版限额已达上限')).toBe(true)
    expect(LIMIT_CARD_TITLE_RE.test('限额已达上限。')).toBe(true)
    expect(LIMIT_CARD_TITLE_RE.test('Free plan limit reached')).toBe(true)
    expect(LIMIT_CARD_TITLE_RE.test("You've reached your limit of Grok 3 questions")).toBe(true)
    // 对话正文里提到限额的长句不算标题
    expect(LIMIT_CARD_TITLE_RE.test('为什么 Grok 会提示免费版限额已达上限？')).toBe(false)
  })
  it('升级按钮', () => {
    expect(LIMIT_CARD_BUTTON_RE.test('升级')).toBe(true)
    expect(LIMIT_CARD_BUTTON_RE.test('Upgrade')).toBe(true)
    expect(LIMIT_CARD_BUTTON_RE.test('升级以获得更高的限额')).toBe(false)
  })
  it('拆出标题 / 说明（去掉按钮文字）', () => {
    const text = '免费版限额已达上限\n请稍后重试，或升级以获得更高的限额和高级功能。\n升级'
    expect(splitLimitCard(text.split('\n'), '免费版限额已达上限')).toEqual({ title: '免费版限额已达上限', detail: '请稍后重试，或升级以获得更高的限额和高级功能。' })
  })
  it('说明里带恢复时间时解析出来', () => {
    const at = parseCooldown('免费版限额已达上限\n请在 2 小时后重试')
    expect(at).toBeGreaterThan(Date.now() + 2 * 3600_000 - 5000)
  })
})
