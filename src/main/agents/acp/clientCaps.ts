/**
 * ACP 客户端侧能力：fs/read_text_file、fs/write_text_file、terminal/*。
 * Agent 通过这些方法让「客户端」（荔枝）读写文件、运行命令。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import type { ExecutorEvent } from '../../contracts'
import { RPC_ERR } from './codec'
import { RpcRemoteError } from './rpc'

/** 一个 ACP 会话在客户端侧的上下文 */
export interface SessionHost {
  cwd: string
  emit(ev: ExecutorEvent): void
  /** 运行命令前审批（危险命令 / ask 策略）；返回 false 表示拒绝 */
  approveCommand(command: string): Promise<boolean>
  /** 额外环境变量（PATH 补全等） */
  env?: NodeJS.ProcessEnv
  /** 只读任务：拒绝写文件（命令由 approveCommand 把关） */
  readOnly?: boolean
}

interface Term {
  id: string
  sessionId: string
  proc: ChildProcess
  chunks: Buffer[]
  bytes: number
  limit: number
  truncated: boolean
  exit: { exitCode: number | null; signal: string | null } | null
  exited: Promise<{ exitCode: number | null; signal: string | null }>
}

const DEFAULT_OUTPUT_LIMIT = 1024 * 1024

/** 截掉超出上限的开头部分，并保证不切断 UTF-8 字符 */
export function tailBytes(buf: Buffer, limit: number): { text: string; truncated: boolean } {
  if (buf.length <= limit) return { text: buf.toString('utf8'), truncated: false }
  let start = buf.length - limit
  // 跳过 UTF-8 续字节（10xxxxxx）
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
  return { text: buf.subarray(start).toString('utf8'), truncated: true }
}

export class ClientCapabilities {
  private readonly terms = new Map<string, Term>()

  constructor(private readonly session: (sessionId: string) => SessionHost | undefined) {}

  /** 这个类能处理的方法 */
  static readonly METHODS = [
    'fs/read_text_file',
    'fs/write_text_file',
    'terminal/create',
    'terminal/output',
    'terminal/wait_for_exit',
    'terminal/kill',
    'terminal/release'
  ]

  handles(method: string): boolean {
    return ClientCapabilities.METHODS.includes(method)
  }

  async handle(method: string, params: any): Promise<unknown> {
    const sid = String(params?.sessionId ?? '')
    const host = this.session(sid)
    if (!host) throw new RpcRemoteError(`未知会话 ${sid}`, RPC_ERR.invalidParams)
    switch (method) {
      case 'fs/read_text_file':
        return this.readTextFile(host, params)
      case 'fs/write_text_file':
        return this.writeTextFile(host, params)
      case 'terminal/create':
        return this.terminalCreate(sid, host, params)
      case 'terminal/output':
        return this.terminalOutput(params)
      case 'terminal/wait_for_exit':
        return this.terminalWait(params)
      case 'terminal/kill':
        return this.terminalKill(params)
      case 'terminal/release':
        return this.terminalRelease(params)
      default:
        throw new RpcRemoteError(`客户端不支持 ${method}`, RPC_ERR.methodNotFound)
    }
  }

  /** 会话结束：杀掉并释放它的全部终端 */
  releaseSession(sessionId: string): void {
    for (const t of [...this.terms.values()]) {
      if (t.sessionId === sessionId) {
        this.kill(t)
        this.terms.delete(t.id)
      }
    }
  }

  dispose(): void {
    for (const t of this.terms.values()) this.kill(t)
    this.terms.clear()
  }

  private abs(host: SessionHost, p: unknown): string {
    if (typeof p !== 'string' || !p) throw new RpcRemoteError('缺少 path', RPC_ERR.invalidParams)
    return isAbsolute(p) ? p : resolve(host.cwd, p)
  }

  private readTextFile(host: SessionHost, params: any): { content: string } {
    const path = this.abs(host, params.path)
    let text: string
    try {
      text = readFileSync(path, 'utf8')
    } catch (e) {
      throw new RpcRemoteError(`读取文件失败：${path}（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`, -32002, { path })
    }
    const line = Number(params.line)
    const limit = Number(params.limit)
    if ((Number.isFinite(line) && line > 0) || (Number.isFinite(limit) && limit > 0)) {
      const lines = text.split('\n')
      const start = Number.isFinite(line) && line > 0 ? line - 1 : 0
      const end = Number.isFinite(limit) && limit > 0 ? start + limit : lines.length
      text = lines.slice(start, end).join('\n')
    }
    return { content: text }
  }

