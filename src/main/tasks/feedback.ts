/**
 * 执行结果回灌消息：把一批任务的结果整理成一条消息发回网页 AI 审阅。纯函数。
 */
import type { LzTask, TaskStatus } from '@shared/types'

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
  /** 总字数上限，默认 12000 */
  maxChars?: number
}

/** 生成回灌消息 */
export function buildFeedbackMessage(tasks: LzTask[], opts: FeedbackOptions): string {
  const max = opts.maxChars ?? 12_000
  const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length
  const head: string[] = []
  head.push(`【荔枝 · 执行结果回传 · 第 ${opts.round}/${opts.maxRounds} 轮】`)
  head.push(
    `你上一条回复派发的 ${tasks.length} 个任务已结束（完成 ${count('done')}，失败 ${count('failed')}，跳过 ${count('skipped')}，取消 ${count('cancelled')}）。请对照目标审阅下面的结果：`
  )
  if (opts.round >= opts.maxRounds) {
    head.push('- 已到达协作轮次上限：请不要再输出任务单，直接向用户总结结果、遗留问题与建议。')
  } else {
    head.push('- 若未达到目标：分析原因，输出新的 ```lizhi-task 任务单继续（可指定 agent、depends_on）；')
    head.push('- 若已全部完成：直接向用户做简洁总结（关键结果、改动文件、如何使用），不要再输出任务单。')
  }
  head.push('- 回复里只写你的分析与结论，不要复述或照抄下面的执行过程。')
  const per = Math.max(1200, Math.floor((max - 800) / Math.max(1, tasks.length)))
  const sections = tasks.map((t, i) => taskSection(t, i + 1, per, opts))
  let text = head.join('\n') + '\n\n' + sections.join('\n\n')
  if (text.length > max) text = text.slice(0, max - 20) + '\n…（已截断）'
  return text
}

function taskSection(t: LzTask, idx: number, budget: number, opts: FeedbackOptions): string {
  const out: string[] = []
  out.push(`### ${idx}. ${t.title}${t.code ? `（${t.code}）` : ''} — ${STATUS_LABEL[t.status]}`)
  const meta = [`执行 Agent：${opts.agentName(t.agentId) || '（无）'}`]
  const dur = fmtDuration(t)
  if (dur) meta.push(`耗时 ${dur}`)
  if (t.cwd) meta.push(`工作目录 ${t.cwd}`)
  out.push(`- ${meta.join(' · ')}`)
  out.push(`- 目标：${t.goal}`)
  if (t.acceptance) out.push(`- 验收标准：${t.acceptance}`)

  // 改动文件
  const diffs = t.log.filter((s) => s.kind === 'diff' && s.title)
  const files = new Map<string, string>()
  for (const d of diffs) files.set(d.title!, parseDiffStepText(d.text).stat)
  const failedTools = t.log.filter((s) => s.kind === 'tool' && s.status === 'error').map((s) => s.title || '工具')
  const denied = t.log.filter((s) => s.kind === 'permission' && s.status === 'error').map((s) => s.title || '')

  const fileLines = [...files.entries()].slice(0, 30).map(([p, st]) => `  - ${p}（${st}）`)
  const extraFiles = files.size > 30 ? `  - … 另有 ${files.size - 30} 个文件` : ''

  let used = out.join('\n').length + fileLines.join('\n').length + 200
  const summaryBudget = Math.max(400, Math.floor((budget - used) * 0.7))
  const summary = (t.summary || '').trim() || (t.status === 'skipped' ? '前置任务未成功，已跳过。' : '（无输出）')
  out.push('- 结果：')
  out.push(indentBlock(truncateMiddle(summary, summaryBudget)))
  if (fileLines.length) {
    out.push(`- 改动文件（${files.size}）：`)
    out.push(...fileLines)
    if (extraFiles) out.push(extraFiles)
  }
  if (failedTools.length) out.push(`- 失败的工具调用：${[...new Set(failedTools)].slice(0, 8).join('；')}`)
  if (denied.length) out.push(`- 被拒绝的操作：${denied.slice(0, 5).join('；')}`)

  // diff 摘要：预算内放几段
  used = out.join('\n').length
  const remain = budget - used
  if (remain > 300 && diffs.length) {
    const parts: string[] = []
    let left = remain - 40
    for (const d of diffs.slice(-3)) {
      const body = parseDiffStepText(d.text).body
      if (!body) continue
      const piece = `# ${d.title}\n${body}`
      if (piece.length > left) {
        if (left > 200) parts.push(piece.slice(0, left) + '\n…')
        break
      }
      parts.push(piece)
      left -= piece.length
    }
    if (parts.length) out.push('- diff 摘要：\n```diff\n' + parts.join('\n') + '\n```')
  }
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
