import { describe, expect, it } from 'vitest'
import { DOM_FALLBACK_GEN_ONLY_MS, domFallbackGraceMs, isFreshRoot, SETTLE_DEFAULTS, SettleTracker, shouldShowLive, shouldStartDomTurn, workingHint } from '../tracking'

describe('「仍在工作」状态', () => {
  it('Grok 研究模式状态行', () => {
    expect(workingHint('已工作 10 秒 · 权衡选项')).toBe(true)
    expect(workingHint('已工作 7 分钟 4 秒 · 已浏览 5 页 · 15 个来源')).toBe(true)
    expect(workingHint('Thinking')).toBe(true)
    expect(workingHint('Researching · 12 sources')).toBe(true)
    expect(workingHint('正在搜索网页…')).toBe(true)
  })
  it('完成态 / 普通文字不算', () => {
    expect(workingHint('Thought for 12s')).toBe(false)
    expect(workingHint('已思考 12 秒')).toBe(false)
    expect(workingHint('这个脚本统计图片数量')).toBe(false)
    expect(workingHint('')).toBe(false)
  })
})

describe('网络流结束后的收尾判定', () => {
  const run = (frames: { at: number; generating: boolean; text: string; working?: boolean }[]): string[] => {
    const tr = new SettleTracker(0)
    return frames.map((f) => tr.observe(f.at, { generating: f.generating, text: f.text, working: !!f.working }))
  }
  it('页面已停：DOM 静止 1.5 秒才结束', () => {
    expect(run([
      { at: 0, generating: false, text: 'a' },
      { at: 1000, generating: false, text: 'a' },
      { at: 1500, generating: false, text: 'a' }
    ])).toEqual(['wait', 'wait', 'done'])
  })
  it('Grok：网络流 17 秒结束，页面继续生成 7 分钟（停止按钮在、计时在跳）→ 一直等，停了再静止 1.5 秒才结束', () => {
    const frames: { at: number; generating: boolean; text: string; working?: boolean }[] = []
    for (let s = 0; s <= 420; s += 1) frames.push({ at: s * 1000, generating: true, text: `已工作 ${17 + s} 秒`, working: true })
    frames.push({ at: 421_000, generating: false, text: '最终答案' })
    frames.push({ at: 422_000, generating: false, text: '最终答案' })
    frames.push({ at: 422_600, generating: false, text: '最终答案' })
    const v = run(frames)
    expect(v.slice(0, 421).every((x) => x === 'wait')).toBe(true)
    expect(v.slice(-3)).toEqual(['wait', 'wait', 'done'])
  })
  it('停止按钮不在、但还显示「工作中」：计时按分钟跳也不提前结束（静止 75 秒才算）', () => {
    const tr = new SettleTracker(0)
    expect(tr.observe(0, { generating: false, text: '已工作 3 分钟', working: true })).toBe('wait')
    expect(tr.observe(59_000, { generating: false, text: '已工作 3 分钟', working: true })).toBe('wait')
    expect(tr.observe(60_000, { generating: false, text: '已工作 4 分钟', working: true })).toBe('wait')
    expect(tr.observe(60_000 + SETTLE_DEFAULTS.workingQuietMs, { generating: false, text: '已工作 4 分钟', working: true })).toBe('done')
  })
  it('停止按钮一直在但 DOM 完全不动（Gemini 组件卡住）：20 秒后视为卡住', () => {
    const tr = new SettleTracker(0)
    expect(tr.observe(0, { generating: true, text: 'x', working: false })).toBe('wait')
    expect(tr.observe(19_000, { generating: true, text: 'x', working: false })).toBe('wait')
    expect(tr.observe(20_000, { generating: true, text: 'x', working: false })).toBe('stuck')
  })
  it('整体上限 30 分钟', () => {
    const tr = new SettleTracker(0)
    expect(tr.observe(0, { generating: true, text: '0', working: true })).toBe('wait')
    expect(tr.observe(SETTLE_DEFAULTS.capMs - 60_000, { generating: true, text: '1', working: true })).toBe('wait')
    expect(tr.observe(SETTLE_DEFAULTS.capMs - 1, { generating: true, text: '1', working: true })).toBe('wait')
    expect(tr.observe(SETTLE_DEFAULTS.capMs, { generating: true, text: '2', working: true })).toBe('cap')
  })
  it('DOM 明显比网络流多时才改用实时显示', () => {
    expect(shouldShowLive(0, 30)).toBe(true)
    expect(shouldShowLive(500, 510)).toBe(false)
    expect(shouldShowLive(500, 800)).toBe(true)
    expect(shouldShowLive(0, 10)).toBe(false)
  })
})

