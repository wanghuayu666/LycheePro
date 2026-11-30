/**
 * 渲染进程可调用的 API（preload 通过 contextBridge 暴露为 window.lizhi）。
 * 每个方法对应一个 ipcMain.handle 通道：`lz:<group>:<method>`。
 * 事件通过 window.lizhi.on(channel, cb) 订阅，通道名见 LzEvents。
 */
import type {
  AccountInfo,
  AgentConfig,
  AgentStatus,
  AppSettings,
  DispatchCardChoice,
  LzConversation,
  LzMessage,
  LzTask,
  Platform,
  SendRequest,
  StreamEvent
} from './types'

export interface ViewBounds {
  x: number
  y: number
  width: number
  height: number
}

export type AccountNavAction = 'back' | 'forward' | 'reload' | 'home' | 'url'

export interface LizhiApi {
  accounts: {
    list(): Promise<AccountInfo[]>
    add(platform: Platform, label?: string): Promise<AccountInfo>
    remove(id: string): Promise<void>
    setEnabled(id: string, enabled: boolean): Promise<void>
    rename(id: string, label: string): Promise<void>
    reload(id: string): Promise<void>
    /** 在主窗口指定区域显示该账号的原网页（登录 / 查看原网页）；bounds 为 null 时隐藏 */
    show(id: string, bounds: ViewBounds | null): Promise<void>
    setProxy(id: string, proxy: string | null): Promise<void>
    /** 原网页导航：后退 / 前进 / 刷新 / 回首页 / 打开本平台指定地址 */
    nav(id: string, action: AccountNavAction, url?: string): Promise<void>
    /** 用户意图预热（输入框 @ 选中 / 侧栏选中）：冷账号提前打开网页，主进程按账号去抖 300ms */
    prewarm(id: string): Promise<void>
  }
  agents: {
    list(): Promise<AgentConfig[]>
    status(): Promise<AgentStatus[]>
    save(cfg: AgentConfig & { apiKey?: string }): Promise<AgentConfig>
    remove(id: string): Promise<void>
    test(id: string): Promise<AgentStatus>
    /** 读取本机 ~/.hermes/.env 自动填充 */
    detectLocalHermes(): Promise<{ baseUrl?: string; hasKey: boolean } | null>
    detectDsh(): Promise<string | null>
  }
  chat: {
    conversations(): Promise<LzConversation[]>
    create(title?: string): Promise<LzConversation>
    rename(id: string, title: string): Promise<void>
    remove(id: string): Promise<void>
    messages(conversationId: string): Promise<LzMessage[]>
    send(req: SendRequest): Promise<{ userMessageId: string; assistantMessageId: string }>
    stop(messageId: string): Promise<void>
    regenerate(messageId: string): Promise<void>
    /** 把文件拷贝进荔枝缓存，返回可发送的附件 */
    pickFiles(): Promise<{ path: string; name: string; mime: string }[]>
  }
  tasks: {
    list(conversationId?: string): Promise<LzTask[]>
    cancel(taskId: string): Promise<void>
    retry(taskId: string): Promise<void>
    approve(taskId: string, stepId: string, allow: boolean): Promise<void>
    stopAll(): Promise<void>
    /** 任务单把任务码写成了占位符时，用户确认后按本轮任务码派单（仍受一次性任务码、停止派单、最大轮次约束） */
    forceDispatch(messageId: string): Promise<{ ok: boolean; count?: number; error?: string }>
    /**
     * 派单卡按钮（块 kind 'error' + action）：confirm = 让同一个 AI 直接输出任务单；dismiss = 不用；
     * direct = 跳过网页 AI 把用户原话派给所选执行 Agent；other = 把用户原话发给另一个网页 AI。结果同时写回块的 result。
     */
    cardAction(messageId: string, blockId: string, choice: DispatchCardChoice): Promise<{ ok: boolean; text: string; count?: number }>
  }
  settings: {
    get(): Promise<AppSettings>
    set(patch: Partial<AppSettings>): Promise<AppSettings>
  }
  app: {
    openExternal(url: string): Promise<void>
    revealPath(path: string): Promise<void>
    saveAsset(url: string): Promise<string | null>
    version(): Promise<string>
    /** 把 HTML 写到临时文件并用系统浏览器打开 */
    openHtml(html: string, name?: string): Promise<void>
  }
  on<K extends keyof LzEvents>(channel: K, cb: (payload: LzEvents[K]) => void): () => void
}

export interface LzEvents {
  'accounts:changed': AccountInfo[]
  'agents:changed': AgentStatus[]
  'chat:stream': StreamEvent
  'chat:message': LzMessage
  'chat:conversations': LzConversation[]
  'tasks:changed': LzTask
  'settings:changed': AppSettings
}

export const IPC_PREFIX = 'lz'
export const ipcChannel = (group: string, method: string) => `${IPC_PREFIX}:${group}:${method}`
export const eventChannel = (name: keyof LzEvents) => `${IPC_PREFIX}:evt:${name}`
