import { describe, expect, it } from 'vitest'
import { looksLikeSend, SITES } from '../sites'

describe('发送按钮识别（防网页改版）', () => {
  it('DeepSeek 2026-11 改版后的发送按钮：主按钮样式、无 aria-disabled', () => {
    expect(looksLikeSend({ tag: 'DIV', role: 'button', cls: 'ds-button ds-button--primary ds-button--filled ds-button--circle ds-button--m ds-button--icon-relative-m _52c986b', label: '' })).toBe(true)
  })
  it('DeepSeek 工具栏的次要图标按钮不算发送', () => {
    expect(looksLikeSend({ tag: 'DIV', role: 'button', cls: 'ds-button ds-button--iconLabelTertiary ds-button--icon', label: '' })).toBe(false)
    expect(looksLikeSend({ tag: 'DIV', role: 'button', cls: 'ds-button ds-button--iconLabelPrimary ds-button--icon ds-button--capsule', label: '' })).toBe(false)
  })
  it('submit 按钮、aria-label 含发送 / Send 的按钮', () => {
    expect(looksLikeSend({ tag: 'BUTTON', type: 'submit', cls: '', label: '' })).toBe(true)
    expect(looksLikeSend({ tag: 'BUTTON', type: 'button', cls: '', label: '发送消息' })).toBe(true)
    expect(looksLikeSend({ tag: 'BUTTON', type: 'button', cls: '', label: 'Send prompt' })).toBe(true)
  })
  it('普通元素、无关按钮不算', () => {
    expect(looksLikeSend({ tag: 'DIV', role: null, cls: 'ds-button--primary ds-button--filled', label: '' })).toBe(false)
    expect(looksLikeSend({ tag: 'BUTTON', type: 'button', cls: 'icon', label: '复制' })).toBe(false)
  })
  it('DeepSeek 站点选择器首选新版发送按钮，且不再要求 aria-disabled="false"', () => {
    expect(SITES.deepseek.send[0]).toBe('div[role="button"].ds-button--primary.ds-button--filled')
    expect(SITES.deepseek.send[0]).not.toContain('aria-disabled')
  })
})
