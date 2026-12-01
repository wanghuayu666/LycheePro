import { describe, expect, it } from 'vitest'
import { CDP_SHIFT, cdpKeyEvents, GAP_MAX, GAP_MIN, hasNewline, MAX_SEGMENTS, NL_GAP_MAX, NL_GAP_MIN, planTyping, planTypingSteps, SEG_MAX, SEG_MIN, typingBudgetMs } from '../typing'

/** 可复现的伪随机 */
function lcg(seed = 7): () => number {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648
    return s / 2147483648
  }
}

const text = (n: number): string => Array.from({ length: n }, (_, i) => '甲乙丙丁戊己庚辛壬癸'[i % 10]).join('')

describe('planTyping 分段', () => {
  it('每段 20–60 字（最后一段可更短），拼回原文', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const t = text(500)
      const p = planTyping(t, lcg(seed))
      expect(p.segments.join('')).toBe(t)
      p.segments.slice(0, -1).forEach((s) => {
        const n = Array.from(s).length
        expect(n).toBeGreaterThanOrEqual(SEG_MIN)
        expect(n).toBeLessThanOrEqual(SEG_MAX)
      })
      expect(Array.from(p.segments.at(-1)!).length).toBeLessThanOrEqual(SEG_MAX)
    }
  })

  it('段间停顿 30–120ms，最后一段之后 0', () => {
    const p = planTyping(text(300), lcg(9))
    expect(p.delays.length).toBe(p.segments.length)
    expect(p.delays.at(-1)).toBe(0)
    p.delays.slice(0, -1).forEach((d) => {
      expect(d).toBeGreaterThanOrEqual(GAP_MIN)
      expect(d).toBeLessThanOrEqual(GAP_MAX)
    })
  })

  it('段数上限：长文本不超过 40 段', () => {
    for (const n of [2400, 5000, 20_000]) {
      const p = planTyping(text(n), lcg(n))
      expect(p.segments.length).toBeLessThanOrEqual(MAX_SEGMENTS)
      expect(p.segments.join('')).toBe(text(n))
    }
  })

  it('短文本一段；空文本零段', () => {
    expect(planTyping('1+1=?', lcg()).segments).toEqual(['1+1=?'])
    expect(planTyping('', lcg()).segments).toEqual([])
  })

  it('按码点切，不拆 emoji', () => {
    const t = '😀'.repeat(130)
    const p = planTyping(t, lcg(3))
    expect(p.segments.join('')).toBe(t)
    for (const s of p.segments) expect(s).toMatch(/^(?:😀)+$/u)
  })
})

describe('planTypingSteps 多行（Shift+Enter 分隔）', () => {
  const texts = (r: ReturnType<typeof planTypingSteps>) => r.steps.filter((s) => s.kind === 'text').map((s) => (s as { text: string }).text)
  const rebuild = (r: ReturnType<typeof planTypingSteps>) => r.steps.map((s) => (s.kind === 'newline' ? '\n' : s.text)).join('')

  it('文字段里不含任何换行；换行变成 newline 步', () => {
    const t = '第一行\n第二行\r\n第三行\r第四行'
    const r = planTypingSteps(t, lcg())
    for (const s of texts(r)) expect(hasNewline(s)).toBe(false)
    expect(r.steps.filter((s) => s.kind === 'newline').length).toBe(3)
    expect(rebuild(r)).toBe('第一行\n第二行\n第三行\n第四行')
  })

  it('连续空行保留为连续 newline，首尾换行也保留', () => {
    const r = planTypingSteps('\nA\n\n\nB\n', lcg())
    expect(r.steps.map((s) => (s.kind === 'newline' ? 'NL' : s.text))).toEqual(['NL', 'A', 'NL', 'NL', 'NL', 'B', 'NL'])
  })

  it('长行内仍按 20–60 字分段', () => {
    const t = text(200) + '\n' + text(130)
    const r = planTypingSteps(t, lcg(11))
    expect(rebuild(r)).toBe(t)
    const lines = rebuild(r).split('\n')
    expect(lines.length).toBe(2)
    // 每行除最后一段外 20–60 字
    let cur: string[] = []
    const perLine: string[][] = []
    for (const s of r.steps) {
      if (s.kind === 'newline') {
        perLine.push(cur)
        cur = []
      } else cur.push(s.text)
    }
    perLine.push(cur)
    for (const segs of perLine)
      segs.slice(0, -1).forEach((s) => {
        expect(Array.from(s).length).toBeGreaterThanOrEqual(SEG_MIN)
        expect(Array.from(s).length).toBeLessThanOrEqual(SEG_MAX)
      })
  })

  it('停顿：文字后 30–120ms，换行后 20–60ms，最后一步 0', () => {
    const r = planTypingSteps(text(100) + '\n' + text(100) + '\n\nend', lcg(5))
    expect(r.delays.length).toBe(r.steps.length)
    expect(r.delays.at(-1)).toBe(0)
    r.steps.slice(0, -1).forEach((s, i) => {
      const d = r.delays[i]!
      if (s.kind === 'newline') {
        expect(d).toBeGreaterThanOrEqual(NL_GAP_MIN)
        expect(d).toBeLessThanOrEqual(NL_GAP_MAX)
      } else {
        expect(d).toBeGreaterThanOrEqual(GAP_MIN)
        expect(d).toBeLessThanOrEqual(GAP_MAX)
      }
    })
  })

  it('段数上限：长多行文本的文字段数 ≤ 40 + 行数', () => {
    const t = Array.from({ length: 60 }, (_, i) => text(80 + i)).join('\n')
    const r = planTypingSteps(t, lcg(2))
    expect(rebuild(r)).toBe(t)
    expect(texts(r).length).toBeLessThanOrEqual(MAX_SEGMENTS + 60)
  })

  it('无换行时与单行计划同样拼回原文', () => {
    const r = planTypingSteps('1+1=?', lcg())
    expect(r.steps).toEqual([{ kind: 'text', text: '1+1=?' }])
    expect(r.delays).toEqual([0])
  })
})

describe('cdpKeyEvents 可信按键', () => {
  it('Shift+Enter 带 Shift 修饰和回车字符', () => {
    const ev = cdpKeyEvents('Enter', true)!
    expect(ev.down).toMatchObject({ type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: CDP_SHIFT, text: '\r' })
    expect(ev.up).toMatchObject({ type: 'keyUp', key: 'Enter', modifiers: CDP_SHIFT })
    expect(ev.up.text).toBeUndefined()
  })
  it('Enter 无修饰；Escape 用 rawKeyDown 不带文字；未知键 null', () => {
    expect(cdpKeyEvents('Enter')!.down.modifiers).toBe(0)
    expect(cdpKeyEvents('Escape')!.down).toMatchObject({ type: 'rawKeyDown', windowsVirtualKeyCode: 27 })
    expect(cdpKeyEvents('Escape')!.down.text).toBeUndefined()
    expect(cdpKeyEvents('F13')).toBeNull()
  })
})

describe('typingBudgetMs', () => {
  it('换行越多预算越大，且覆盖最坏情况的停顿总和', () => {
    const t = Array.from({ length: 50 }, () => text(30)).join('\n')
    expect(typingBudgetMs(t)).toBeGreaterThan(typingBudgetMs(t.replace(/\n/g, '')))
    // 最坏：每段 120ms + 每次换行（按键 110ms + 40ms + 60ms）
    const r = planTypingSteps(t, () => 0.999)
    const worst = r.steps.length * 120 + 50 * 210
    expect(typingBudgetMs(t)).toBeGreaterThan(worst)
  })
})
