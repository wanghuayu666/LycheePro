/**
 * 会话 / 消息存储：dataDir('conversations')/<id>.json = { conversation, messages }。
 * 全部会话元数据启动时读入；消息按需加载并常驻内存。流式期间只改内存，节流落盘。
 */
import { existsSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { LzConversation, LzMessage } from '@shared/types'
import { readJson, writeJson } from '../store/jsonStore'
import { migrateEndedMessage } from './migrate'

interface ConvDoc {
  conversation: LzConversation
  messages: LzMessage[]
}

export class ConversationStore {
  private docs = new Map<string, ConvDoc>()
  private msgIndex = new Map<string, string>() // messageId → conversationId

  constructor(readonly dir: string) {
    let files: string[] = []
    try {
      files = readdirSync(dir).filter((f) => f.endsWith('.json'))
    } catch {
      files = []
    }
    const now = Date.now()
    for (const f of files) {
      const doc = readJson<ConvDoc | null>(join(dir, f), null)
      if (!doc?.conversation?.id || !Array.isArray(doc.messages)) continue
      let dirty = false
      for (const m of doc.messages) {
        this.msgIndex.set(m.id, doc.conversation.id)
        // 上次退出时仍在生成的消息：标记中断
        if (m.status === 'streaming' || m.status === 'pending') {
          m.status = m.blocks.length ? 'stopped' : 'error'
          if (!m.blocks.length) m.error = '应用已重启，回复中断'
          dirty = true
        }
        // 修复前存下的「永远运行中」工具块 / 超时图片占位：只改内存，随下次保存写回（不为此单独落盘）
        migrateEndedMessage(m, now)
      }
      doc.conversation.nativeThreads ??= {}
      this.docs.set(doc.conversation.id, doc)
      if (dirty) this.save(doc.conversation.id)
    }
  }

  private file(id: string): string {
    return join(this.dir, `${id.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
  }

  list(): LzConversation[] {
    return [...this.docs.values()]
      .map((d) => d.conversation)
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt)
  }

  get(id: string): LzConversation | undefined {
    return this.docs.get(id)?.conversation
  }

  create(conv: LzConversation): void {
    this.docs.set(conv.id, { conversation: conv, messages: [] })
    this.save(conv.id, 0)
  }

  remove(id: string): void {
    const d = this.docs.get(id)
    if (!d) return
    for (const m of d.messages) this.msgIndex.delete(m.id)
    this.docs.delete(id)
    const f = this.file(id)
    try {
      if (existsSync(f)) unlinkSync(f)
    } catch {
      /* ignore */
    }
  }

  messages(convId: string): LzMessage[] {
    return this.docs.get(convId)?.messages ?? []
  }

  message(id: string): LzMessage | undefined {
    const cid = this.msgIndex.get(id)
    if (!cid) return undefined
    return this.docs.get(cid)?.messages.find((m) => m.id === id)
  }

  addMessage(m: LzMessage): void {
    const d = this.docs.get(m.conversationId)
    if (!d) throw new Error('会话不存在')
    d.messages.push(m)
    this.msgIndex.set(m.id, m.conversationId)
    d.conversation.updatedAt = Date.now()
  }

  /** 落盘：streaming=true 时合并 1.5s */
  save(convId: string, delayMs = 300): void {
    const d = this.docs.get(convId)
    if (!d) return
    writeJson(this.file(convId), d, delayMs)
  }
}
