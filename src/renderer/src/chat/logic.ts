/**
 * 对话视图的纯逻辑：账号状态文案、发送说明、@点名 与 /命令 解析。
 */
// 值导入用相对路径，便于 vitest（无别名配置）直接运行
import { displayLabel } from '../../../shared/labels'
import { multiAgents } from '../../../shared/multi'
import { PLATFORM_LABEL, type AccountGroup, type AccountInfo, type AccountStatus, type AgentConfig, type AgentStatus, type AgentTarget, type LzTask, type RouteTarget } from '../../../shared/types'
import { formatDuration, formatRelative } from '../lib/format'
import type { ConnectionStatus } from '@/ui/Status'

export const ACCOUNT_STATUS_TEXT: Record<AccountStatus, string> = {
  ready: '就绪',
  busy: '生成中',
  cooldown: '冷却中',
  needs_login: '需要登录',
  loading: '加载中',
  sleeping: '休眠',
  error: '异常',
  disabled: '已停用'
}

/** 下拉里的简短状态 */
export const ACCOUNT_IDLE_TEXT: Record<AccountStatus, string> = {
  ready: '空闲',
  busy: '忙碌',
  cooldown: '冷却中',
  needs_login: '需要登录',
  loading: '加载中',
  sleeping: '休眠',
  error: '异常',
  disabled: '已停用'
}

export type ChipTone = 'online' | 'busy' | 'attention' | 'error' | 'muted' | 'neutral'
export interface Chip {
  text: string
  tone: ChipTone
  /** 悬停说明 */
  title?: string
}

