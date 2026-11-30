/**
 * 账号页空闲节流与常驻上限的纯逻辑（无 Electron 依赖，便于单测）。
 *
 * 空闲 = 不在生成（非 busy、没有未收尾的回合、没有进行中的截图）、原网页没显示在前台、且最近 10 秒没有捕获活动。
 * 空闲时：开启后台节流 + 视图设为不可见（页面变 hidden，rAF / CSS 动画停）+ 暂停装饰性无限动画；
 * 任何发送 / 捕获 / 显示前立即恢复。捕获进行中绝不节流。
 */
import type { CapUp } from '@shared/capture'

/** 回合结束后多久进入空闲 */
export const IDLE_GRACE_MS = 10_000
/** 回合开始了却一直没有 turn_final：距最后一次捕获活动超过这么久才视为结束（页面刷新 / 异常中断的兜底） */
export const OPEN_TURN_MAX_MS = 10 * 60_000

export interface IdleInput {
  now: number
  /** 原网页正显示在主窗口 */
  shown: boolean
  /** 账号运行状态为忙碌（chatService 从发送前到回合结束一直置 busy） */
  busy: boolean
  /** 进行中的截图（capture）数 */
  capturing: number
  /** 未收尾回合（turn_start 之后、turn_final 之前） */
  openTurn: boolean
  /** 最近一次捕获活动（上行捕获消息 / 下行指令 / 截图 / 创建页面）的时间 */
  lastActivity: number
}

export interface IdleDecision {
  /** 是否应进入空闲节流 */
  idle: boolean
  /** 多少毫秒后需要重新判断（null = 状态不会随时间变化，等事件触发） */
  recheckIn: number | null
}

export function idleDecision(i: IdleInput): IdleDecision {
  if (i.shown || i.busy || i.capturing > 0) return { idle: false, recheckIn: null }
  const since = i.now - i.lastActivity
  if (i.openTurn) {
    if (since < OPEN_TURN_MAX_MS) return { idle: false, recheckIn: OPEN_TURN_MAX_MS - since }
  }
  if (since < IDLE_GRACE_MS) return { idle: false, recheckIn: IDLE_GRACE_MS - since }
  return { idle: true, recheckIn: null }
}

/** 上行消息里算「捕获活动」的类型（log / hello / identity / quota / 登录信号等页面周期性消息不算，否则永远进不了空闲） */
const ACTIVITY_UP = new Set<CapUp['type']>([
  'turn_start',
  'turn_delta',
  'turn_end',
  'turn_final',
  'asset_request',
  'reply',
  'input_request',
  'app_frame',
  'app_frame_miss'
])

export function isActivityUp(type: string): boolean {
  return ACTIVITY_UP.has(type as CapUp['type'])
}

/** 回合跟踪：turn_start 打开，turn_final 关闭（turn_end 之后页面还要做 L2 复核 / 资源收尾，不能算结束） */
export function nextOpenTurn(cur: string | null, msg: { type: string; turnId?: string }): string | null {
  if (msg.type === 'turn_start' && msg.turnId) return msg.turnId
  if (msg.type === 'turn_final' && (!cur || !msg.turnId || msg.turnId === cur)) return null
  return cur
}

/* 内存压力判定见 pressure.ts，档位策略见 tiers.ts */

/* ------------------------------------------------------------------ 注入到账号页的暂停 / 恢复 */

/** 已知的装饰性动画（Gemini 输入框流光 nl-blob、顶部渐变条；ChatGPT 边缘渐隐）：空闲时暂停 */
export const IDLE_PAUSE_CSS =
  '[class*="nl-blob"],[class*="nl-blob"] *,.gradient-strip,.gradient-strip *,[class*="edge-fade"],[class*="edge-fade"] *' +
  '{animation-play-state:paused !important}'

const PAUSED_KEY = '__lizhiIdlePausedAnims'

/** 页面内：暂停所有正在运行的无限循环动画（记下来，恢复时只恢复这些） */
export const IDLE_PAUSE_JS = `(() => {
  const keep = [];
  try {
    for (const a of document.getAnimations()) {
      try {
        const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
        if (t && t.iterations === Infinity && a.playState === 'running') { a.pause(); keep.push(a); }
      } catch (e) {}
    }
  } catch (e) {}
  const prev = window['${PAUSED_KEY}'] || [];
  window['${PAUSED_KEY}'] = prev.concat(keep);
  return keep.length;
})()`

export const IDLE_RESUME_JS = `(() => {
  const list = window['${PAUSED_KEY}'] || [];
  window['${PAUSED_KEY}'] = [];
  let n = 0;
  for (const a of list) { try { if (a.playState === 'paused') { a.play(); n++; } } catch (e) {} }
  return n;
})()`
