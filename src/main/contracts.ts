/**
 * 主进程模块之间的接口。各模块实现这些接口，main/index.ts 负责装配。
 */
import type { Session, WebContents } from 'electron'
import type { CapDown, CapUp } from '@shared/capture'
import type { AccountInfo, AccountStatus, AgentConfig, AgentStatus, AgentTarget, AppSettings, LzMessage, LzRelayInfo, LzTask, TaskEnvelope } from '@shared/types'

/** [accounts] 账号宿主 */
export interface IAccountHost {
  list(): AccountInfo[]
  get(id: string): AccountInfo | undefined
  /** 确保账号页面已创建并加载（常驻名额内），返回其 webContents */
  ensure(id: string, opts?: { url?: string }): Promise<WebContents | null>
  webContents(id: string): WebContents | null
  session(id: string): Session | null
  /** 主进程 → 页面 */
  sendDown(id: string, msg: CapDown): void
  /** 页面 → 主进程（CaptureHub 订阅） */
  onUp(cb: (accountId: string, msg: CapUp) => void): () => void
  /** 由 capture/chat 更新的运行状态（忙碌 / 冷却 / 需要登录…） */
  setStatus(id: string, status: AccountStatus, statusText?: string, cooldownUntil?: number): void
  setIdentity(id: string, identity: string): void
  /** 风控处置（FIXPLAN #37）：ban → 永久停用；hold → 停自动用途 24 小时；两者都退出自动使用。已有同级锁返回 null */
  applyRisk?(id: string, hit: { kind: import('@shared/riskProfile').RiskKind; reason: string; until?: number; evidence?: string; simulated?: boolean }): import('@shared/types').AccountRisk | null
  /** 疑似封号 / 禁言（FIXPLAN #38）：单一非决定性信号，只记日志 + 提示，不停用 */
  suspectRisk?(id: string, hit: { kind: import('@shared/riskProfile').RiskKind; reason: string; evidence?: string; endpoint?: string }): void
  /** 视图挂在窗口上（非摘下的空闲视图） */
  isAttached?(id: string): boolean
  /** 视图正在主窗口显示 */
  isShown?(id: string): boolean
  /** 页面截图（L4）；rect 为页面 CSS 像素 */
  capture(id: string, rect?: { x: number; y: number; width: number; height: number }): Promise<Buffer | null>
  registerIpc(): void
  dispose(): void
}

/** [capture] 资源缓存 */
export interface IAssetStore {
  /** 用指定 session 下载并缓存，返回 lizhi-asset:// URL */
  fetch(url: string, opts: { session?: Session | null; mime?: string; name?: string; headers?: Record<string, string> }): Promise<{ url: string; mime: string; bytes: number; name?: string }>
  putBuffer(buf: Buffer, mime: string, name?: string): Promise<{ url: string; mime: string; bytes: number; name?: string }>
  putDataUrl(dataUrl: string, name?: string): Promise<{ url: string; mime: string; bytes: number; name?: string }>
  /** lizhi-asset://xxx → 本地文件路径 */
  pathOf(url: string): string | null
  registerProtocol(): void
}

/** [capture] 对话服务：TaskService 通过它把执行结果回灌给网页 AI */
export interface IChatService {
  registerIpc(): void
  /** 以「用户」身份（系统生成）向某会话发送，并返回 assistant 消息完成后的结果 */
  sendInternal(opts: { conversationId: string; accountId?: string; text: string; tag?: string; relay?: LzRelayInfo; allowTasks?: boolean }): Promise<LzMessage>
  /** assistant 消息完成时回调（TaskService 用来解析任务单） */
  onAssistantDone(cb: (msg: LzMessage) => void): () => void
  /** 在消息里追加一个块（例如 task 卡片） */
  appendBlock(messageId: string, block: LzMessage['blocks'][number]): void
  getMessage(id: string): LzMessage | undefined
  /** 会话当前的执行端选择（用户在输入框选的；派单以它为准） */
  agentTarget?(conversationId: string): AgentTarget
}

/** [agents] 执行器 */
export interface ExecutorRun {
  /** 流式事件 */
  onEvent(cb: (ev: ExecutorEvent) => void): void
  done: Promise<{ ok: boolean; summary: string }>
  cancel(): void
  /** 回应权限请求 */
  respond(permissionId: string, allow: boolean): void
}
export type ExecutorEvent =
  | { type: 'plan'; entries: { content: string; status?: string }[] }
  | { type: 'message'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool'; id: string; title: string; status: 'pending' | 'running' | 'done' | 'error'; detail?: string }
  | { type: 'diff'; path: string; oldText?: string; newText: string }
  | { type: 'permission'; id: string; title: string; options: { id: string; label: string; kind?: string }[] }
  | { type: 'log'; text: string }

export interface IExecutor {
  readonly config: AgentConfig
  status(): AgentStatus
  test(): Promise<AgentStatus>
  run(task: LzTask, prompt: string): ExecutorRun
  dispose(): void
}

export interface IAgentManager {
  list(): AgentConfig[]
  executor(id: string): IExecutor | undefined
  defaultAgent(): AgentConfig | undefined
  registerIpc(): void
}

export interface ITaskService {
  registerIpc(): void
  /** 从 assistant 消息里解析出的任务单入队 */
  enqueue(conversationId: string, messageId: string, envelopes: TaskEnvelope[], agentOverride?: string): LzTask[]
}

export interface ISettings {
  get(): AppSettings
  set(patch: Partial<AppSettings>): AppSettings
  registerIpc(): void
}
