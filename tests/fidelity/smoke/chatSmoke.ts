/**
 * ChatService 端到端冒烟（真 Electron + 假 ChatGPT 站点）：
 *   FakeAccountHost（一个 BrowserWindow + worker preload）→ ChatService.sendAndWait → CaptureHub → LzMessage。
 * 构建运行：node tests/fidelity/smoke/build.mjs && npx electron tests/fidelity/smoke/out/chatSmoke.cjs
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, session, type Session, type WebContents } from 'electron'
import { CAP_CH, type CapDown, type CapUp } from '@shared/capture'
import { DEFAULT_SETTINGS, type AccountInfo, type AccountStatus } from '@shared/types'
import type { IAccountHost } from '../../../src/main/contracts'
import { AssetStore, registerAssetScheme } from '../../../src/main/capture/assets'
import { ChatService } from '../../../src/main/chat/chatService'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { handler } = require('../fakeSite.cjs') as { handler: (r: Request) => Promise<Response> }

class FakeAccountHost implements IAccountHost {
  private win: BrowserWindow | null = null
  private cbs = new Set<(id: string, m: CapUp) => void>()
  info: AccountInfo = { id: 'acc1', platform: 'chatgpt', label: '测试账号', enabled: true, status: 'ready', visible: false, createdAt: Date.now() }
  constructor(private preload: string) {
    ipcMain.on(CAP_CH.up, (e, msg: CapUp) => {
      if (this.win && e.sender === this.win.webContents) for (const cb of this.cbs) cb('acc1', msg)
    })
  }
  list(): AccountInfo[] {
    return [this.info]
  }
  get(id: string): AccountInfo | undefined {
    return id === 'acc1' ? this.info : undefined
  }
  async ensure(): Promise<WebContents | null> {
    if (!this.win) {
      const ses = session.fromPartition('lz-smoke2')
      ses.protocol.handle('https', handler)
      this.win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { partition: 'lz-smoke2', preload: this.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false } })
      await this.win.loadURL('https://chatgpt.com/')
    }
    return this.win.webContents
  }
  webContents(): WebContents | null {
    return this.win?.webContents ?? null
  }
  session(): Session | null {
    return session.fromPartition('lz-smoke2')
  }
  sendDown(_id: string, msg: CapDown): void {
    this.win?.webContents.send(CAP_CH.down, msg)
  }
  onUp(cb: (id: string, m: CapUp) => void): () => void {
    this.cbs.add(cb)
    return () => this.cbs.delete(cb)
  }
  setStatus(_id: string, status: AccountStatus, statusText?: string, cooldownUntil?: number): void {
    this.info = { ...this.info, status, ...(statusText ? { statusText } : {}), ...(cooldownUntil ? { cooldownUntil } : {}) }
  }
  setIdentity(_id: string, identity: string): void {
    this.info = { ...this.info, identity }
  }
  async capture(_id: string, rect?: { x: number; y: number; width: number; height: number }): Promise<Buffer | null> {
    const img = await this.win!.webContents.capturePage(rect)
    return img.toPNG()
  }
  registerIpc(): void {}
  dispose(): void {}
}

registerAssetScheme()
app.setPath('userData', mkdtempSync(join(tmpdir(), 'lz-chat-smoke-')))

void app.whenReady().then(async () => {
  const assets = new AssetStore()
  assets.registerProtocol()
  const accounts = new FakeAccountHost(join(__dirname, 'worker.cjs'))
  const chat = new ChatService({ accounts, assets, settings: () => DEFAULT_SETTINGS, preamble: (t) => (t.kind === 'none' ? '' : '【协作前言】') })
  const result: Record<string, unknown> = {}
  try {
    const conv = chat.create('冒烟')
    const t0 = Date.now()
    const msg = await Promise.race([
      chat.sendAndWait({ conversationId: conv.id, text: '写一个 Python 冒泡排序', route: { kind: 'auto' }, agent: { kind: 'auto' } }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('超时')), 60_000))
    ])
    await new Promise((r) => setTimeout(r, 800))
    const final = chat.getMessage(msg.id)!
    result['status'] = final.status
    result['dispatchNote'] = final.dispatchNote
    result['model'] = final.model
    result['nativeUrl'] = final.nativeUrl
    result['firstTokenMs'] = final.firstTokenMs
    result['durationMs'] = final.durationMs
    result['wallMs'] = Date.now() - t0
    result['kinds'] = final.blocks.map((b) => b.kind)
    result['assets'] = final.blocks.flatMap((b) => ('asset' in b ? [`${b.asset.state} ${b.asset.url.slice(0, 40)}`] : []))
    result['threads'] = chat.conversations()[0]?.nativeThreads
    result['account'] = accounts.info.status + (accounts.info.identity ? ` / ${accounts.info.identity}` : '')
    result['ok'] = final.status === 'done' && (result['kinds'] as string[]).includes('markdown') && (result['assets'] as string[]).every((a) => a.startsWith('ready'))
  } catch (e) {
    result['error'] = String((e as Error)?.message || e)
  }
  console.log('CHAT_SMOKE ' + JSON.stringify(result, null, 2))
  app.exit(result['ok'] ? 0 : 1)
})
