/**
 * 基于流的 JSON-RPC 2.0 对端（双向：既能发请求，也能处理对方发来的请求）。
 */
import type { Readable, Writable } from 'node:stream'
import {
  LineDecoder,
  RPC_ERR,
  classify,
  encodeMessage,
  makeError,
  makeNotification,
  makeRequest,
  makeResult,
  rpcErrorText,
  type RpcId,
  type RpcMessage,
  type RpcResponse
} from './codec'

export class RpcRemoteError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'RpcRemoteError'
  }
}

export class RpcTimeoutError extends Error {
  constructor(method: string, ms: number) {
    super(`ACP ${method} 超时（${Math.round(ms / 1000)} 秒）`)
    this.name = 'RpcTimeoutError'
  }
}

export class RpcClosedError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'RpcClosedError'
  }
}

/** 处理对方请求：返回 result；抛出 RpcRemoteError 则回复对应错误码 */
export type RequestHandler = (method: string, params: any) => Promise<unknown> | unknown
export type NotificationHandler = (method: string, params: any) => void

interface Pending {
  method: string
  resolve: (v: any) => void
  reject: (e: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export class JsonRpcPeer {
  private nextId = 1
  private readonly pending = new Map<RpcId, Pending>()
  private readonly decoder = new LineDecoder()
  private closed = false
  private closeReason = '连接已关闭'
  requestHandler?: RequestHandler
  notificationHandler?: NotificationHandler
  onInvalidLine?: (line: string) => void

  constructor(
    input: Readable,
    private readonly output: Writable
  ) {
    this.decoder.onInvalidLine = (l) => this.onInvalidLine?.(l)
    input.on('data', (chunk: Buffer | string) => {
      for (const m of this.decoder.push(chunk)) this.dispatch(m)
    })
    input.on('end', () => {
      for (const m of this.decoder.end()) this.dispatch(m)
      this.close('Agent 已关闭输出（进程可能已退出）')
    })
    input.on('error', (e) => this.close(`读取失败：${e.message}`))
    output.on('error', (e) => this.close(`写入失败：${e.message}`))
  }

  get isClosed(): boolean {
    return this.closed
  }

  request<T = any>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.closed) return Promise.reject(new RpcClosedError(this.closeReason))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { method, resolve, reject }
      if (timeoutMs && timeoutMs > 0) {
        p.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new RpcTimeoutError(method, timeoutMs))
        }, timeoutMs)
      }
      this.pending.set(id, p)
      try {
        this.write(makeRequest(id, method, params))
      } catch (e) {
        this.pending.delete(id)
        if (p.timer) clearTimeout(p.timer)
        reject(e as Error)
      }
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return
    try {
      this.write(makeNotification(method, params))
    } catch {
      /* 已关闭 */
    }
  }

  /** 拒绝全部待回复请求 */
  close(reason = '连接已关闭'): void {
    if (this.closed) return
    this.closed = true
    this.closeReason = reason
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(new RpcClosedError(reason))
      this.pending.delete(id)
    }
  }

  private write(msg: RpcMessage): void {
    if (this.closed) throw new RpcClosedError(this.closeReason)
    this.output.write(encodeMessage(msg))
  }

  private dispatch(msg: unknown): void {
    const kind = classify(msg)
    const m = msg as any
    if (kind === 'response') {
      const r = m as RpcResponse
      const p = r.id == null ? undefined : this.pending.get(r.id)
      if (!p || r.id == null) return
      this.pending.delete(r.id)
      if (p.timer) clearTimeout(p.timer)
      if (r.error) p.reject(new RpcRemoteError(rpcErrorText(p.method, r.error), r.error.code, r.error.data))
      else p.resolve(r.result ?? {})
    } else if (kind === 'notification') {
      try {
        this.notificationHandler?.(m.method, m.params ?? {})
      } catch {
        /* 处理器异常不影响连接 */
      }
    } else if (kind === 'request') {
      void this.handleRequest(m.id, m.method, m.params ?? {})
    }
  }

  private async handleRequest(id: RpcId, method: string, params: any): Promise<void> {
    let resp: RpcResponse
    if (!this.requestHandler) {
      resp = makeError(id, RPC_ERR.methodNotFound, `客户端不支持 ${method}`)
    } else {
      try {
        const result = await this.requestHandler(method, params)
        resp = makeResult(id, result)
      } catch (e) {
        if (e instanceof RpcRemoteError) resp = makeError(id, e.code, e.message, e.data)
        else resp = makeError(id, RPC_ERR.internal, e instanceof Error ? e.message : String(e))
      }
    }
    if (this.closed) return
    try {
      this.write(resp)
    } catch {
      /* 连接已断开 */
    }
  }
}
