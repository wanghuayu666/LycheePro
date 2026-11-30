/**
 * 账号状态计算与持久化记录规范化（纯逻辑，可单测）。
 *
 * 状态机：
 *  enabled=false → disabled
 *  冷（没有网页）→ sleeping（灰色静态「休眠」；排队唤醒时文案「唤醒中…」）；
 *    冷账号仍沿用最后已知的额度冷却（未到期 → cooldown）与登录结论（已确认未登录 → needs_login），免得轮询选中注定失败的账号
 *  唤醒中（冷账号首次加载）→ loading，文案「唤醒中…」
 *  页面崩溃 → error
 *  capture 报 busy → busy（正在生成时页面导航也保持 busy）
 *  页面加载中 / 尚未检测登录 → loading
 *  未登录 / 无法确认登录 / capture 报 needs_login → needs_login
 *  capture 报 error → error；cooldown 未到期 → cooldown，到期 → ready
 *  其余 → ready
 */
import type { AccountInfo, AccountStatus, Platform } from '@shared/types'
import type { LoginState } from './loginDetect'

/** 持久化到 accounts.json 的字段（运行时字段 status/visible 不落盘） */
export type StoredAccount = Pick<AccountInfo, 'id' | 'platform' | 'label' | 'identity' | 'enabled' | 'proxy' | 'createdAt'>

export interface AccountsFile {
  version: 1
  accounts: StoredAccount[]
}

/** capture/chat 经 setStatus 设置的运行状态 */
export type RunStatus = 'ready' | 'busy' | 'cooldown' | 'error' | 'needs_login'

export interface StatusInput {
  enabled: boolean
  resident: boolean
  crashed: boolean
  loading: boolean
  login: LoginState | null
  run?: { status: RunStatus; text?: string; cooldownUntil?: number }
  /** 同平台已有相同账号标识的账号名 */
  duplicateOf?: string
  now: number
  /** 正在唤醒（冷 → 暖 / 热：排队等预热或首次加载中） */
  waking?: boolean
  /** 最后一次登录检测的结论（视图销毁后保留，供冷账号使用） */
  lastLogin?: LoginState | null
}

export interface StatusResult {
  status: AccountStatus
  statusText?: string
  cooldownUntil?: number
}

const PLATFORMS: readonly Platform[] = ['chatgpt', 'claude', 'gemini', 'grok', 'deepseek']

export function isPlatform(v: unknown): v is Platform {
  return typeof v === 'string' && (PLATFORMS as readonly string[]).includes(v)
}

export function computeStatus(i: StatusInput): StatusResult {
  if (!i.enabled) return { status: 'disabled', statusText: '已停用' }
  if (!i.resident) {
    if (i.waking) return { status: 'sleeping', statusText: '唤醒中…（排队打开网页）' }
    const run = i.run
    if (run?.status === 'cooldown' && run.cooldownUntil && run.cooldownUntil > i.now) {
      return { status: 'cooldown', statusText: run.text || '额度冷却中', cooldownUntil: run.cooldownUntil }
    }
    if (i.lastLogin === 'logged_out' || run?.status === 'needs_login') return { status: 'needs_login', statusText: '需要登录（休眠中，点开原网页登录）' }
    return { status: 'sleeping', statusText: '休眠（没有网页，只留登录数据；使用时自动唤醒，约 3–8 秒）' }
  }
  if (i.crashed) return { status: 'error', statusText: '页面崩溃，正在恢复…' }
  const run = i.run
  if (run?.status === 'busy') return { status: 'busy', statusText: run.text || '生成中…' }
  if (i.loading) return { status: 'loading', statusText: i.waking ? '唤醒中…' : '加载中…' }
  if (i.waking && i.login === null) return { status: 'loading', statusText: '唤醒中…' }
  if (i.login === null) return { status: 'loading', statusText: '正在检测登录状态…' }
  if (i.login === 'logged_out') return { status: 'needs_login', statusText: '需要登录' }
  if (i.login === 'unknown') return { status: 'needs_login', statusText: '未能确认登录状态，请打开原网页检查' }
  if (run?.status === 'needs_login') return { status: 'needs_login', statusText: run.text || '需要登录' }
  if (run?.status === 'error') return { status: 'error', statusText: run.text || '出错了' }
  if (run?.status === 'cooldown' && run.cooldownUntil && run.cooldownUntil > i.now) {
    return { status: 'cooldown', statusText: run.text || '额度冷却中', cooldownUntil: run.cooldownUntil }
  }
  if (i.duplicateOf) return { status: 'ready', statusText: `与「${i.duplicateOf}」是同一个账号` }
  return { status: 'ready', statusText: run?.status === 'ready' && run.text ? run.text : '就绪' }
}

function cleanStr(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim().slice(0, max)
  return s || undefined
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export function isValidAccountId(id: unknown): id is string {
  return typeof id === 'string' && ID_RE.test(id)
}

export function partitionFor(id: string): string {
  if (!isValidAccountId(id)) throw new Error(`非法账号 id: ${String(id)}`)
  return `persist:lz-${id}`
}

export function normalizeAccount(raw: unknown, defaultLabel: (p: Platform) => string): StoredAccount | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Partial<StoredAccount>
  if (!isPlatform(r.platform) || !isValidAccountId(r.id)) return null
  const out: StoredAccount = {
    id: r.id,
    platform: r.platform,
    label: cleanStr(r.label, 80) ?? defaultLabel(r.platform),
    enabled: r.enabled !== false,
    createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now()
  }
  const identity = cleanStr(r.identity, 120)
  if (identity) out.identity = identity
  const proxy = cleanStr(r.proxy, 500)
  if (proxy) out.proxy = proxy
  return out
}

export function normalizeAccountsFile(raw: unknown, defaultLabel: (p: Platform) => string): AccountsFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<AccountsFile>
  const seen = new Set<string>()
  const accounts: StoredAccount[] = []
  for (const item of Array.isArray(r.accounts) ? r.accounts : []) {
    const a = normalizeAccount(item, defaultLabel)
    if (!a || seen.has(a.id)) continue
    seen.add(a.id)
    accounts.push(a)
  }
  return { version: 1, accounts }
}

/** 新账号默认名：同平台已有 n 个时叫「ChatGPT n+1」 */
export function nextDefaultLabel(base: string, existingLabels: string[]): string {
  if (!existingLabels.includes(base)) return base
  for (let n = 2; ; n++) {
    const cand = `${base} ${n}`
    if (!existingLabels.includes(cand)) return cand
  }
}
