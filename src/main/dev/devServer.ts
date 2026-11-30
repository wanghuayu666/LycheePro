/**
 * 开发控制端口（仅 127.0.0.1，settings.devPort > 0 时开启），用于还原度回归测试：
 *   POST /send               {conversationId?, accountId?, text, strict?, options?, attachments?: [path]} → 等待完成，返回 LzMessage
 *   GET  /messages?conversationId=…
 *   GET  /conversations
 *   GET  /accounts
 *   GET  /screenshot                 主窗口截图 PNG
 *   GET  /native-screenshot?accountId=…   账号原网页截图 PNG
 *   POST /eval               {accountId, js, wake?} → 在账号页面执行 JS（调试采样用；休眠账号默认不唤醒）
 * 不输出任何 cookie / token。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { BrowserWindow } from 'electron'
import type { AppSettings, SendRequest } from '@shared/types'
import type { IAccountHost } from '../contracts'
import type { ChatService } from '../chat/chatService'
import { mimeFromExt } from '../capture/assets'

export interface DevServerDeps {
  chat: ChatService
  accounts: IAccountHost
  settings: () => AppSettings
  /** 主窗口（默认取第一个窗口） */
  mainWindow?: () => BrowserWindow | null
}

const MAX_BODY = 2 * 1024 * 1024

export class DevServer {
  private server: Server | null = null
  private port = 0

  constructor(private deps: DevServerDeps) {}

  /** 按当前设置启动 / 停止 / 换端口（设置变更后调用） */
  sync(): void {
    // 环境变量 LIZHI_DEV_PORT 可临时开启（开发 / 采集脚本用），优先于设置；默认关闭
    const env = Number(process.env.LIZHI_DEV_PORT) || 0
    const want = env || Number(this.deps.settings().devPort) || 0
    if (want === this.port && (want === 0 || this.server)) return
    this.stop()
    if (want > 0 && want < 65536) this.start(want)
  }

  stop(): void {
    this.server?.close()
    this.server = null
    this.port = 0
  }

