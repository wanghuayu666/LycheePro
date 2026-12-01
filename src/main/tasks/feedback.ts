/**
 * 执行结果回灌消息：把一批任务的结果整理成一条消息发回网页 AI 审阅。纯函数。
 */
import type { LzTask, TaskStatus } from '@shared/types'
import { RELAY_MAX_CHARS, sanitizeRelay } from '../../shared/outbound'

/** 粗略的行级 diff 统计：去掉公共前后缀后剩余行数 */
export function diffStats(oldText: string | undefined, newText: string): { added: number; removed: number; prefix: number; oldMid: string[]; newMid: string[] } {
  const a = oldText === undefined || oldText === '' ? [] : oldText.split('\n')
  const b = newText === '' ? [] : newText.split('\n')
  let p = 0
  while (p < a.length && p < b.length && a[p] === b[p]) p++
  let s = 0
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++
  const oldMid = a.slice(p, a.length - s)
  const newMid = b.slice(p, b.length - s)
  return { added: newMid.length, removed: oldMid.length, prefix: p, oldMid, newMid }
}

/** 紧凑 diff 文本（diff 代码块内容），超长截断 */
export function compactDiff(oldText: string | undefined, newText: string, maxLines = 40): string {
  const d = diffStats(oldText, newText)
  const lines: string[] = []
  const isNew = oldText === undefined
  lines.push(isNew ? `@@ 新文件，${d.added} 行 @@` : `@@ 第 ${d.prefix + 1} 行起 -${d.removed} +${d.added} @@`)
  for (const l of d.oldMid) lines.push('-' + l)
  for (const l of d.newMid) lines.push('+' + l)
  if (lines.length > maxLines) {
    const more = lines.length - maxLines
    return [...lines.slice(0, maxLines), `… 另有 ${more} 行省略`].join('\n')
  }
  return lines.join('\n')
}

/** diff 步骤的 text：第一行统计，后面是紧凑 diff */
export function diffStepText(oldText: string | undefined, newText: string): string {
  const d = diffStats(oldText, newText)
  return `${oldText === undefined ? '新文件 ' : ''}+${d.added} -${d.removed}\n${compactDiff(oldText, newText)}`
}

export function parseDiffStepText(text: string | undefined): { stat: string; body: string } {
  const t = text ?? ''
  const i = t.indexOf('\n')
  return i === -1 ? { stat: t, body: '' } : { stat: t.slice(0, i), body: t.slice(i + 1) }
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: '⏳ 排队中',
  running: '▶️ 执行中',
  waiting_approval: '🔐 等待审批',
  done: '✅ 完成',
  failed: '❌ 失败',
  cancelled: '⏹ 已取消',
  skipped: '⏭ 已跳过'
}

export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s
  const head = Math.floor(max * 0.35)
  const tail = max - head
  return `${s.slice(0, head)}\n…（中间省略 ${s.length - max} 字）…\n${s.slice(s.length - tail)}`
}

function fmtDuration(t: LzTask): string {
  if (!t.startedAt || !t.endedAt) return ''
  const s = Math.max(0, Math.round((t.endedAt - t.startedAt) / 1000))
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`
}

export interface FeedbackOptions {
  round: number
  maxRounds: number
  agentName: (agentId: string) => string
  /** 总字数上限，默认 1500（FIXPLAN #37 P0-2：自动回传只发摘要） */
  maxChars?: number
}

/**
 * 生成回灌消息（FIXPLAN #37 P0-2，所有平台通用）：只发 ≤1500 字的摘要 ——
 * 每个任务的状态、目标、结果摘要（去掉代码块 / 文件原文、URL、IP、节点链接、凭据样式字符串、危险命令行）与改动文件名（最多 8 个），
 * 不再附 diff 与本机文件原文。敏感话题拦截在发送闸门里统一做（国内平台强制）。
 */
export function buildFeedbackMessage(tasks: LzTask[], opts: FeedbackOptions): string {
  const max = opts.maxChars ?? RELAY_MAX_CHARS
  const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length
  const head: string[] = []
  head.push(`【荔枝 · 执行结果 · 第 ${opts.round}/${opts.maxRounds} 轮】`)
  head.push(`上一条回复里的 ${tasks.length} 个任务已结束（完成 ${count('done')}，失败 ${count('failed')}，跳过 ${count('skipped')}，取消 ${count('cancelled')}）。以下是摘要：`)
  const tail: string[] = []
  if (opts.round >= opts.maxRounds) tail.push('已到协作轮次上限：请不要再输出任务单，直接向用户总结结果与遗留问题。')
  else tail.push('如未达成目标，可以再给出任务单；已完成就直接向用户简要总结。')
  const fixed = head.join('\n').length + tail.join('\n').length + 8
  const per = Math.max(160, Math.floor((max - fixed) / Math.max(1, tasks.length)))
  const sections = tasks.map((t, i) => taskSection(t, i + 1, per, opts))
  let body = sections.join('\n\n')
  const room = Math.max(0, max - fixed)
  if (body.length > room) body = `${body.slice(0, Math.max(0, room - 10))}\n…（已截断）`
  return `${head.join('\n')}\n\n${body}\n\n${tail.join('\n')}`
}

function taskSection(t: LzTask, idx: number, budget: number, opts: FeedbackOptions): string {
  const out: string[] = []
  const meta = [opts.agentName(t.agentId) || '（无）']
  const dur = fmtDuration(t)
  if (dur) meta.push(dur)
  out.push(`${idx}. ${t.title} — ${STATUS_LABEL[t.status]}（${meta.join(' · ')}）`)
  out.push(`- 目标：${sanitizeRelay(t.goal, 160)}`)
  const files = new Map<string, string>()
  for (const d of t.log) if (d.kind === 'diff' && d.title) files.set(d.title, parseDiffStepText(d.text).stat)
  const fileLine = files.size
    ? `- 改动文件（${files.size}）：${[...files.keys()]
        .slice(0, 8)
        .map((p) => sanitizeRelay(p, 80))
        .join('、')}${files.size > 8 ? ` 等` : ''}`
    : ''
  const failed = t.log.filter((s) => s.kind === 'tool' && s.status === 'error').length
  const denied = t.log.filter((s) => s.kind === 'permission' && s.status === 'error').length
  const extra = [failed ? `失败的工具调用 ${failed} 次` : '', denied ? `被拒绝的操作 ${denied} 次` : ''].filter(Boolean).join('，')
  const used = out.join('\n').length + fileLine.length + extra.length + 20
  const summary = (t.summary || '').trim() || (t.status === 'skipped' ? '前置任务未成功，已跳过。' : '（无输出）')
  const clean = sanitizeRelay(summary, Math.max(80, budget - used)).replace(/```\s*lizhi[-_]?task/gi, '```text')
  out.push(`- 结果：${clean.includes('\n') ? `\n${indentBlock(clean)}` : clean}`)
  if (fileLine) out.push(fileLine)
  if (extra) out.push(`- ${extra}`)
  return out.join('\n')
}

function indentBlock(s: string): string {
  // 用引用块包住，避免执行输出里的 markdown 破坏结构；去掉里面的任务单围栏防止误派单
  return s
    .replace(/```\s*lizhi[-_]?task/gi, '```text')
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')
}
