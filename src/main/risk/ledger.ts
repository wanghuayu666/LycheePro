/**
 * 每账号「发送账本」（FIXPLAN #37 P2-11）：userData/lizhi/ledger/send-YYYY-MM-DD.jsonl，保留 30 天。
 * 每行一条：发出 / 被拦截 / 回合结束（平台返回码）/ 风控信号。只记长度与元数据，不记消息正文、不记 cookie / token / 邮箱。
 */
import type { SendSource } from '../../shared/outbound'
import { DayFiles } from './dayFiles'

export type LedgerEvent =
  | { ev: 'send'; at: number; accountId: string; platform: string; source: SendSource; len: number; attachments?: number; messageId?: string; truncated?: boolean }
  | { ev: 'blocked'; at: number; accountId: string; platform: string; source: SendSource; len: number; reason: string; messageId?: string }
  | { ev: 'result'; at: number; accountId: string; platform: string; status: number; messageId?: string }
  | { ev: 'risk'; at: number; accountId: string; platform: string; kind: string; level: 'ban' | 'hold' | 'ignored' | 'suspect'; reason: string; evidence?: string; simulated?: boolean; endpoint?: string; source?: string }

export class SendLedger {
  private files: DayFiles | null
  constructor(dir: string | null) {
    this.files = dir ? new DayFiles(dir, 'send-', '.jsonl', 30) : null
  }
  record(e: LedgerEvent): void {
    if (!this.files) return
    try {
      this.files.append(`${JSON.stringify(e)}\n`, e.at)
    } catch (err) {
      console.warn('[账本] 写入失败', String((err as Error)?.message || err))
    }
  }
}

/** 不落盘的账本（单测 / 未装配时） */
export const NULL_LEDGER = new SendLedger(null)