  private start(port: number): void {
    const srv = createServer((req, res) => {
      void this.route(req, res).catch((e) => json(res, 500, { error: String((e as Error)?.message || e) }))
    })
    srv.on('error', (e) => console.error(`[dev] 端口 ${port} 启动失败：${e.message}`))
    srv.listen(port, '127.0.0.1', () => console.log(`[dev] 开发控制端口 http://127.0.0.1:${port}`))
    this.server = srv
    this.port = port
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 只接受本机、拒绝浏览器跨站请求（DNS rebinding / CSRF）
    const host = String(req.headers.host || '')
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) || req.headers.origin) return json(res, 403, { error: 'forbidden' })
    const url = new URL(req.url || '/', `http://${host}`)
    const path = url.pathname.replace(/\/$/, '') || '/'
    if (req.method === 'GET' && path === '/') return json(res, 200, { ok: true, endpoints: ['POST /send', 'GET /messages', 'GET /conversations', 'GET /accounts', 'GET /screenshot', 'GET /native-screenshot'] })
    if (req.method === 'POST' && path === '/send') {
      const body = (await readBody(req)) as { conversationId?: string; accountId?: string; groupId?: string; all?: boolean; text?: string; strict?: boolean; options?: SendRequest['options']; attachments?: string[]; timeoutMs?: number; agentId?: string }
      if (!body.text && !body.attachments?.length) return json(res, 400, { error: 'text 必填' })
      const conv = body.conversationId && this.deps.chat.conversations().some((c) => c.id === body.conversationId) ? body.conversationId : this.deps.chat.create(String(body.text || '附件').slice(0, 30)).id
      const send: SendRequest = {
        conversationId: conv,
        text: String(body.text || ''),
        route: body.all ? { kind: 'all' } : body.groupId ? { kind: 'group', groupId: body.groupId } : body.accountId ? { kind: 'account', accountId: body.accountId } : { kind: 'auto' },
        agent: body.agentId ? (body.agentId === 'auto' ? { kind: 'auto' } : { kind: 'agent', agentId: body.agentId }) : { kind: 'none' },
        ...(body.strict ? { strict: true } : {}),
        ...(body.options ? { options: body.options } : {}),
        ...(body.attachments?.length ? { attachments: body.attachments.map((p) => ({ path: p, name: basename(p), mime: mimeFromExt(p) })) } : {})
      }
      const timeout = Math.min(Number(body.timeoutMs) || 15 * 60_000, 40 * 60_000)
      const msg = await Promise.race([this.deps.chat.sendAndWait(send), new Promise<null>((r) => setTimeout(() => r(null), timeout))])
      if (!msg) return json(res, 504, { error: '等待回复超时', conversationId: conv })
      // 资源下载可能稍晚完成：最多再等 20s
      const deadline = Date.now() + 20_000
      while (Date.now() < deadline && msg.blocks.some((b) => 'asset' in b && (b as { asset: { state?: string } }).asset.state === 'pending')) await new Promise((r) => setTimeout(r, 500))
      return json(res, 200, this.deps.chat.getMessage(msg.id) ?? msg)
    }
    if (req.method === 'GET' && path === '/messages') {
      const cid = url.searchParams.get('conversationId') || ''
      return json(res, 200, this.deps.chat.messages(cid))
    }
    if (req.method === 'GET' && path === '/conversations') return json(res, 200, this.deps.chat.conversations())
    if (req.method === 'GET' && path === '/accounts') return json(res, 200, this.deps.accounts.list())
    if (req.method === 'GET' && path === '/screenshot') {
      const win = this.deps.mainWindow?.() ?? BrowserWindow.getAllWindows()[0]
      if (!win) return json(res, 404, { error: '没有主窗口' })
      const img = await win.webContents.capturePage()
      return png(res, img.toPNG())
    }
    if (req.method === 'GET' && path === '/native-screenshot') {
      const id = url.searchParams.get('accountId') || ''
      if (!this.deps.accounts.get(id)) return json(res, 404, { error: '账号不存在' })
      await this.deps.accounts.ensure(id)
      const buf = await this.deps.accounts.capture(id)
      if (!buf) return json(res, 500, { error: '截图失败' })
      return png(res, buf)
    }
    if (req.method === 'POST' && path === '/eval') {
      // 仅本机调试：在账号页面里执行一段 JS（用于采集原平台的原始回复数据做还原对照）
      const b = (await readBody(req)) as { accountId?: string; js?: string }
      const id = String(b.accountId ?? '')
      if (id === 'main') {
        const win = this.deps.mainWindow?.() ?? BrowserWindow.getAllWindows()[0]
        if (!win) return json(res, 404, { error: '没有主窗口' })
        return json(res, 200, { result: await win.webContents.executeJavaScript(String(b.js ?? ''), true) })
      }
      if (!this.deps.accounts.get(id)) return json(res, 404, { error: '账号不存在' })
      // 调试执行不唤醒休眠账号（#30）；确需唤醒时传 wake: true
      const wc = (b as { wake?: boolean }).wake ? await this.deps.accounts.ensure(id) : this.deps.accounts.webContents(id)
      if (!wc) return json(res, 409, { error: '账号页面未常驻（休眠中）；传 wake: true 可唤醒' })
      const result = await wc.executeJavaScript(String(b.js ?? ''), (b as { gesture?: boolean }).gesture !== false)
      return json(res, 200, { result })
    }
    json(res, 404, { error: 'not found' })
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > MAX_BODY) {
        reject(new Error('请求体过大'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {})
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body, null, 2)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s) })
  res.end(s)
}

function png(res: ServerResponse, buf: Buffer): void {
  res.writeHead(200, { 'content-type': 'image/png', 'content-length': buf.length })
  res.end(buf)
}
 
