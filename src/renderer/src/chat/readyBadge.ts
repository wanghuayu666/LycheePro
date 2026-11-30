/**
 * 顶栏就绪徽标的判定（纯函数，便于单测）。
 * 规则与 main/chat/route.ts 的 availability 一致：未停用、非需要登录、非异常、非冷却中（冷却已过算可用）即「可用」。
 * 热 / 暖 / 冷（休眠）/ 唤醒中都算可用；只要有一个启用账号可用就显示「荔枝已就绪」，不加后缀。
 * 只有全部启用账号都不可用时才显示「网页 AI 未就绪」；没有账号时显示「未添加网页 AI」。
 */
// 值导入用相对路径，便于 vitest（无别名配置）直接运行
import type { AccountInfo } from '../../../shared/types'

export type ReadyAccount = Pick<AccountInfo, 'id' | 'enabled' | 'status' | 'statusText' | 'cooldownUntil'>

/** 账号此刻不可用的原因；可用时返回 null（与 route.availability 同等规则） */
export function unavailableReason(a: ReadyAccount, now = Date.now()): string | null {
  if (!a.enabled || a.status === 'disabled') return '已停用'
  if (a.status === 'needs_login') return a.statusText || '需要登录'
  if (a.status === 'error') return a.statusText || '页面异常'
  if (a.status === 'cooldown' && (!a.cooldownUntil || a.cooldownUntil > now)) return a.statusText || '额度冷却中'
  return null
}

export interface ReadyBadge {
  kind: 'none' | 'ready' | 'unready'
  label: string
  /** 可用的启用账号数 */
  usable: number
  /** 各账号不可用原因（只在全部不可用时用于悬停提示；包含已停用账号） */
  reasons: { id: string; reason: string }[]
}

export function readyBadge(accounts: ReadyAccount[], now = Date.now()): ReadyBadge {
  if (accounts.length === 0) return { kind: 'none', label: '未添加网页 AI', usable: 0, reasons: [] }
  const usable = accounts.filter((a) => a.enabled && unavailableReason(a, now) === null).length
  if (usable > 0) return { kind: 'ready', label: '荔枝已就绪', usable, reasons: [] }
  const reasons = accounts.map((a) => ({ id: a.id, reason: unavailableReason(a, now) ?? '不可用' }))
  return { kind: 'unready', label: '网页 AI 未就绪', usable: 0, reasons }
}
