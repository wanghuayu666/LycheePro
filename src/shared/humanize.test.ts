import { describe, expect, it } from 'vitest'
import {
  beforeSendDelay,
  between,
  HUMANIZE,
  hasMarkdownTrigger,
  keyInfoOf,
  lookDelay,
  mouseStartNear,
  nativeWindowOk,
  pickClickPoint,
  planHumanInput,
  planMousePath,
  planWheel,
  plausibleWindow
} from './humanize'
import { BROWSER_ENV, webrtcPolicyFor } from './riskProfile'

/** 可复现的伪随机 */
function seeded(seed = 1): () => number {
  let x = seed >>> 0 || 1
  return () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return ((x >>> 0) % 1_000_000) / 1_000_000
  }
}

const joined = (steps: ReturnType<typeof planHumanInput>['steps']): string =>
  steps.map((s) => (s.kind === 'key' ? s.ch : s.kind === 'text' || s.kind === 'paste' ? s.text : '\n')).join('')

describe('拟人输入计划', () => {
  it('短英文：逐键，文字完整，总停顿 ≤ 1.5 秒', () => {
    for (let seed = 1; seed < 30; seed++) {
      const p = planHumanInput('hello world', seeded(seed))
      expect(p.mode).toBe('type')
      expect(p.steps.every((s) => s.kind === 'key')).toBe(true)
      expect(joined(p.steps)).toBe('hello world')
      expect(p.totalMs).toBeLessThanOrEqual(HUMANIZE.typeBudgetMs)
      expect(p.delays.at(-1)).toBe(0)
    }
  })

  it('「你好」：按 1–3 字上屏，节奏像输入法', () => {
    const p = planHumanInput('你好', seeded(3))
    expect(p.mode).toBe('type')
    expect(p.steps.every((s) => s.kind === 'text')).toBe(true)
    expect(joined(p.steps)).toBe('你好')
    expect(p.totalMs).toBeLessThanOrEqual(HUMANIZE.typeBudgetMs)
  })

  it('接近 200 字的中英混合：合并成更大的组，总停顿不超过预算、文字不丢', () => {
    const text = '今天天气不错，我们来聊聊 TypeScript 的类型系统以及 React 19 的新特性。'.repeat(4).slice(0, 190)
    for (let seed = 1; seed < 20; seed++) {
      const p = planHumanInput(text, seeded(seed))
      expect(p.mode).toBe('type')
      expect(joined(p.steps)).toBe(text)
      expect(p.totalMs).toBeLessThanOrEqual(HUMANIZE.typeBudgetMs)
      expect(p.steps.length).toBeLessThanOrEqual(40)
    }
  })

  it('多行短消息：行间 Shift+Enter', () => {
    const p = planHumanInput('第一行\n第二行', seeded(2))
    expect(p.mode).toBe('type')
    expect(p.steps.filter((s) => s.kind === 'newline')).toHaveLength(1)
    expect(joined(p.steps)).toBe('第一行\n第二行')
  })

  it('长消息（>200 字）一次粘贴；Markdown 触发符也粘贴；超长一次插入', () => {
    const long = '关于天气的说明。'.repeat(100)
    const p = planHumanInput(long)
    expect(p.mode).toBe('paste')
    expect(p.steps).toEqual([{ kind: 'paste', text: long }])
    expect(planHumanInput('- 列表项').mode).toBe('paste')
    expect(planHumanInput('1. 第一步').mode).toBe('paste')
    expect(planHumanInput('这是 **粗体**').mode).toBe('paste')
    expect(planHumanInput('a\n# 标题').mode).toBe('paste')
    expect(planHumanInput('x'.repeat(HUMANIZE.pasteMaxChars + 1)).mode).toBe('insert')
    expect(planHumanInput('').steps).toEqual([])
  })

  it('Markdown 触发符判断', () => {
    expect(hasMarkdownTrigger('你好')).toBe(false)
    expect(hasMarkdownTrigger('1+1=?')).toBe(false)
    expect(hasMarkdownTrigger('a - b')).toBe(false)
    expect(hasMarkdownTrigger('> 引用')).toBe(true)
    expect(hasMarkdownTrigger('```js')).toBe(true)
    expect(hasMarkdownTrigger('snake_case')).toBe(true)
  })
})

describe('按键信息（US 布局）', () => {
  it('字母 / 数字 / 符号 / 空格', () => {
    expect(keyInfoOf('a')).toEqual({ key: 'a', code: 'KeyA', vk: 65, shift: false })
    expect(keyInfoOf('A')).toEqual({ key: 'A', code: 'KeyA', vk: 65, shift: true })
    expect(keyInfoOf('7')).toEqual({ key: '7', code: 'Digit7', vk: 55, shift: false })
    expect(keyInfoOf('!')).toEqual({ key: '!', code: 'Digit1', vk: 49, shift: true })
    expect(keyInfoOf('?')).toEqual({ key: '?', code: 'Slash', vk: 191, shift: true })
    expect(keyInfoOf(' ')).toEqual({ key: ' ', code: 'Space', vk: 32, shift: false })
    expect(keyInfoOf('你')).toBeNull()
  })
})

