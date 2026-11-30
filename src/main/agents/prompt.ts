/**
 * 执行端提示词与汇报提取（ACP / Hermes 共用）。
 */
import type { LzTask } from '@shared/types'

export const REPORT_BEGIN = '<<<LIZHI_REPORT>>>'
export const REPORT_END = '<<<END_LIZHI_REPORT>>>'

export interface ExecReport {
  status: 'success' | 'partial' | 'failed'
  summary: string
  files?: string[]
  issues?: string[]
  next?: string[]
  [k: string]: unknown
}

/** 把任务翻译成给执行 Agent 的指令，并约定末尾汇报格式 */
export function buildExecutorPrompt(task: Pick<LzTask, 'id' | 'title' | 'goal' | 'steps' | 'acceptance' | 'cwd'> & { readOnly?: boolean; targets?: string[] }, opts: { cwd?: string; agentRole?: string } = {}): string {
  const lines: string[] = []
  lines.push('你是荔枝派发任务的本地执行 Agent。请在当前机器上真实地完成下面的任务，按步骤执行；遇到失败如实记录，不要编造结果。')
  if (opts.agentRole) lines.push(`你的定位：${opts.agentRole}`)
  lines.push('')
  lines.push(`【任务】${task.title}`)
  lines.push(`【目标】${task.goal}`)
  if (task.steps?.length) {
    lines.push('【步骤】')
    task.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
  }
  if (task.acceptance) lines.push(`【验收标准】${task.acceptance}`)
  const cwd = task.cwd || opts.cwd
  if (cwd) lines.push(`【工作目录】${cwd}`)
  if (task.readOnly) lines.push('【只读】这是只读任务（出方案 / 想创意 / 找根因 / 审查）：只能查看、搜索、运行不改动任何东西的命令，禁止创建、修改、删除、移动文件，禁止安装依赖、提交代码、重启服务。写文件的请求会被荔枝拒绝。结论写进汇报里。')
  else if (task.targets?.length) lines.push(`【改动范围】只改动这些目标：${task.targets.join('、')}。其他文件只读，别的 Agent 可能正在改它们。`)
  lines.push('')
  lines.push('【完成后必须输出汇报】全部做完后，在回复最末尾原样输出以下起止标记包裹的一段 JSON（纯文本，不要放进代码块）：')
  lines.push(REPORT_BEGIN)
  lines.push('{"status":"success|partial|failed","summary":"一句话结论 + 关键结果","files":["改动或生成的关键文件绝对路径"],"issues":["遇到的问题"],"next":["建议的下一步"]}')
  lines.push(REPORT_END)
  lines.push('汇报中不要出现明文密码、Token 或私钥。')
  return lines.join('\n')
}

function repairJson(s: string): string {
  let t = s.trim()
  t = t.replace(/^```[\w-]*\s*/, '').replace(/\s*```$/, '')
  const lb = t.indexOf('{')
  const rb = t.lastIndexOf('}')
  if (lb !== -1 && rb > lb) t = t.slice(lb, rb + 1)
  return t.replace(/,\s*([}\]])/g, '$1')
}

/** 从执行端输出中提取最后一段汇报 JSON；没有则返回 null */
export function extractReport(text: string | undefined): ExecReport | null {
  if (!text) return null
  const idx = text.lastIndexOf(REPORT_BEGIN)
  if (idx === -1) return null
  const end = text.indexOf(REPORT_END, idx)
  const body = text.slice(idx + REPORT_BEGIN.length, end === -1 ? undefined : end)
  try {
    const obj = JSON.parse(repairJson(body))
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
    const st = String(obj.status ?? '').toLowerCase()
    const status: ExecReport['status'] = st === 'failed' || st === 'error' ? 'failed' : st === 'partial' ? 'partial' : 'success'
    const arr = (v: unknown) => (Array.isArray(v) ? v.map(String) : undefined)
    return {
      ...obj,
      status,
      summary: String(obj.summary ?? ''),
      ...(arr(obj.files) ? { files: arr(obj.files) } : {}),
      ...(arr(obj.issues) ? { issues: arr(obj.issues) } : {}),
      ...(arr(obj.next ?? obj.next_suggestions) ? { next: arr(obj.next ?? obj.next_suggestions) } : {})
    }
  } catch {
    return null
  }
}

/** 去掉汇报标记段，留下正文 */
export function stripReport(text: string): string {
  const idx = text.lastIndexOf(REPORT_BEGIN)
  if (idx === -1) return text
  const end = text.indexOf(REPORT_END, idx)
  return (text.slice(0, idx) + (end === -1 ? '' : text.slice(end + REPORT_END.length))).trim()
}

/**
 * 整理执行结果：done.summary 用这里的结果。
 * 有汇报 JSON → 结论 + 文件 + 问题；没有 → 输出尾部。
 */
export function composeSummary(fullText: string, stopNote?: string): { ok: boolean | null; summary: string } {
  const rep = extractReport(fullText)
  const body = stripReport(fullText).trim()
  if (rep) {
    const parts: string[] = []
    parts.push(rep.summary || '（无结论）')
    if (rep.files?.length) parts.push('关键文件：\n' + rep.files.map((f) => `- ${f}`).join('\n'))
    if (rep.issues?.length) parts.push('问题：\n' + rep.issues.map((f) => `- ${f}`).join('\n'))
    if (rep.next?.length) parts.push('建议：\n' + rep.next.map((f) => `- ${f}`).join('\n'))
    if (body) parts.push('执行输出（尾部）：\n' + tail(body, 4000))
    if (stopNote) parts.push(stopNote)
    return { ok: rep.status !== 'failed', summary: parts.join('\n\n') }
  }
  const s = [body ? tail(body, 8000) : '（执行端没有输出文字）', stopNote].filter(Boolean).join('\n\n')
  return { ok: null, summary: s }
}

export function tail(s: string, n: number): string {
  return s.length <= n ? s : '…' + s.slice(s.length - n)
}
