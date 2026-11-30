import { describe, expect, it } from 'vitest'
import { MENU_GAP, copyMirrorStyles, placeAtButton, placeAtCaret, type Box } from './caret'

// 输入框容器：视口 x 100..820（宽 720），y 500..620（高 120）
const container: Box = { left: 100, top: 500, right: 820, bottom: 620 }
// textarea：容器内边距 8
const field: Box = { left: 108, top: 508, right: 812, bottom: 568 }

describe('placeAtButton', () => {
  it('菜单右缘对齐按钮右缘，底边在按钮上方 8px', () => {
    // @ 按钮在底栏右侧：x 700..732，y 580..612
    const p = placeAtButton(container, { left: 700, top: 580, right: 732, bottom: 612 }, 320)
    expect(p.right).toBe(820 - 732)
    expect(p.bottom).toBe(620 - 580 + MENU_GAP)
  })

  it('按钮太靠左时不越出容器左边界', () => {
    const p = placeAtButton(container, { left: 110, top: 580, right: 142, bottom: 612 }, 320)
    // 菜单左缘 = 容器宽 - right - 320 = 0
    expect(720 - p.right - 320).toBe(0)
  })

  it('按钮超出容器右边时右缘贴容器', () => {
    const p = placeAtButton(container, { left: 800, top: 580, right: 840, bottom: 612 }, 320)
    expect(p.right).toBe(0)
  })

  it('容器比菜单还窄时贴右边，不出现负值', () => {
    const narrow: Box = { left: 0, top: 0, right: 200, bottom: 100 }
    const p = placeAtButton(narrow, { left: 100, top: 60, right: 130, bottom: 90 }, 320)
    expect(p.right).toBe(0)
  })
})

describe('placeAtCaret', () => {
  it('左缘对齐触发字符 x，底边在光标行上方 8px', () => {
    const p = placeAtCaret(container, field, { left: 40, top: 6 }, { left: 0, top: 0 }, 320)
    expect(p.left).toBe(8 + 40)
    // 行顶相对容器 = 8 + 6 = 14；bottom = 120 - 14 + 8
    expect(p.bottom).toBe(120 - 14 + MENU_GAP)
  })

  it('光标靠右时夹在容器右边界内', () => {
    const p = placeAtCaret(container, field, { left: 650, top: 6 }, { left: 0, top: 0 }, 320)
    expect(p.left).toBe(720 - 320)
  })

  it('扣除 textarea 滚动；行被滚出上沿时按可视区上沿', () => {
    const p = placeAtCaret(container, field, { left: 10, top: 30 }, { left: 0, top: 100 }, 320)
    expect(p.bottom).toBe(120 - 8 + MENU_GAP)
  })

  it('第二行光标：菜单在第二行上方', () => {
    const p1 = placeAtCaret(container, field, { left: 10, top: 6 }, { left: 0, top: 0 }, 320)
    const p2 = placeAtCaret(container, field, { left: 10, top: 30 }, { left: 0, top: 0 }, 320)
    expect(p1.bottom - p2.bottom).toBe(24)
  })
})

describe('copyMirrorStyles', () => {
  it('复制排版属性并强制按宽度折行', () => {
    const to: Record<string, string> = {}
    copyMirrorStyles({ fontSize: '15px', lineHeight: '24px', paddingLeft: '8px', width: '704px', color: 'red' }, to)
    expect(to.fontSize).toBe('15px')
    expect(to.lineHeight).toBe('24px')
    expect(to.paddingLeft).toBe('8px')
    expect(to.width).toBe('704px')
    expect(to.color).toBeUndefined()
    expect(to.whiteSpace).toBe('pre-wrap')
    expect(to.wordWrap).toBe('break-word')
  })
})
