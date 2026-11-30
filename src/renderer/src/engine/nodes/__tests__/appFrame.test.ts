import { describe, expect, it } from 'vitest'
import { clampAppHeight, frameHeightFromMessage, neutralShellHtml, prepareAppHtml } from '../lib/appFrame'

describe('沙盒组件渲染辅助', () => {
  it('补 <base>：有 head 插在 head 开头；已有 base / 非 https 不动', () => {
    const u = 'https://x-h1.scf.usercontent.goog/gemini-code-immersive/shim.html?a=1&b=2'
    expect(prepareAppHtml('<html><head><title>t</title></head></html>', u)).toBe('<html><head><base href="https://x-h1.scf.usercontent.goog/gemini-code-immersive/shim.html?a=1&amp;b=2"><title>t</title></head></html>')
    expect(prepareAppHtml('<html><body></body></html>', u)).toContain('<html><head><base href=')
    expect(prepareAppHtml('<head><base href="/x"></head>', u)).toBe('<head><base href="/x"></head>')
    expect(prepareAppHtml('<p>x</p>', undefined)).toBe('<p>x</p>')
    expect(prepareAppHtml('<p>x</p>', 'blob:abc')).toBe('<p>x</p>')
  })
  it('识别组件发来的高度消息', () => {
    expect(frameHeightFromMessage({ height: 420 })).toBe(420)
    expect(frameHeightFromMessage({ type: 'resize', value: '512px' })).toBe(512)
    expect(frameHeightFromMessage({ payload: { height: 300 } })).toBe(300)
    expect(frameHeightFromMessage({ __lzSandbox: 'ready', height: 1 })).toBeNull()
    expect(frameHeightFromMessage({ type: 'click' })).toBeNull()
    expect(frameHeightFromMessage('x')).toBeNull()
  })
  it('高度上下限、中性外壳转义标题并含组件位置', () => {
    expect(clampAppHeight(10)).toBe(48)
    expect(clampAppHeight(99999)).toBe(2400)
    const h = neutralShellHtml('<b>季度</b>')
    expect(h).toContain('&lt;b&gt;季度&lt;/b&gt;')
    expect(h).toContain('<slot name="lz-app"></slot>')
    expect(neutralShellHtml('')).not.toContain('lz-app-head')
  })
})
