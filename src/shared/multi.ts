/**
 * 多 Agent 并行：参与者解析、目标锁判定、直接派单时的 @分段解析、只读命令识别。
 * 纯函数，主进程与渲染层共用。
 */
import type { AgentConfig, AgentTarget } from './types'

/** 参与多 Agent 并行的 Agent（只算已启用的；agentIds 为空 = 全部已启用） */
export function multiAgents(all: AgentConfig[], target: AgentTarget | undefined): AgentConfig[] {
  if (target?.kind !== 'multi') return []
  const on = all.filter((a) => a.enabled)
  if (!target.agentIds.length) return on
  const picked = on.filter((a) => target.agentIds.includes(a.id))
  return picked.length ? picked : on
}

/* ------------------------------------------------------------ 目标锁 */

/** 规范化目标：去空白、去结尾斜杠、~ 保留原样；空 = 整个工作目录（'*'） */
export function normTarget(t: string): string {
  const s = t.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return s || '*'
}

/** 两个目标是否重叠：相同、一方是另一方的上级目录，或任一方是 '*' */
export function targetsOverlap(a: string, b: string): boolean {
  const x = normTarget(a)
  const y = normTarget(b)
  if (x === '*' || y === '*') return true
  if (x === y) return true
  return x.startsWith(`${y}/`) || y.startsWith(`${x}/`)
}

/** 任务的锁键：声明的 targets；没有就用工作目录；都没有 = '*'（整个工作目录，宁可慢也不撞） */
export function lockKeys(task: { targets?: string[]; cwd?: string }, agentCwd?: string): string[] {
  const t = (task.targets ?? []).map(normTarget).filter((x) => x !== '*')
  if (t.length) return t
  const c = (task.cwd || agentCwd || '').trim()
  return [c ? normTarget(c) : '*']
}

export function locksConflict(a: string[], b: string[]): boolean {
  return a.some((x) => b.some((y) => targetsOverlap(x, y)))
}

/* ------------------------------------------------- 直接派单：@分段 */

export interface DirectSection {
  agentId: string
  text: string
}

/**
 * 解析「@Agent名 任务」分段：一行以 @名字 开头即开始一段，直到下一个 @名字。
 * 第一个 @ 之前的文字是公共说明，拼到每一段前面。名字按最长匹配，忽略大小写。
 */
export function parseAgentSections(text: string, agents: AgentConfig[]): { common: string; sections: DirectSection[] } {
  const names = [...agents].sort((a, b) => b.name.length - a.name.length)
  const lines = text.split('\n')
  const common: string[] = []
  const sections: DirectSection[] = []
  let cur: DirectSection | null = null
  for (const line of lines) {
    const m = /^\s*[@＠](.+)$/.exec(line)
    const hit = m ? names.find((a) => m[1]!.toLowerCase().startsWith(a.name.toLowerCase())) : undefined
    if (m && hit) {
      if (cur) sections.push(cur)
      const rest = m[1]!.slice(hit.name.length).replace(/^[\s:：，,]+/, '')
      cur = { agentId: hit.id, text: rest }
      continue
    }
    if (cur) cur.text += `${cur.text ? '\n' : ''}${line}`
    else common.push(line)
  }
  if (cur) sections.push(cur)
  return { common: common.join('\n').trim(), sections: sections.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text) }
}

/** 从任务文字取标题：第一行，最多 30 字 */
export function titleOf(text: string, fallback = '直接派单'): string {
  const first = text.trim().split('\n')[0]?.trim().replace(/\s+/g, ' ') ?? ''
  return first ? (first.length > 30 ? `${first.slice(0, 30)}…` : first) : fallback
}

/* ------------------------------------------------------ 只读命令识别 */

const WRITE_CMD = [
  /(^|[;&|]\s*)(rm|rmdir|mv|cp|mkdir|touch|chmod|chown|ln|truncate|dd|tee|install|unzip|tar\s+-?x)\b/,
  /\bsed\s+-i\b/,
  /\bperl\s+-p?i\b/,
  /[^<>&0-9]>{1,2}\s*[^&\s]/,
  /\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout|switch|restore|stash|clean|apply|am|cherry-pick|tag|branch\s+-[dDmM])\b/,
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|uninstall|update|upgrade|publish|run\s+(build|deploy|release))\b/,
  /\b(pip|pip3|uv|brew|apt|apt-get|yum|dnf)\s+(install|uninstall|remove|upgrade)\b/,
  /\b(kill|killall|pkill|shutdown|reboot|launchctl|systemctl)\b/,
  /\bsudo\b/
]

/** 命令是否会改动文件或系统（只读任务里一律拒绝） */
export function isWriteCommand(cmd: string): boolean {
  const c = cmd.trim()
  if (!c) return false
  return WRITE_CMD.some((re) => re.test(c))
}

/** ACP 工具类型是否属于改动（只读任务里拒绝） */
export function isWriteToolKind(kind: string | undefined): boolean {
  return kind === 'edit' || kind === 'delete' || kind === 'move'
}
