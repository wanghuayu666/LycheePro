/**
 * 一条 ACP 连接 = 一个 Agent 子进程（stdio JSON-RPC），可承载多个会话。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { ACP_PROTOCOL_VERSION } from './codec'
import { JsonRpcPeer, RpcRemoteError, type RequestHandler } from './rpc'

export interface AcpInitResult {
  protocolVersion?: number
  agentCapabilities?: Record<string, any>
  agentInfo?: { name?: string; title?: string; version?: string }
  authMethods?: { id: string; name?: string; description?: string }[]
  [k: string]: unknown
}

export interface AcpConnectionOptions {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  clientVersion?: string
  /** 支持客户端 fs / terminal 能力 */
  fs?: boolean
  terminal?: boolean
  initTimeoutMs?: number
  onStderr?: (line: string) => void
  onUpdate?: (sessionId: string, update: any) => void
  onRequest?: RequestHandler
  onExit?: (reason: string) => void
}

export class AcpConnection {
  private proc: ChildProcessWithoutNullStreams | null = null
  private peerRef: JsonRpcPeer | null = null
  private starting: Promise<AcpInitResult> | null = null
  initResult: AcpInitResult | null = null
  private exited = false

  constructor(private readonly opts: AcpConnectionOptions) {}

  get alive(): boolean {
    return !!this.proc && !this.exited && !!this.peerRef && !this.peerRef.isClosed
  }

  get peer(): JsonRpcPeer {
    if (!this.peerRef || !this.alive) throw new Error('ACP 进程未运行')
    return this.peerRef
  }

  /** 启动并 initialize（并发调用只启动一次） */
  start(): Promise<AcpInitResult> {
    if (this.alive && this.initResult) return Promise.resolve(this.initResult)
    if (this.starting) return this.starting
    this.starting = this.doStart().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async doStart(): Promise<AcpInitResult> {
    const o = this.opts
    this.exited = false
    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn(o.command, o.args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      throw new Error(`无法启动 ACP Agent：${(e as Error).message}`)
    }
    this.proc = proc
    const peer = new JsonRpcPeer(proc.stdout, proc.stdin)
    this.peerRef = peer
    peer.requestHandler = async (method, params) => {
      if (!o.onRequest) throw new RpcRemoteError(`客户端不支持 ${method}`, -32601)
      return o.onRequest(method, params)
    }
    peer.notificationHandler = (method, params) => {
      if (method === 'session/update') o.onUpdate?.(String(params?.sessionId ?? ''), params?.update ?? {})
    }
    peer.onInvalidLine = (line) => o.onStderr?.(line)
    let errBuf = ''
    proc.stderr.on('data', (b: Buffer) => {
      errBuf += b.toString('utf8')
      let i: number
      while ((i = errBuf.indexOf('\n')) !== -1) {
        const line = errBuf.slice(0, i).replace(/\r$/, '')
        errBuf = errBuf.slice(i + 1)
        if (line.trim()) o.onStderr?.(line)
      }
    })
    const spawnError = new Promise<never>((_, reject) => {
      proc.once('error', (e) => {
        this.exited = true
        peer.close(`ACP Agent 启动失败：${e.message}`)
        reject(new Error(`ACP Agent 启动失败：${e.message}`))
      })
    })
    spawnError.catch(() => undefined)
    proc.once('exit', (code, signal) => {
      this.exited = true
      const reason = `ACP Agent 进程已退出（${signal ? `信号 ${signal}` : `退出码 ${code}`}）`
      peer.close(reason)
      this.initResult = null
      o.onExit?.(reason)
    })
    const init = peer.request<AcpInitResult>(
      'initialize',
      {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: o.fs !== false, writeTextFile: o.fs !== false },
          terminal: o.terminal !== false
        },
        clientInfo: { name: 'lizhi', title: '荔枝Pro', version: o.clientVersion ?? '0.1.0' }
      },
      o.initTimeoutMs ?? 120_000
    )
    try {
      const r = await Promise.race([init, spawnError])
      this.initResult = r ?? {}
      return this.initResult
    } catch (e) {
      this.kill()
      throw e
    }
  }

  request<T = any>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    return this.peer.request<T>(method, params, timeoutMs)
  }

  notify(method: string, params?: unknown): void {
    if (this.alive) this.peerRef!.notify(method, params)
  }

  /** 优雅关闭：关 stdin，5 秒后仍未退出则 SIGTERM，再 3 秒 SIGKILL */
  close(): void {
    const p = this.proc
    if (!p || this.exited) return
    try {
      p.stdin.end()
    } catch {
      /* ignore */
    }
    const t1 = setTimeout(() => {
      if (!this.exited) this.kill()
    }, 5000)
    t1.unref?.()
  }

  kill(): void {
    const p = this.proc
    if (!p || this.exited) return
    try {
      p.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    const t = setTimeout(() => {
      if (!this.exited) {
        try {
          p.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }
    }, 3000)
    t.unref?.()
  }
}
