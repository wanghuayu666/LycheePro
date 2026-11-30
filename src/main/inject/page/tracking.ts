/**
 * 回合跟踪的纯函数（不碰 DOM，便于单测）：
 *   - 线程地址判断统一在 shared/thread.ts
 *   - 「仍在工作」状态文字识别（Grok 研究模式「已工作 N 分钟 · 已浏览 N 页」等）
 *   - 收尾判定：网络流结束后，页面停止生成且 DOM 静止足够久才定稿，整体有上限
 */

/* ------------------------------------------------------------------ 「仍在工作」 */

const WORKING_RE =
  /已工作|正在(思考|搜索|研究|浏览|分析|整理|撰写|生成|阅读|查找|规划)|(思考|研究|搜索|浏览|分析|生成)中|权衡|\bThinking\b(?!\s+for)|\bResearching\b|\bSearching\b|\bBrowsing\b|\bWorking\b(?!\s+for)|\bAnalyzing\b|\bReasoning\b(?!\s+for)|\bPlanning\b/i
const DONE_RE = /已思考\s*\d|思考了|Thought for|Worked for|已完成|研究完成|\bFinished\b|\bCompleted\b/i

/** 状态文字是否表示页面仍在工作（只看开头一段状态区文字；完成态「已思考 N 秒 / Thought for」不算） */
export function workingHint(statusText: string): boolean {
  const s = (statusText || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  if (!s) return false
  if (!WORKING_RE.test(s)) return false
  // 只有完成态字样、没有进行态字样时不算；两者都有（例如「已工作 7 分钟 · 已完成 3 步」）仍按进行中，交给静止时间判断
  return !(DONE_RE.test(s) && !/已工作|正在|\bThinking\b(?!\s+for)|Researching|Searching|Browsing/i.test(s))
}

/* ------------------------------------------------------------------ 收尾判定 */

export interface SettleOptions {
  /** 页面不在生成时，DOM 需静止多久 */
  quietMs: number
  /** 页面仍显示「工作中」状态时，DOM 静止多久才认为其实已经结束（计时器按分钟跳动时需 >60 秒） */
  workingQuietMs: number
  /** 停止按钮一直在、但 DOM 长时间完全不动（例如 Gemini 组件渲染卡住）：视为卡住，按结束处理 */
  stuckMs: number
  /** 整体上限（与主进程硬上限对齐） */
  capMs: number
}

export const SETTLE_DEFAULTS: SettleOptions = { quietMs: 1500, workingQuietMs: 75_000, stuckMs: 20_000, capMs: 30 * 60_000 }

export type SettleVerdict = 'wait' | 'done' | 'stuck' | 'cap'

/**
 * 网络流结束后的收尾跟踪：每次轮询喂入「是否显示停止按钮」「本轮助手消息文字」「是否有工作中状态」，返回是否可以定稿。
 *   - 停止按钮在且没有工作状态：DOM 一直在变就等；完全不动超过 stuckMs → stuck（按结束处理）
 *   - 有工作状态（无论停止按钮）：DOM 静止不到 workingQuietMs 就等
 *   - 否则：DOM 静止 ≥ quietMs → done
 *   - 超过 capMs → cap
 */
export class SettleTracker {
  private lastText: string | null = null
  private lastChange: number
  readonly startedAt: number
  constructor(
    now: number,
    readonly opts: SettleOptions = SETTLE_DEFAULTS
  ) {
    this.startedAt = now
    this.lastChange = now
  }

  observe(now: number, s: { generating: boolean; text: string; working: boolean }): SettleVerdict {
    if (this.lastText === null) this.lastText = s.text
    else if (s.text !== this.lastText) {
      this.lastText = s.text
      this.lastChange = now
    }
    if (now - this.startedAt >= this.opts.capMs) return 'cap'
    const quiet = now - this.lastChange
    if (s.working) return quiet >= this.opts.workingQuietMs ? 'done' : 'wait'
    if (s.generating) return quiet >= this.opts.stuckMs ? 'stuck' : 'wait'
    return quiet >= this.opts.quietMs ? 'done' : 'wait'
  }

  /** 距离最近一次 DOM 变化多久 */
  quietFor(now: number): number {
    return now - this.lastChange
  }
}

/** 收尾等待中是否改用 DOM 实时显示：DOM 里的文字明显比网络流解析到的多（网络流没解析到 / 后续内容走了没识别的请求） */
export function shouldShowLive(l1TextLen: number, domTextLen: number): boolean {
  return domTextLen > l1TextLen + 20 && domTextLen > l1TextLen * 1.1
}

/* ------------------------------------------------------------------ 本轮助手消息判定 */

/** 'fresh' = 确认是本轮的新回复（有字）；'stale' = 发送前就有的旧回复；'pending' = 新出现 / 刚变化但还没有字（等有字再显示） */
export type RootVerdict = 'fresh' | 'stale' | 'pending'

/**
 * 判断最后一条助手消息元素是不是本轮的回复（按内容，不只按元素身份）：
 *   - 发送前就在页面上的元素（stale 集合 / 就是发送前最后一条）：文字与发送时的快照相同 → 旧；没有快照 → 旧；文字变了 → 新（续写 / 重新生成）
 *   - 发送后新出现的元素：没字 → 待定；文字与发送前最后一条（baseText）完全相同 → 旧（Gemini 发送时会重渲染对话区，上一轮回复变成内容相同的新元素）；否则 → 新
 * text / baseText / staleTextAtSend 都应是同一种归一化后的文字（normText(innerText)）。
 */
export function isFreshRoot(o: {
  text: string
  baseText: string
  inStale: boolean
  /** stale 元素在发送时的文字快照（没记录则为 undefined） */
  staleTextAtSend?: string | undefined
  /** 就是发送前记录的最后一条助手消息元素 */
  sameAsBaseEl?: boolean
}): RootVerdict {
  const text = o.text || ''
  if (o.inStale || o.sameAsBaseEl) {
    const snap = o.staleTextAtSend ?? (o.sameAsBaseEl ? o.baseText : undefined)
    if (snap === undefined || text === snap) return 'stale'
    return text ? 'fresh' : 'pending'
  }
  if (!text) return 'pending'
  if (o.baseText && text === o.baseText) return 'stale'
  return 'fresh'
}

/** 页面一直在生成、却迟迟没有新的助手消息元素：等这么久后也开 DOM 兜底回合（只开回合，内容仍只显示确认是新的根） */
export const DOM_FALLBACK_GEN_ONLY_MS = 10_000

/**
 * DOM 兜底何时开始：根确认是新的（有字）；或页面在生成且根是新出现的（还没字，先开回合、有字再显示）；
 * 或页面在生成已等了 DOM_FALLBACK_GEN_ONLY_MS 仍没有新根（研究模式等先只显示状态区的情况，回合照开，内容照样只取新根）。
 */
export function shouldStartDomTurn(verdict: RootVerdict | null, generating: boolean, waitedMs = 0): boolean {
  if (verdict === 'fresh') return true
  if (!generating) return false
  return verdict === 'pending' || waitedMs >= DOM_FALLBACK_GEN_ONLY_MS
}

/** DOM 兜底等待多久没看到生成请求才开始：Gemini 的 StreamGenerate 识别和首字常在 2–10 秒，等 4 秒；其它平台 1.5 秒 */
export function domFallbackGraceMs(platform: string): number {
  return platform === 'gemini' ? 4000 : 1500
}