describe('鼠标轨迹', () => {
  it('终点精确、点数 6–22、总时长在 moveMs 内、每段都有间隔', () => {
    for (let seed = 1; seed < 40; seed++) {
      const r = seeded(seed)
      const from = { x: 100 + seed * 3, y: 700 }
      const to = { x: 640, y: 820 - seed }
      const path = planMousePath(from, to, r)
      expect(path.at(-1)).toMatchObject({ x: to.x, y: to.y })
      expect(path.length).toBeGreaterThanOrEqual(6)
      expect(path.length).toBeLessThanOrEqual(22)
      const total = path.reduce((a, p) => a + p.dt, 0)
      expect(total).toBeGreaterThanOrEqual(HUMANIZE.moveMs[0] - path.length)
      expect(total).toBeLessThanOrEqual(HUMANIZE.moveMs[1] + path.length)
      expect(path.every((p) => p.dt >= 4)).toBe(true)
    }
  })

  it('不是直线（中间点偏离连线）', () => {
    const path = planMousePath({ x: 0, y: 0 }, { x: 400, y: 0 }, seeded(7))
    expect(Math.max(...path.map((p) => Math.abs(p.y)))).toBeGreaterThan(5)
  })

  it('距离很近时一步到位', () => {
    expect(planMousePath({ x: 10, y: 10 }, { x: 11, y: 10 })).toHaveLength(1)
  })

  it('起点在视口内', () => {
    for (let seed = 1; seed < 30; seed++) {
      const p = mouseStartNear({ x: 600, y: 860 }, seeded(seed), { w: 1280, h: 900 })
      expect(p.x).toBeGreaterThanOrEqual(1)
      expect(p.x).toBeLessThanOrEqual(1278)
      expect(p.y).toBeGreaterThanOrEqual(1)
      expect(p.y).toBeLessThanOrEqual(898)
    }
  })

  it('点击落点在目标内、不总是正中心；高元素只取前 48px', () => {
    const r = { left: 100, top: 200, width: 40, height: 40 }
    const pts = Array.from({ length: 50 }, (_, i) => pickClickPoint(r, seeded(i + 1)))
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(110)
      expect(p.x).toBeLessThanOrEqual(130)
      expect(p.y).toBeGreaterThanOrEqual(212)
      expect(p.y).toBeLessThanOrEqual(228)
    }
    expect(new Set(pts.map((p) => `${p.x},${p.y}`)).size).toBeGreaterThan(5)
    const tall = pickClickPoint({ left: 0, top: 0, width: 600, height: 300 }, seeded(9))
    expect(tall.y).toBeLessThanOrEqual(48)
  })
})

describe('停顿', () => {
  it('加载后「看一眼」：刚加载等 300–900ms，已经过去的时间不再等', () => {
    for (let seed = 1; seed < 20; seed++) {
      const d = lookDelay(0, seeded(seed))
      expect(d).toBeGreaterThanOrEqual(300)
      expect(d).toBeLessThanOrEqual(900)
      expect(lookDelay(500, seeded(seed))).toBeLessThanOrEqual(400)
    }
    expect(lookDelay(5000)).toBe(0)
    expect(lookDelay(Number.NaN)).toBe(0)
  })

  it('发送前停顿 80–540ms', () => {
    for (let seed = 1; seed < 50; seed++) {
      const d = beforeSendDelay(seeded(seed))
      expect(d).toBeGreaterThanOrEqual(80)
      expect(d).toBeLessThanOrEqual(540)
    }
  })

  it('between 取闭区间', () => {
    expect(between([5, 5])).toBe(5)
    expect(between([1, 3], () => 0.9999)).toBe(3)
  })
})

describe('滚轮', () => {
  it('拆成 60–140px 的若干次，合计等于位移，方向一致', () => {
    const s = planWheel(530, seeded(4))
    expect(s.reduce((a, x) => a + x.dy, 0)).toBe(530)
    expect(s.every((x) => x.dy > 0 && x.dy <= 140)).toBe(true)
    const up = planWheel(-200, seeded(5))
    expect(up.reduce((a, x) => a + x.dy, 0)).toBe(-200)
    expect(planWheel(100000).length).toBe(14)
  })
})

describe('窗口尺寸', () => {
  it('摘下时 0×0 不自洽；推算值与停车窗口原生值同一公式', () => {
    expect(nativeWindowOk({ outerWidth: 0, outerHeight: 0, screenX: 0, screenY: 0 }, { w: 1280, h: 900 })).toBe(false)
    expect(nativeWindowOk({ outerWidth: 1280, outerHeight: 985, screenX: 800, screenY: 360 }, { w: 1280, h: 900 })).toBe(true)
    // 实测：停车窗口 1280×985、screen avail 2880×1534（availTop 86）→ screenX 800 / screenY 360
    expect(plausibleWindow({ w: 1280, h: 900 }, { availWidth: 2880, availHeight: 1534, availLeft: 0, availTop: 86 })).toEqual({ outerWidth: 1280, outerHeight: 985, screenX: 800, screenY: 360 })
  })
})

describe('WebRTC 策略（配置表）', () => {
  it('有代理只走代理；直连与真 Chrome 一致（mDNS 匿名化本机地址）', () => {
    expect(webrtcPolicyFor(true)).toBe('disable_non_proxied_udp')
    expect(webrtcPolicyFor(false)).toBe('default')
    expect(BROWSER_ENV.pasteVia).toBe('clipboard')
  })
})