describe('本轮助手消息判定（isFreshRoot）', () => {
  const OLD = '上一轮的回复内容这是一段很长的文字'
  it('Gemini 重渲染：上一轮回复变成内容相同的新元素 → 旧', () => {
    expect(isFreshRoot({ text: OLD, baseText: OLD, inStale: false })).toBe('stale')
  })
  it('新增空占位 → 待定（无字不显示）', () => {
    expect(isFreshRoot({ text: '', baseText: OLD, inStale: false })).toBe('pending')
  })
  it('新元素有了本轮文字 → 新', () => {
    expect(isFreshRoot({ text: '你好', baseText: OLD, inStale: false })).toBe('fresh')
    expect(isFreshRoot({ text: '你好', baseText: '', inStale: false })).toBe('fresh')
  })
  it('同一元素续写（文字变长）→ 新；没变 → 旧', () => {
    expect(isFreshRoot({ text: OLD + '继续', baseText: OLD, inStale: true, staleTextAtSend: OLD, sameAsBaseEl: true })).toBe('fresh')
    expect(isFreshRoot({ text: OLD, baseText: OLD, inStale: true, staleTextAtSend: OLD, sameAsBaseEl: true })).toBe('stale')
    // 没进 stale 集合但就是发送前最后一条：以 baseText 为快照
    expect(isFreshRoot({ text: OLD + '继续', baseText: OLD, inStale: false, sameAsBaseEl: true })).toBe('fresh')
  })
  it('stale 元素：文字相对发送时快照变化 → 新；没变 / 没快照 → 旧；被清空 → 待定', () => {
    expect(isFreshRoot({ text: '更早的回复改了', baseText: OLD, inStale: true, staleTextAtSend: '更早的回复' })).toBe('fresh')
    expect(isFreshRoot({ text: '更早的回复', baseText: OLD, inStale: true, staleTextAtSend: '更早的回复' })).toBe('stale')
    expect(isFreshRoot({ text: '更早的回复', baseText: OLD, inStale: true })).toBe('stale')
    expect(isFreshRoot({ text: '', baseText: OLD, inStale: true, staleTextAtSend: '更早的回复' })).toBe('pending')
  })
  it('首条消息（发送前没有助手消息）：新元素有字即新', () => {
    expect(isFreshRoot({ text: 'hello', baseText: '', inStale: false })).toBe('fresh')
    expect(isFreshRoot({ text: '', baseText: '', inStale: false })).toBe('pending')
  })
})

describe('DOM 兜底开始条件', () => {
  it('确认是新的根 → 开始；旧根 / 没有根且页面不在生成 → 不开始', () => {
    expect(shouldStartDomTurn('fresh', false)).toBe(true)
    expect(shouldStartDomTurn('stale', false)).toBe(false)
    expect(shouldStartDomTurn(null, false)).toBe(false)
    expect(shouldStartDomTurn('pending', false)).toBe(false)
  })
  it('页面在生成：新占位 → 开始；旧根 → 等到生成足够久才开始', () => {
    expect(shouldStartDomTurn('pending', true)).toBe(true)
    expect(shouldStartDomTurn('stale', true, 2000)).toBe(false)
    expect(shouldStartDomTurn(null, true, 5000)).toBe(false)
    expect(shouldStartDomTurn('stale', true, DOM_FALLBACK_GEN_ONLY_MS)).toBe(true)
  })
  it('等待期：Gemini 4 秒，其它平台 1.5 秒', () => {
    expect(domFallbackGraceMs('gemini')).toBe(4000)
    for (const p of ['chatgpt', 'claude', 'deepseek', 'grok']) expect(domFallbackGraceMs(p)).toBe(1500)
  })
})
