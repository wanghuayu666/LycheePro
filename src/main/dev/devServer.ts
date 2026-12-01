/**
 * 开发控制端口（仅 127.0.0.1，settings.devPort > 0 时开启），用于还原度回归测试：
 *   POST /send               {conversationId?, accountId?, text, strict?, options?, attachments?: [path]} → 等待完成，返回 LzMessage
 *   GET  /messages?conversationId=…
 *   GET  /conversations
 *   GET  /accounts
 *   GET  /screenshot                 主窗口截图 PNG
 *   GET  /native-screenshot?accountId=…   账号原网页截图 PNG
 *   POST /eval               {accountId, js, wake?, world?, allowHooks?} → 在账号页面执行 JS（调试采样用；休眠账号默认不唤醒）
 *       防风控（FIXPLAN #36）：默认不允许对账号页留下任何持久钩子 ——
 *       · world 缺省 'isolated'：在独立的隔离 world 里执行，能读 DOM，但碰不到页面自己的 JS 对象（改不了 fetch / 原型 / window 变量）；
 *       · world: 'main'：在页面 MAIN world 执行，只用于只读检查（如 Function.prototype.toString.call(fetch)、navigator.userAgentData）。
 *         执行前后比对一组敏感表面（fetch / XHR / WebSocket / EventSource / Function.prototype.toString / history / EventTarget /
 *         postMessage / iframe.contentWindow / MessageEvent.source 的属性描述符，以及 window 自有属性名），有改动就还原并返回 409；
 *         确需挂钩子（极少，开发排查）时显式传 allowHooks: true，且用完自行撤销。守卫发现不了定时器 / 监听器等，调试脚本自己保证不留。
 *       accountId='main' 为荔枝主窗口（不受上述限制）。
 *   POST /simulate-risk      {accountId, kind, reason?, endpoint?, source?} → 本地模拟一条风控信号（只走荔枝自己的处置：横幅 / 通知 / 锁），不碰网页；
 *                            带 endpoint（接口路径）或 source=page 时按「非决定性」信号走二次确认（FIXPLAN #38），否则按平台明确码直接处置
 *
 * 测试纪律（FIXPLAN #37 P0-4）：/send、/native-screenshot 与对账号页的 /eval 默认拒绝（403），
 * 需打开开发开关：设置项 devAccountAccess=true 或环境变量 LIZHI_DEV_ACCOUNTS=1。打开后 /send 仍以来源 dev 走全部规则：
 * 退出自动使用的账号（出过风控 / 高风险平台默认）拒绝、风控锁、国内平台敏感内容拦截、长度上限、节奏，均不能绕过。
 * 不输出任何 cookie / token。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { basename } from 'node:path'
import { BrowserWindow } from 'electron'
import type { AppSettings, SendRequest } from '@shared/types'
import { isRiskKind } from '../../shared/riskProfile'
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

/** 开发开关：允许开发端口作用于账号页（默认关） */
export function devAccountsAllowed(settings: Pick<AppSettings, 'devAccountAccess'>, env: NodeJS.ProcessEnv = process.env): boolean {
  return settings.devAccountAccess === true || env['LIZHI_DEV_ACCOUNTS'] === '1'
}