  private writeTextFile(host: SessionHost, params: any): null {
    const path = this.abs(host, params.path)
    if (host.readOnly) {
      host.emit({ type: 'log', text: `只读任务：已拒绝写入 ${path}` })
      throw new RpcRemoteError(`只读任务，不允许写文件：${path}`, -32000)
    }
    const content = typeof params.content === 'string' ? params.content : String(params.content ?? '')
    let oldText: string | undefined
    try {
      if (existsSync(path)) oldText = readFileSync(path, 'utf8')
    } catch {
      oldText = undefined
    }
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content, 'utf8')
    } catch (e) {
      throw new RpcRemoteError(`写入文件失败：${path}（${(e as NodeJS.ErrnoException).code ?? (e as Error).message}）`, RPC_ERR.internal, { path })
    }
    host.emit({ type: 'diff', path, newText: content, ...(oldText !== undefined ? { oldText } : {}) })
    return null
  }

  private async terminalCreate(sessionId: string, host: SessionHost, params: any): Promise<{ terminalId: string }> {
    const command = String(params.command ?? '').trim()
    if (!command) throw new RpcRemoteError('缺少 command', RPC_ERR.invalidParams)
    const args: string[] = Array.isArray(params.args) ? params.args.map(String) : []
    const display = [command, ...args.map((a) => (/[\s"'$`\\]/.test(a) ? JSON.stringify(a) : a))].join(' ')
    const ok = await host.approveCommand(display)
    if (!ok) throw new RpcRemoteError(`命令未获批准：${display}`, -32000)
    const cwd = typeof params.cwd === 'string' && params.cwd ? this.abs(host, params.cwd) : host.cwd
    const env: NodeJS.ProcessEnv = { ...process.env, ...(host.env ?? {}) }
    if (Array.isArray(params.env)) {
      for (const e of params.env) if (e && typeof e.name === 'string') env[e.name] = String(e.value ?? '')
    }
    const limit = Number(params.outputByteLimit) > 0 ? Number(params.outputByteLimit) : DEFAULT_OUTPUT_LIMIT
    mkdirSync(cwd, { recursive: true })
    const proc =
      args.length > 0
        ? spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
        : spawn(command, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    const id = `term-${randomUUID()}`
    const term: Term = {
      id,
      sessionId,
      proc,
      chunks: [],
      bytes: 0,
      limit,
      truncated: false,
      exit: null,
      exited: Promise.resolve({ exitCode: null, signal: null })
    }
    const onData = (b: Buffer) => {
      term.chunks.push(b)
      term.bytes += b.length
      // 超过上限 2 倍时压缩，只保留尾部
      if (term.bytes > term.limit * 2) {
        const merged = Buffer.concat(term.chunks)
        const keep = merged.subarray(merged.length - term.limit)
        term.chunks = [Buffer.from(keep)]
        term.bytes = keep.length
        term.truncated = true
      }
    }
    proc.stdout?.on('data', onData)
    proc.stderr?.on('data', onData)
    term.exited = new Promise((res) => {
      let settled = false
      const done = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return
        settled = true
        term.exit = { exitCode: code, signal: signal ?? null }
        res(term.exit)
      }
      proc.on('exit', done)
      proc.on('error', (err) => {
        onData(Buffer.from(`\n[启动失败] ${err.message}\n`))
        done(127, null)
      })
    })
    this.terms.set(id, term)
    host.emit({ type: 'log', text: `$ ${display}` })
    return { terminalId: id }
  }

  private term(params: any): Term {
    const t = this.terms.get(String(params?.terminalId ?? ''))
    if (!t) throw new RpcRemoteError(`终端不存在：${params?.terminalId}`, RPC_ERR.invalidParams)
    return t
  }

  private terminalOutput(params: any): { output: string; truncated: boolean; exitStatus?: { exitCode: number | null; signal: string | null } } {
    const t = this.term(params)
    const { text, truncated } = tailBytes(Buffer.concat(t.chunks), t.limit)
    return { output: text, truncated: truncated || t.truncated, ...(t.exit ? { exitStatus: t.exit } : {}) }
  }

  private async terminalWait(params: any): Promise<{ exitCode: number | null; signal: string | null }> {
    const t = this.term(params)
    return t.exited
  }

  private terminalKill(params: any): null {
    this.kill(this.term(params))
    return null
  }

  private terminalRelease(params: any): null {
    const t = this.term(params)
    this.kill(t)
    this.terms.delete(t.id)
    return null
  }

  private kill(t: Term): void {
    if (t.exit) return
    const pid = t.proc.pid
    const sig = (s: NodeJS.Signals) => {
      try {
        if (pid && process.platform !== 'win32') process.kill(-pid, s)
        else t.proc.kill(s)
      } catch {
        try {
          t.proc.kill(s)
        } catch {
          /* 已退出 */
        }
      }
    }
    sig('SIGTERM')
    const timer = setTimeout(() => {
      if (!t.exit) sig('SIGKILL')
    }, 3000)
    timer.unref?.()
  }
}
