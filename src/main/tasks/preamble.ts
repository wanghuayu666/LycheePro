/**
 * 协作前言：只在确需派单的那一轮附在消息前，告诉网页 AI 可用的执行助手与任务单格式（FIXPLAN #37 P0-2：≤400 字、中性措辞、轻微变体）。
 */
import type { AgentConfig, AgentStatus, AgentTarget } from '@shared/types'
import { multiAgents } from '../../shared/multi'

type AgentSource = AgentConfig[] | { list(): AgentConfig[]; status?(): AgentStatus[]; defaultAgent?(): AgentConfig | undefined }

/** 自动派单时实际会用的默认 Agent（AgentManager 会优先模型已验证正常的），不在列表里时退回配置里的默认 */
function autoDefault(agents: AgentSource, list: AgentConfig[]): AgentConfig | undefined {
  const picked = !Array.isArray(agents) ? agents.defaultAgent?.() : undefined
  return (picked && list.find((a) => a.id === picked.id)) ?? list.find((a) => a.isDefault) ?? list[0]
}

/** 用户在输入框指定的 Agent（已启用才算）；自动 / 停止派单返回 undefined */
function pinnedAgent(all: AgentConfig[], target?: AgentTarget): AgentConfig | undefined {
  return target?.kind === 'agent' ? all.find((a) => a.id === target.agentId && a.enabled) : undefined
}

/** 前言长度上限（FIXPLAN #37 P0-2） */
export const PREAMBLE_MAX_CHARS = 400

/** 措辞变体（每次随机取一种，避免每次一字不差的长模板） */
const INTRO = [
  '补充说明：用户电脑上有可以代为操作的执行助手',
  '说明一下：用户这边接了能在电脑上执行操作的助手',
  '附注：用户的电脑上有执行助手可以帮忙操作'
]
const HOWTO = [
  '如果需要在用户电脑上操作，先用一两句话说明思路，再给一个 lizhi-task 代码块：第一行写 # 加本条消息开头的 6 位码，之后是 JSON（对象或数组），必填 title、goal，可选 steps、agent、cwd、acceptance、depends_on、targets、readonly。',
  '需要在用户电脑上做的事，请简述思路后给出 lizhi-task 代码块：首行 # 加本条消息开头的 6 位码，下面写 JSON（对象或数组），title、goal 必填，steps、agent、cwd、acceptance、depends_on、targets、readonly 可选。',
  '要在用户电脑上执行时，先说明思路，再输出 lizhi-task 代码块：第一行是 # 和本条消息开头给的 6 位码，后面是 JSON（对象或数组），含 title、goal，可加 steps、agent、cwd、acceptance、depends_on、targets、readonly。'
]
const OUTRO = [
  '不涉及用户电脑的问题直接回答。执行结果会以摘要发回，完成后直接总结即可。',
  '其他问题照常直接回答。执行完会把摘要发给你，做完就向用户总结。',
  '普通问题直接回答就好。结果摘要会发回给你，完成后简要总结。'
]

function pick<T>(arr: readonly T[], rnd: () => number): T {
  return arr[Math.min(arr.length - 1, Math.max(0, Math.floor(rnd() * arr.length)))]!
}

function shortRole(a: AgentConfig): string {
  const r = (a.role || '').replace(/\s+/g, ' ').trim()
  return r ? `：${r.slice(0, 16)}` : ''
}

/**
 * 生成协作前言（≤400 字、中性措辞）。agents 可传配置数组或 AgentManager；statuses 可选（标注离线）。
 * target 为用户在输入框选定的执行端：选了具体 Agent 时只列出它；多 Agent 并行时说明 agent 必填、改同一文件的任务不并行。
 * 不含「请严格遵守 / 协议结束」等覆盖式措辞，不列危险命令与凭据类词语。
 */
export function buildCollabPreamble(agents: AgentSource, statuses?: AgentStatus[], target?: AgentTarget, rnd: () => number = Math.random): string {
  const all = Array.isArray(agents) ? agents : agents.list()
  const pinned = pinnedAgent(all, target)
  const multi = multiAgents(all, target)
  const list = pinned ? [pinned] : multi.length ? multi : all.filter((a) => a.enabled)
  const sts = statuses ?? (!Array.isArray(agents) && agents.status ? agents.status() : [])
  const online = new Map(sts.map((s) => [s.id, s.online]))
  const def = pinned ?? autoDefault(agents, list)
  const names = list.slice(0, 4).map((a) => {
    const tags: string[] = []
    if (!pinned && !multi.length && a.id === def?.id && list.length > 1) tags.push('默认')
    if (online.get(a.id) === false) tags.push('当前离线')
    return `「${a.name}」${tags.length ? `（${tags.join('，')}）` : ''}${shortRole(a)}`
  })
  const roster = names.length ? `${names.join('、')}${list.length > 4 ? ` 等 ${list.length} 个` : ''}` : '（暂无可用执行助手，请只给文字方案）'
  const route = pinned
    ? `任务都交给「${pinned.name}」。`
    : multi.length
      ? '它们可以并行，agent 必填；改同一个文件的任务请放在一起或用 depends_on 串行。'
      : ''
  const intro = pick(INTRO, rnd)
  const howto = pick(HOWTO, rnd)
  const outro = pick(OUTRO, rnd)
  const text = ['【荔枝 · 协作说明】', `${intro}：${roster}。${route}`, howto, outro].join('\n')
  if (text.length <= PREAMBLE_MAX_CHARS) return text
  // 名单过长：只保留名字
  const brief = list.slice(0, 3).map((a) => `「${a.name}」`).join('、')
  return ['【荔枝 · 协作说明】', `${intro}：${brief}${list.length > 3 ? ' 等' : ''}。${route}`, howto, outro].join('\n').slice(0, PREAMBLE_MAX_CHARS)
}

/** 续聊中用户切换了执行端时，附在下一条消息前的说明（简短中性） */
export function buildAgentNotice(agents: AgentSource, target: AgentTarget): string {
  const all = Array.isArray(agents) ? agents : agents.list()
  if (target.kind === 'none') return '【荔枝 · 说明】用户暂时不需要执行助手：请只给文字方案，不要输出 lizhi-task 代码块。'
  const multi = multiAgents(all, target)
  if (multi.length) return `【荔枝 · 说明】执行助手改为并行：${multi.map((a) => `「${a.name}」`).join('、')}，agent 必填，改同一个文件的任务不要并行。格式不变。`
  const pinned = pinnedAgent(all, target)
  if (pinned) return `【荔枝 · 说明】执行助手改为「${pinned.name}」，之后的任务都交给它，格式不变。`
  const list = all.filter((a) => a.enabled)
  const names = list.map((a) => `「${a.name}」`).join('、') || '（暂无）'
  return `【荔枝 · 说明】执行助手改为自动选择：${names}，可在 agent 字段里指定，格式不变。`
}
