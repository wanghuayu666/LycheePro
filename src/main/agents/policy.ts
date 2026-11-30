/**
 * 执行器权限策略：Agent 自身的 permission（allow_once / allow_always / ask）
 * 叠加全局「危险命令」设置（由 TaskService 通过 setDangerPolicy 注入 settings().dangerousCommand）。
 */
import { detectDangerousCommand } from '../tasks/danger'

export type DangerPolicy = 'allow_once' | 'ask'

let dangerPolicyProvider: () => DangerPolicy = () => 'ask'

export function setDangerPolicy(fn: () => DangerPolicy): void {
  dangerPolicyProvider = fn
}

export function currentDangerPolicy(): DangerPolicy {
  try {
    return dangerPolicyProvider() === 'allow_once' ? 'allow_once' : 'ask'
  } catch {
    return 'ask'
  }
}

export type PermissionDecision = { kind: 'auto'; allow: true; always: boolean } | { kind: 'ask'; reason?: string }

/**
 * 决定一次权限请求是自动通过还是需要人工审批。
 * - ask 策略：一律人工审批
 * - allow_*：自动通过；但命令命中危险规则且全局危险命令策略为 ask 时，转人工审批
 */
export function decidePermission(agentPolicy: 'allow_once' | 'allow_always' | 'ask' | undefined, commandText: string): PermissionDecision {
  const policy = agentPolicy ?? 'allow_once'
  const danger = detectDangerousCommand(commandText)
  if (policy === 'ask') return { kind: 'ask', ...(danger ? { reason: danger } : {}) }
  if (danger && currentDangerPolicy() === 'ask') return { kind: 'ask', reason: danger }
  return { kind: 'auto', allow: true, always: policy === 'allow_always' }
}