const DEV_DENIED = { error: '开发端口默认不允许操作网页 AI 账号（防风控）。需要时打开设置 devAccountAccess 或设环境变量 LIZHI_DEV_ACCOUNTS=1；打开后仍受全部风控规则约束。' }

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
    if (req.method === 'GET' && path === '/') return json(res, 200, { ok: true, accountAccess: devAccountsAllowed(this.deps.settings()), endpoints: ['POST /send', 'GET /messages', 'GET /conversations', 'GET /accounts', 'GET /screenshot', 'GET /native-screenshot', 'POST /eval', 'POST /simulate-risk'] })
    if (req.method === 'POST' && path === '/simulate-risk') {
      const b = (await readBody(req)) as { accountId?: string; kind?: string; reason?: string; endpoint?: string; source?: string }
      const id = String(b.accountId ?? '')
      if (!this.deps.accounts.get(id)) return json(res, 404, { error: '账号不存在' })
      if (!isRiskKind(b.kind)) return json(res, 400, { error: 'kind 必须是 banned / muted / challenge / captcha / unsafe_env / rate_limit / blocked' })
      const endpoint = typeof b.endpoint === 'string' ? b.endpoint.replace(/[?#].*$/, '').slice(0, 160) : ''
      const source = b.source === 'page' ? ('page' as const) : endpoint ? ('net' as const) : undefined
      this.deps.chat.onRisk(id, {
        kind: b.kind,
        reason: `${String(b.reason || '本地模拟风控信号').slice(0, 80)}`,
        evidence: 'simulate',
        simulated: true,
        ...(source ? { source, ...(endpoint ? { endpoint } : {}) } : { definitive: true })
      })
      return json(res, 200, { ok: true, account: this.deps.accounts.get(id) })
    }
    if (req.method === 'POST' && path === '/send') {
      if (!devAccountsAllowed(this.deps.settings())) return json(res, 403, DEV_DENIED)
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
      const msg = await Promise.race([this.deps.chat.sendAndWait(send, false, undefined, undefined, undefined, 'dev'), new Promise<null>((r) => setTimeout(() => r(null), timeout))])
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
      if (!devAccountsAllowed(this.deps.settings())) return json(res, 403, DEV_DENIED)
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
      if (!devAccountsAllowed(this.deps.settings())) return json(res, 403, DEV_DENIED)
      const acc = this.deps.accounts.get(id)
      if (!acc) return json(res, 404, { error: '账号不存在' })
      // 出过风控 / 停用的账号：开发端口一律不碰
      if (!acc.enabled || acc.risk) return json(res, 403, { error: '该账号已停用或有风控记录，开发端口不操作它的页面' })
      // 调试执行不唤醒休眠账号（#30）；确需唤醒时传 wake: true
      const opt = b as { wake?: boolean; gesture?: boolean; world?: string; allowHooks?: boolean }
      const wc = opt.wake ? await this.deps.accounts.ensure(id) : this.deps.accounts.webContents(id)
      if (!wc) return json(res, 409, { error: '账号页面未常驻（休眠中）；传 wake: true 可唤醒' })
      const js = String(b.js ?? '')
      if (opt.world !== 'main') {
        const result = await wc.executeJavaScriptInIsolatedWorld(EVAL_WORLD_ID, [{ code: js }], opt.gesture !== false)
        return json(res, 200, { result, world: 'isolated' })
      }
      if (opt.allowHooks) {
        console.warn(`[dev] /eval allowHooks：在账号 ${id.slice(0, 8)} 的页面 MAIN world 执行（可能留下钩子）`)
        return json(res, 200, { result: await wc.executeJavaScript(js, opt.gesture !== false), world: 'main' })
      }
      await wc.executeJavaScript(EVAL_SNAPSHOT_JS, false)
      let result: unknown
      let error: string | undefined
      try {
        result = await wc.executeJavaScript(js, opt.gesture !== false)
      } catch (e) {
        error = String((e as Error)?.message || e)
      }
      const v = (await wc.executeJavaScript(EVAL_VERIFY_JS, false).catch(() => ({ changed: ['（核对失败）'], added: [] }))) as { changed: string[]; added: string[] }
      if (v.changed.length) return json(res, 409, { error: `/eval 改动了页面的敏感表面，已还原：${v.changed.join('，')}；确需挂钩子请传 allowHooks: true`, world: 'main' })
      const warn = v.added.length ? { warning: `执行期间 window 上新增了属性（可能是页面自己加的，未删除）：${v.added.join('，')}` } : {}
      if (error) return json(res, 500, { error, world: 'main', ...warn })
      return json(res, 200, { result, world: 'main', ...warn })
    }
    json(res, 404, { error: 'not found' })
  }
}

/** /eval 默认的隔离 world（与页面 MAIN world、preload 的 999 分开） */
const EVAL_WORLD_ID = 1998

/**
 * MAIN world 只读守卫：执行前记下敏感表面的属性描述符与 window 自有属性名，执行后比对、还原。
 * 快照临时挂在 document 的一个不可枚举 Symbol 上，核对后立即删除。
 */
const EVAL_SNAPSHOT_JS = `(() => {
  const K = Symbol.for('dev.eval.snap');
  const targets = [
    ['window', window, ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'postMessage', 'setTimeout', 'setInterval', 'requestAnimationFrame']],
    ['XMLHttpRequest.prototype', XMLHttpRequest.prototype, ['open', 'send', 'setRequestHeader']],
    ['WebSocket.prototype', WebSocket.prototype, ['send']],
    ['Function.prototype', Function.prototype, ['toString', 'call', 'apply', 'bind']],
    ['History.prototype', History.prototype, ['pushState', 'replaceState']],
    ['EventTarget.prototype', EventTarget.prototype, ['addEventListener', 'removeEventListener', 'dispatchEvent']],
    ['HTMLIFrameElement.prototype', HTMLIFrameElement.prototype, ['contentWindow', 'contentDocument', 'src', 'srcdoc']],
    ['MessageEvent.prototype', MessageEvent.prototype, ['source', 'data']],
    ['Navigator.prototype', Navigator.prototype, ['userAgent', 'userAgentData', 'webdriver', 'platform', 'languages']],
    ['Object', Object, ['defineProperty', 'getOwnPropertyDescriptor']]
  ];
  const descs = [];
  for (const [label, obj, keys] of targets) for (const k of keys) descs.push([label, obj, k, Object.getOwnPropertyDescriptor(obj, k)]);
  Object.defineProperty(document, K, { value: { descs, keys: new Set(Object.getOwnPropertyNames(window)) }, configurable: true, enumerable: false });
  return true;
})()`

const EVAL_VERIFY_JS = `(() => {
  const K = Symbol.for('dev.eval.snap');
  const snap = document[K];
  try { delete document[K]; } catch (_) {}
  if (!snap) return { changed: ['（快照丢失）'], added: [] };
  const same = (a, b) => (!a && !b) || (!!a && !!b && a.value === b.value && a.get === b.get && a.set === b.set && a.writable === b.writable && a.enumerable === b.enumerable && a.configurable === b.configurable);
  const changed = [];
  for (const [label, obj, k, d] of snap.descs) {
    const cur = Object.getOwnPropertyDescriptor(obj, k);
    if (same(cur, d)) continue;
    changed.push(label + '.' + k);
    try { if (d) Object.defineProperty(obj, k, d); else delete obj[k]; } catch (_) {}
  }
  // window 新增的属性名只报告不删除（这段时间里页面自己也可能新增全局，删了会弄坏页面）
  const added = Object.getOwnPropertyNames(window).filter((k) => !snap.keys.has(k)).slice(0, 20);
  return { changed, added };
})()`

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
 
