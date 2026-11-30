/**
 * Agent API Key 存储：Electron safeStorage 加密后单独存盘（dataDir()/agent-secrets.json），
 * 绝不回传渲染进程。safeStorage 不可用时（极少数 Linux 环境）退化为 base64 并标记 enc=false。
 */
import { safeStorage } from 'electron'
import { join } from 'node:path'
import { JsonDoc, dataDir } from '../store/jsonStore'

interface SecretEntry {
  enc: boolean
  data: string
}

export class SecretStore {
  private readonly doc: JsonDoc<Record<string, SecretEntry>>
  private readonly cache = new Map<string, string>()

  constructor(file = join(dataDir(), 'agent-secrets.json')) {
    this.doc = new JsonDoc<Record<string, SecretEntry>>(file, {})
  }

  has(id: string): boolean {
    return !!this.doc.get()[id]
  }

  get(id: string): string | undefined {
    if (this.cache.has(id)) return this.cache.get(id)
    const e = this.doc.get()[id]
    if (!e) return undefined
    try {
      const buf = Buffer.from(e.data, 'base64')
      const v = e.enc ? safeStorage.decryptString(buf) : buf.toString('utf8')
      this.cache.set(id, v)
      return v
    } catch {
      return undefined
    }
  }

  set(id: string, value: string): void {
    const v = value.trim()
    if (!v) return this.delete(id)
    let entry: SecretEntry
    if (safeStorage.isEncryptionAvailable()) entry = { enc: true, data: safeStorage.encryptString(v).toString('base64') }
    else entry = { enc: false, data: Buffer.from(v, 'utf8').toString('base64') }
    this.doc.update((d) => {
      d[id] = entry
    })
    this.cache.set(id, v)
  }

  delete(id: string): void {
    this.cache.delete(id)
    if (!this.doc.get()[id]) return
    this.doc.update((d) => {
      delete d[id]
    })
  }
}