function hhmm(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * 侧栏节点第一行的两个实时状态标签：
 *  - 运行方式：显示中（原网页打开）/ 内嵌（网页常驻后台）/ 休眠（为省内存卸载，用时自动载入）；停用时不显示
 *  - 状态：就绪 / 生成中 / 冷却中 · HH:MM 恢复 / 未登录 / 加载中 / 异常 / 已停用
 */
export function accountChips(
  a: Pick<AccountInfo, 'status' | 'enabled' | 'cooldownUntil' | 'statusText' | 'visible' | 'resident'> & Partial<Pick<AccountInfo, 'tier' | 'waking' | 'risk' | 'autoOff'>>,
  opts: { nativeOpen?: boolean; now?: number } = {}
): { mode?: Chip; status: Chip } {
  const now = opts.now ?? Date.now()
  if (!a.enabled || a.status === 'disabled') {
    // 风控停用（封号 / 禁言）：红字说明原因与到期，需用户手动启用
    if (a.risk?.level === 'ban') return { status: { text: '风控停用', tone: 'error', title: a.statusText || a.risk.reason } }
    return { status: { text: '已停用', tone: 'muted' } }
  }
  if (a.risk?.level === 'hold' && a.risk.holdUntil && a.risk.holdUntil > now) {
    return { status: { text: `风控暂停 · ${hhmm(a.risk.holdUntil)}`, tone: 'error', title: a.statusText || a.risk.reason } }
  }
  const sleeping = a.status === 'sleeping' || a.resident === false
  const mode: Chip | undefined = opts.nativeOpen || a.visible
    ? { text: '显示中', tone: 'neutral', title: '原网页正在对话区显示' }
    : sleeping
      ? undefined
      : a.tier === 'warm'
        ? { text: '内嵌', tone: 'neutral', title: '暖：网页在荔枝Pro后台活着（已节流），可立即回复；闲置 10 分钟转为休眠' }
        : { text: '内嵌', tone: 'neutral', title: '网页常驻在荔枝Pro后台' }
  const detail = a.statusText && a.statusText !== ACCOUNT_STATUS_TEXT[a.status] ? a.statusText : undefined
  let status: Chip
  if (a.waking && a.status !== 'busy') {
    status = { text: '唤醒中…', tone: 'muted', title: '正在打开网页（冷启动约 3–8 秒）' }
    return mode ? { mode, status } : { status }
  }
  switch (a.status) {
    case 'ready':
      status = { text: '就绪', tone: 'online' }
      break
    case 'busy':
      status = { text: '生成中', tone: 'busy' }
      break
    case 'loading':
      status = { text: '加载中', tone: 'muted' }
      break
    case 'sleeping':
      status = { text: '休眠', tone: 'muted', title: '冷：没有网页，只留登录数据；闲置 10 分钟的账号会休眠，选中或使用时自动唤醒（约 3–8 秒）' }
      break
    case 'needs_login':
      status = { text: '未登录', tone: 'attention' }
      break
    case 'cooldown':
      status = a.cooldownUntil && a.cooldownUntil > now ? { text: `冷却中 · ${hhmm(a.cooldownUntil)} 恢复`, tone: 'attention' } : { text: '冷却中', tone: 'attention' }
      break
    case 'error':
      status = { text: '异常', tone: 'error' }
      break
    default:
      status = { text: ACCOUNT_STATUS_TEXT[a.status] ?? a.status, tone: 'muted' }
  }
  if (detail && a.status !== 'sleeping') status.title = detail
  return mode ? { mode, status } : { status }
}

export function accountConn(a: Pick<AccountInfo, 'status' | 'enabled'> & Partial<Pick<AccountInfo, 'waking'>>): ConnectionStatus {
  if (!a.enabled || a.status === 'disabled') return 'offline'
  if (a.waking && a.status !== 'busy') return 'busy'
  switch (a.status) {
    case 'ready':
      return 'online'
    case 'busy':
    case 'loading':
      return 'busy'
    case 'cooldown':
    case 'needs_login':
      return 'attention'
    case 'error':
      return 'error'
    default:
      return 'offline'
  }
}

export function accountStatusText(a: AccountInfo): string {
  if (!a.enabled) return '已停用'
  if (a.status === 'cooldown' && a.cooldownUntil) {
    const left = Math.max(0, Math.ceil((a.cooldownUntil - Date.now()) / 60_000))
    return left > 0 ? `冷却中 · ${left} 分钟` : '冷却中'
  }
  return a.statusText || ACCOUNT_STATUS_TEXT[a.status]
}

/**
 * 账号此刻不能接新消息的原因（冷却中 / 需要登录 / 已停用）；可用时返回 null。
 * 「忙碌」「加载中」不算：它们一会儿就空出来。
 */
export function accountBlockedReason(a: Pick<AccountInfo, 'status' | 'enabled' | 'cooldownUntil'>, now = Date.now()): string | null {
  if (!a.enabled || a.status === 'disabled') return '已停用'
  if (a.status === 'needs_login') return '需要登录'
  if (a.status === 'cooldown') {
    if (a.cooldownUntil && a.cooldownUntil > now) {
      const d = new Date(a.cooldownUntil)
      const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      const sameDay = new Date(now).toDateString() === d.toDateString()
      return `冷却中 · ${sameDay ? '' : `${d.getMonth() + 1}月${d.getDate()}日 `}${hm} 恢复`
    }
    return '冷却中'
  }
  return null
}

/** 账号身份（邮箱 / 标签） */
export function accountWho(a: AccountInfo): string {
  return a.identity || a.label || a.id.slice(0, 8)
}

/** 标签名（自定义 / 邮箱前缀 / 未登录）；传入全部账号时做同平台重名区分 */
export function accountName(a: AccountInfo, all?: AccountInfo[]): string {
  return displayLabel(a, all)
}

/** 「ChatGPT · 标签名」 */
export function accountTitle(a: AccountInfo, all?: AccountInfo[]): string {
  return `${PLATFORM_LABEL[a.platform]} · ${accountName(a, all)}`
}

export function agentConn(a: AgentConfig, st: AgentStatus | undefined): ConnectionStatus {
  if (!a.enabled) return 'offline'
  if (!st) return 'offline'
  return st.online ? 'online' : 'error'
}

export const DRIVER_LABEL: Record<AgentConfig['driver'], string> = {
  'hermes-api': 'Hermes API Server（远程/本机）',
  acp: 'DeepSeek Harness 本地 Agent（ACP）'
}

/** 侧栏执行 Agent 行的状态（由任务 + 真连通探测派生） */
export interface AgentRowState {
  conn: ConnectionStatus
  /** 行尾文字：执行中 · 2 / 待审批 / 在线 / 检测中 / 未验证 / 失败 / 已停用 / 未配置（可带「· 排队 N」） */
  text: string
  /** 悬停说明（多行） */
  title: string
  running: number
  waiting: number
  queued: number
  /** 是否算「在线」：模型验证通过；旧版本没有 health 时按线路 online 算 */
  online: boolean
}

/**
 * 侧栏执行 Agent 行状态。优先级：执行中 > 待审批 > 连通状态（在线 / 检测中 / 未验证 / 失败 / 已停用 / 未配置）；
 * 有排队任务时文字后追加「· 排队 N」。
 */
export function agentRowState(
  a: AgentConfig,
  st: AgentStatus | undefined,
  tasks: Pick<LzTask, 'agentId' | 'status' | 'title'>[],
  now = Date.now()
): AgentRowState {
  const mine = tasks.filter((t) => t.agentId === a.id)
  const runningList = mine.filter((t) => t.status === 'running')
  const waitingList = mine.filter((t) => t.status === 'waiting_approval')
  const queued = mine.filter((t) => t.status === 'queued').length
  const online = a.enabled && (st?.health ? st.health === 'model_ok' : Boolean(st?.online))

  // 连通状态（没有任务时显示；有任务时写进 title）
  let conn: ConnectionStatus
  let text: string
  let note: string | undefined
  if (!a.enabled) {
    conn = 'offline'
    text = '已停用'
  } else if (st?.health) {
    switch (st.health) {
      case 'model_ok':
        conn = 'online'
        text = '在线'
        note = '模型返回正常'
        break
      case 'checking':
        conn = 'offline'
        text = '检测中'
        note = '正在检测连通性'
        break
      case 'line':
        conn = 'attention'
        text = '未验证'
        note = '线路通，模型未验证'
        break
      case 'error':
        conn = 'error'
        text = '失败'
        note = st.healthError ? `失败：${st.healthError}` : '连通检测失败'
        break
      default:
        conn = 'offline'
        text = '未配置'
        note = '未配置'
    }
  } else {
    conn = agentConn(a, st)
    text = conn === 'online' ? '在线' : conn === 'offline' ? '未连接' : '离线'
    if (st?.healthError) note = st.healthError
  }
  const healthText = text

  if (runningList.length > 0) {
    conn = 'busy'
    text = runningList.length > 1 ? `执行中 · ${runningList.length}` : '执行中'
  } else if (waitingList.length > 0) {
    conn = 'attention'
    text = '待审批'
  }
  if (queued > 0) text = `${text} · 排队 ${queued}`

  const lines: string[] = [`${a.name} · ${DRIVER_LABEL[a.driver]}${a.driver === 'hermes-api' && a.baseUrl ? ` · ${a.baseUrl}` : ''}`]
  lines.push(`连通：${healthText}${note && note !== healthText ? `（${note}）` : ''}`)
  if (st?.text && st.text !== note) lines.push(st.text)
  const probe: string[] = []
  if (st?.model) probe.push(`模型：${st.model}`)
  if (st?.latencyMs != null && Number.isFinite(st.latencyMs)) probe.push(`耗时：${formatDuration(st.latencyMs)}`)
  if (st?.modelCheckedAt) probe.push(`验证于：${formatRelative(st.modelCheckedAt, now)}`)
  if (probe.length) lines.push(probe.join(' · '))
  if (runningList.length) lines.push(`执行中 ${runningList.length} 个：`, ...runningList.map((t) => `· ${t.title || '未命名任务'}`))
  if (waitingList.length) lines.push(`待审批 ${waitingList.length} 个：`, ...waitingList.map((t) => `· ${t.title || '未命名任务'}`))
  if (queued) lines.push(`排队 ${queued} 个`)

  return { conn, text, title: lines.join('\n'), running: runningList.length, waiting: waitingList.length, queued, online }
}

/** 「将发送给：…」说明 */
export function describePlan(opts: {
  route: RouteTarget
  agent: AgentTarget
  direct: boolean
  accounts: AccountInfo[]
  agents: AgentConfig[]
  groups?: AccountGroup[]
}): string {
  const { route, agent, direct, accounts, agents } = opts
  const named = agent.kind === 'agent' ? agents.find((a) => a.id === agent.agentId) : undefined
  const multi = multiAgents(agents, agent)
  const multiText = agent.kind === 'multi' ? `${multi.map((a) => a.name).join(' + ') || '（没有已启用的 Agent）'} 并行` : ''
  if (direct && named) return `跳过网页 AI → 直接派单给 ${named.name}`
  if (direct && agent.kind === 'multi') return `跳过网页 AI → ${multiText}`
  let web: string
  if (route.kind === 'account') {
    const acc = accounts.find((a) => a.id === route.accountId)
    web = acc ? `${accountTitle(acc, accounts)}（只和它对话，不可用时不切换）` : '指定账号（已不存在）'
  } else if (route.kind === 'group') {
    const g = opts.groups?.find((x) => x.id === route.groupId)
    web = g ? `${g.name} 组（${g.mode === 'all' ? '同时回答：组里每个可用账号各答一份' : '轮询回答：按会话轮流用组里的可用账号'}）` : '指定分组（已不存在）'
  } else if (route.kind === 'all') {
    web = '同时对话（全部可用账号各答一份）'
  } else {
    web = '自动轮询（按会话在全部账号里轮流）'
  }
  let tail: string
  if (agent.kind === 'none') tail = '停止派单（只对话）'
  else if (agent.kind === 'multi') tail = `需要执行时 ${multiText}`
  else if (agent.kind === 'auto') {
    const def = agents.find((a) => a.isDefault && a.enabled)
    tail = def ? `需要执行时派给默认 Agent：${def.name}` : '需要执行时派给默认 Agent'
  } else tail = named ? `需要执行时派给 ${named.name}` : '需要执行时派给指定 Agent（已不存在）'
  return `${web} → ${tail}`
}

/** 文本末尾的「@查询」；没有则 null */
export function trailingMention(text: string): { start: number; query: string } | null {
  const m = /(^|\s)@([^\s@]*)$/.exec(text)
  if (!m) return null
  return { start: m.index + m[1]!.length, query: m[2]!.toLowerCase() }
}

/** 匹配 @查询 的账号（平台名、标签、身份都可以） */
/** @ 候选（含不可用账号，界面上灰掉）；可选的排在前面 */
export function mentionCandidates(accounts: AccountInfo[], query: string): AccountInfo[] {
  const list = mentionMatches(accounts, query)
  return [...list.filter((a) => !accountBlockedReason(a)), ...list.filter((a) => accountBlockedReason(a))]
}

function mentionMatches(accounts: AccountInfo[], query: string): AccountInfo[] {
  const q = query.trim().toLowerCase()
  return accounts.filter((a) => {
    if (!a.enabled) return false
    if (!q) return true
    const hay = [PLATFORM_LABEL[a.platform], a.platform, displayLabel(a, accounts), a.identity ?? ''].join(' ').toLowerCase()
    return hay.includes(q)
  })
}

export interface SlashCommand {
  name: '/new' | '/stop'
  hint: string
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: '/new', hint: '新建会话' },
  { name: '/stop', hint: '停止当前回复' }
]

/** 输入以 / 开头且尚无空格时，返回匹配的命令 */
export function slashCandidates(text: string): SlashCommand[] {
  if (!text.startsWith('/') || /\s/.test(text)) return []
  const q = text.toLowerCase()
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(q))
}

/** 输入正好是一条命令时返回它 */
export function exactSlash(text: string): SlashCommand | null {
  const t = text.trim().toLowerCase()
  return SLASH_COMMANDS.find((c) => c.name === t) ?? null
}

/** 由文件名猜 MIME（拖入文件时用） */
export function guessMime(name: string, fallback = 'application/octet-stream'): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    pdf: 'application/pdf',
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    json: 'application/json',
    html: 'text/html',
    zip: 'application/zip',
    mp4: 'video/mp4',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  }
  return map[ext] ?? fallback
}
