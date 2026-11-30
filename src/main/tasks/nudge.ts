/**
 * 派单提醒与派单卡（FIXPLAN 第 16 节）：
 *   - 必须派单档的回复没派出任务 → 自动给同一个 AI 追发一次（内部消息，带新的必须派单任务码，计入轮次，每条最多 1 次）；
 *   - 追发后仍没派 → 「未派单」卡：直接交给 Agent / 换个 AI 再问；
 *   - 由你判断档 AI 在末尾反问「要交给本地 Agent 执行吗」→ 派单确认卡：交给 Agent / 不用。
 * 这里只放文案与纯判定，执行在 TaskService。
 */
import type { LzMessage } from '@shared/types'

/** 自动追发给网页 AI 的话（前面由 ChatService 加上必须派单的任务码行） */
export function nudgeText(reason?: string): string {
  return `用户已明确要求交给执行 Agent 处理（判定：${reason || '必须派单'}）。不要再询问用户，直接输出 lizhi-task 任务单。`
}

/** 用户在确认卡上点「交给 Agent」后发给网页 AI 的话 */
export const CONFIRM_TEXT = '用户确认交给执行 Agent，请直接输出 lizhi-task 任务单。'

/** 自动追发后挂在原回复上的信息提示 */
export const NUDGED_NOTICE = 'AI 没有按要求派单，已自动提醒它重新输出任务单'

/** 确认卡标题与说明 */
export const ASK_TITLE = 'AI 在问：要交给本地 Agent 执行吗？'
export const ASK_MESSAGE = '点「交给 Agent」会让这个 AI 直接输出任务单并派给执行 Agent；不需要就点「不用」。'

/** 未派单卡标题 */
export const MUST_FAILED_TITLE = '未派单'

/** 本轮是不是「必须派单」档：新消息看 taskIntent，旧消息看发出去的任务码行 */
export function isMustTurn(m: Pick<LzMessage, 'taskIntent' | 'sentText' | 'taskCode'>): boolean {
  if (!m.taskCode) return false
  if (m.taskIntent) return m.taskIntent === 'must'
  const line = new RegExp(`【荔枝\\s*·\\s*任务码\\s*${m.taskCode}\\s*·\\s*必须派单`)
  return line.test(m.sentText ?? '')
}

export type NoDispatchPlan =
  /** 自动追发一次 */
  | { kind: 'nudge' }
  /** 挂「未派单」卡（直接交给 Agent / 换个 AI 再问），why 为卡片说明 */
  | { kind: 'must_failed'; why: string }
  /** 挂派单确认卡 */
  | { kind: 'ask' }
  /** 什么都不做 */
  | { kind: 'none' }

/**
 * 一条有任务码的回复没有派出任何任务（也没有等用户确认的占位符任务单）时该怎么办。纯函数。
 * - 派单提醒的回复（nudgeOf）仍没派 → 未派单卡（不再追发）
 * - 必须派单档：停止派单 → 不管；已追发过 → 不再追发；下一轮会超最大轮次 → 直接挂未派单卡；否则自动追发
 *   （AI 在必须派单档反问也走追发，不挂确认卡）
 * - 由你判断档：AI 末尾反问是否交给 Agent → 确认卡
 */
export function planNoDispatch(o: {
  must: boolean
  /** 这条回复本身是派单提醒的回复 */
  nudgeReply?: 'must' | 'confirm'
  /** 会话当前选择了「停止派单」 */
  stopped: boolean
  round: number
  maxRounds: number
  /** 这条已经追发过 */
  alreadyNudged: boolean
  /** AI 在末尾反问是否交给 Agent */
  asked: boolean
  reason?: string
}): NoDispatchPlan {
  if (o.stopped) return { kind: 'none' }
  const why = o.reason ? `（判定：${o.reason}）` : ''
  if (o.nudgeReply) {
    return {
      kind: 'must_failed',
      why: o.nudgeReply === 'confirm' ? `你已确认交给 Agent，AI 仍没有输出任务单${why}` : `已自动提醒过一次，AI 仍没有输出任务单${why}`
    }
  }
  if (o.must) {
    if (o.alreadyNudged) return { kind: 'none' }
    if (o.round + 1 >= Math.max(1, o.maxRounds)) return { kind: 'must_failed', why: `AI 没有按要求输出任务单，已到最大协作轮次（${Math.max(1, o.maxRounds)}），没有自动提醒${why}` }
    return { kind: 'nudge' }
  }
  return o.asked ? { kind: 'ask' } : { kind: 'none' }
}
