/**
 * 荔枝 · 共享契约（主进程 / preload / 渲染进程 / 页面注入脚本 都以此为准）
 *
 * 对话层核心：LzBlock —— 统一消息结构（= 消息显示引擎的 EngineNode，见 src/engine）。网页 AI 的回复由各平台适配器
 * 从网络流解码成有序的节点；资源（图片 / 文件）下载到本地缓存。L1 没拿到正文时才用 DOM 纯文本兜底。
 */


export type Platform = 'chatgpt' | 'claude' | 'gemini' | 'grok' | 'deepseek'
export const PLATFORMS: readonly Platform[] = ['chatgpt', 'claude', 'gemini', 'grok', 'deepseek']
export const PLATFORM_LABEL: Record<Platform, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  gemini: 'Gemini',
  grok: 'Grok',
  deepseek: 'DeepSeek'
}
export const PLATFORM_HOME: Record<Platform, string> = {
  chatgpt: 'https://chatgpt.com/',
  claude: 'https://claude.ai/new',
  gemini: 'https://gemini.google.com/app',
  grok: 'https://grok.com/',
  deepseek: 'https://chat.deepseek.com/'
}

/* ------------------------------------------------------------------ */
/* 消息块                                                              */
/* ------------------------------------------------------------------ */

/** 还原来源：structured=网络流解码；snapshot=DOM 纯文本兜底；asset=资源；screenshot=旧版截图（Pro 不再产生） */
export type Fidelity = 'structured' | 'snapshot' | 'asset' | 'screenshot'

/** 本地资源引用：url 一律为 lizhi-asset://<sha>.<ext>，由主进程缓存后提供 */
export interface LzAsset {
  url: string
  mime: string
  width?: number
  height?: number
  bytes?: number
  name?: string
  /** 平台原始标识（file-id / asset pointer），用于重新下载 */
  sourceId?: string
  /** 下载中 / 失败时为 pending / error；成功为 ready */
  state?: 'pending' | 'ready' | 'error'
}

export interface LzCitation {
  index?: number
  title: string
  url: string
  snippet?: string
  favicon?: string
  source?: string
}

/** 平台原始结构的可选引用（适配器可填：平台 + 原始字段路径 / 事件类型），只作追溯，不存原始数据 */
export interface RawRef {
  platform: Platform
  /** 原始字段路径，如 content_block[3]、message.content.parts[0] */
  path?: string
  /** 原始事件 / 内容类型，如 tool_use、charts_widget_v2 */
  type?: string
}

/** 所有节点共有的可选字段 */
export interface LzNodeBase {
  raw?: RawRef
}

export type LzBlock = LzNodeBase &
  (
  | { kind: 'markdown'; id: string; text: string; fidelity?: Fidelity }
  | { kind: 'thinking'; id: string; text: string; seconds?: number; title?: string }
  | { kind: 'code'; id: string; lang: string; code: string; filename?: string }
  | { kind: 'image'; id: string; asset: LzAsset; alt?: string; prompt?: string }
  | { kind: 'gallery'; id: string; images: LzAsset[]; alt?: string }
  | { kind: 'file'; id: string; asset: LzAsset }
  | { kind: 'video'; id: string; asset: LzAsset; poster?: LzAsset }
  | { kind: 'audio'; id: string; asset: LzAsset }
  /** 图表：echarts option 或 vega-lite spec；或代码解释器 PNG（走 image） */
  | { kind: 'chart'; id: string; engine: 'echarts' | 'vega-lite'; spec: unknown; title?: string }
  /** 架构图 / 流程图 */
  | { kind: 'diagram'; id: string; engine: 'mermaid' | 'svg' | 'graphviz'; source: string; title?: string }
  /** 可交互产物：Claude Artifacts / ChatGPT Canvas / Gemini Canvas / HTML 演示 */
  | {
      kind: 'artifact'
      id: string
      type: 'html' | 'react' | 'svg' | 'markdown' | 'code' | 'mermaid'
      title?: string
      source: string
      lang?: string
      /** 运行在沙箱 iframe；允许联网与否 */
      allowNetwork?: boolean
    }
  | { kind: 'search'; id: string; query?: string; results: LzCitation[] }
  | { kind: 'citations'; id: string; items: LzCitation[] }
  /** status 'incomplete'：消息已结束但工具没有结果（未完成，原因在 output） */
  | { kind: 'tool'; id: string; name: string; input?: string; output?: string; status?: 'running' | 'done' | 'error' | 'incomplete'; assets?: LzAsset[] }
  /** 旧版 DOM 快照 / 原版镜像（Pro 不再产生，旧会话里只显示一行占位） */
  | { kind: 'snapshot'; id: string; html?: string; css?: string; reason?: string; native?: unknown }
  /**
   * 平台原生组件（按原始数据还原，不转文字）：
   *   chatgpt/genui  data = { source }：正文里的 GenUI 组件段（<box>/<badge>/<Chart> …）
   *   claude/weather data = { input, output }：weather_fetch 的参数与结果
   *   claude/chart   data = chart_display_v0 的参数（style / series / x_axis / y_axis）
   *   gemini/card    data = GeminiCardData：正文 card_content 占位对应的卡片（天气等），载荷为 protobuf 里的卡片 JSON 原样
   *   <任意平台>/app  data = AppWidgetData：沙盒 iframe 组件（如 Gemini mini-app），原网页组件的完整 HTML 文档原样运行
   */
  | { kind: 'widget'; id: string; platform: Platform; widget: string; data: unknown; partial?: boolean }
  /** 旧版元素截图（Pro 不再产生，旧会话按图片显示） */
  | { kind: 'screenshot'; id: string; asset: LzAsset; reason?: string }
  /** 荔枝派单卡片 */
  | { kind: 'task'; id: string; taskId: string }
  | {
      kind: 'error'
      id: string
      message: string
      /** 派单相关的提示（未派单的原因）：对话框里画成白色任务卡样式 */
      dispatch?: boolean
      /** 只是信息提示（如占位符已自动派单），不是错误 */
      info?: boolean
      /**
       * 带操作的派单卡（旧消息没有，按原样渲染）：
       *   ask         —— 由 AI 判断档，AI 在回复末尾反问「要交给本地 Agent 执行吗」：「交给 Agent」/「不用」
       *   must_failed —— 必须派单、自动提醒后仍没派单（或不能自动提醒）：「直接交给 Agent」/「换个 AI 再问」
       *   nudged      —— 信息提示：AI 没有按要求派单，已自动提醒它重新输出任务单
       */
      action?: DispatchCardAction
      /** 卡片标题（不写时按 action 取默认标题） */
      title?: string
      /** 用户点过按钮后的结果（写回消息，按钮据此禁用并显示结果） */
      result?: DispatchCardResult
      /** 用户点了「不用」：卡片收起 */
      dismissed?: boolean
      /**
       * 原网页提示卡（旧消息没有，按原样渲染）：quota = 额度 / 限额已达上限（如 Grok「免费版限额已达上限」）。
       * 有 notice 时画成提示卡：图标 + 粗体标题（title）+ 灰色说明（detail）+ 按钮（link）；message 仍是完整的错误文字（复制 / 悬停用）。
       */
      notice?: 'quota'
      /** 提示卡的说明文字（灰色） */
      detail?: string
      /** 预计恢复时间（ms 时间戳），提示卡里显示 */
      until?: number
      /** 提示卡按钮：打开该账号的原网页（url 为空时打开该消息的原网页线程 / 首页），原网页上的按钮由用户自己点 */
      link?: { label: string; accountId?: string; url?: string; hint?: string }
    }
  )

/** 派单卡的类型（见 error 块 action） */
export type DispatchCardAction = 'ask' | 'must_failed' | 'nudged'

/** 派单卡按钮：confirm = 让 AI 输出任务单；dismiss = 不用；direct = 直接交给 Agent；other = 换个 AI 再问 */
export type DispatchCardChoice = 'confirm' | 'dismiss' | 'direct' | 'other'

export interface DispatchCardResult {
  choice: DispatchCardChoice
  ok: boolean
  /** 显示给用户的结果（已派单给「X」/ 已发送 / 失败原因） */
  text: string
  at: number
}

export type MessageRole = 'user' | 'assistant' | 'system'
export type MessageStatus = 'pending' | 'streaming' | 'done' | 'error' | 'stopped'

export interface LzMessage {
  id: string
  conversationId: string
  role: MessageRole
  /** assistant：哪个网页 AI 账号回复的 */
  accountId?: string
  platform?: Platform
  /** 页面上看到的模型名（原生 · gpt-x） */
  model?: string
  status: MessageStatus
  blocks: LzBlock[]
  /** 用户消息附件 */
  attachments?: LzAsset[]
  createdAt: number
  updatedAt: number
  /** 首 token 延迟 / 总耗时（ms） */
  firstTokenMs?: number
  durationMs?: number
  /** 原网页里的会话链接 */
  nativeUrl?: string
  /**
   * 荔枝内部发出的「执行结果回传」（只有任务批次回传时才写入；用户在输入框发的消息永远没有它）。
   * 界面据此把这条消息显示成任务状态条，而不是用户气泡；发给网页 AI 的原文不变。
   */
  relay?: LzRelayInfo
  /** 用户消息：发给了哪个分组 */
  group?: LzGroupSend
  /** 调度提示，如「已调度至 [ChatGPT · a@b.com] 处理中…」 */
  dispatchNote?: string
  /** 跳过网页 AI 直接派单生成的消息（荔枝自己的派单记录，不是网页 AI 回复） */
  direct?: true
  error?: string
  /**
   * assistant：荔枝实际发给网页 AI 的整段文字（协议 / 任务码提示 / 用户原话 / 回传原文）。
   * 只用于在对话框里去掉网页回显的「用户那一半」，不显示。
   */
  sentText?: string
  /** assistant：网络流（L1）里 AI 自己写的原文，只用于识别任务单，不显示 */
  rawText?: string
  /** assistant：本轮一次性任务码（只有带这个码的任务单才会派发） */
  taskCode?: string
  /** assistant：荔枝本地判定本轮「必须派单 / 直接回答」的原因（类别中文名，如「本机路径」「改本地项目」）；由 AI 判断时没有 */
  intentReason?: string
  /** assistant：本轮派单档位（发了任务码时才有）：must = 必须派单，judge = 由 AI 判断 */
  taskIntent?: 'must' | 'judge'
  /**
   * assistant：这条回复是荔枝自动发出的派单提醒的回复，值为被提醒的那条 assistant 消息 id；
   * nudgeKind：must = 必须派单未派的自动追发，confirm = 用户在派单确认卡上点了「交给 Agent」
   */
  nudgeOf?: string
  nudgeKind?: 'must' | 'confirm'
  /** user：荔枝内部发出的派单提醒（不是用户输入的，对话框里不显示） */
  lizhiNote?: 'nudge' | 'confirm'
  /** assistant：真正发给网页 AI 的时间 / AI 开始生成（首字）的时间 */
  sentAt?: number
  firstTokenAt?: number
}

/**
 * Gemini 卡片（widget = 'card'）的数据：回复正文里 http://googleusercontent.com/card_content/<index> 占位对应的卡片，
 * 数据来自 processSession 回传帧 protobuf 里的 JSON（或正文占位后紧跟的 JSON）。块放在占位原来的位置。
 */
export interface GeminiCardData {
  /** 按 JSON 结构判定：weather（有 current_conditions / hourly_forecasts / daily_forecasts），认不出的为 unknown */
  cardType: 'weather' | 'unknown'
  /** 占位序号（card_content/<index>） */
  index: number
  /** 卡片 JSON 原样（还没拿到时为 undefined，由页面 DOM 复核补齐） */
  payload?: unknown
  /** 卡片标题（载荷的 title，否则地点，否则同一子消息里的短文字字段） */
  title?: string
  /** 地点（天气：forecast_location） */
  location?: string
  sourceUrl?: string
  sourceTitle?: string
  /** 数据更新时间（载荷 update_time 原样） */
  updateTime?: string
  /** 与载荷同在一个 protobuf 子消息里的短文字字段（键为字段号 f<n>），字段含义未确认，原样保留 */
  fields?: Record<string, string>
  /** 天气卡的显示数据（网页天气卡直接显示的那份，已本地化；见 parsers/geminiWeatherView.ts）。旧消息没有 */
  view?: GeminiWeatherView
}

/** Gemini 天气卡小时项：时间、图标、值（公制 / 英制）、降水概率、风向与角度 */
export interface GeminiWeatherViewItem {
  time: string
  icon?: { light: string; dark: string }
  value?: [string, string]
  precip?: string
  dir?: string
  deg?: number
}

/** Gemini 天气卡显示数据（流里 protobuf 原样解出，字段见 parsers/geminiWeatherView.ts） */
export interface GeminiWeatherView {
  location: string
  day: string
  /** 每个标签的当前值（tab：1 温度、2 降水、3 风速） */
  current: { tab: number; value: [string, string]; text: string; icon?: { light: string; dark: string }; note?: string }[]
  summary: { high?: [string, string]; low?: [string, string]; feels?: [string, string]; precip?: string }
  tabs: { id: number; label: string; items: GeminiWeatherViewItem[] }[]
  units: Partial<Record<'temp' | 'precip' | 'wind', { id: number; label: string; aria: string }[]>>
  /** 文案：当日总降雨量、风向、高点、低点、降水、° */
  labels: string[]
  /** 无障碍文案：天气详情、温度单位、降水量单位、风速单位 */
  aria: string[]
  sourceTitle?: string
  sourceUrl?: string
}

/**
 * 沙盒 iframe 组件（widget = 'app'）的数据。前半部分来自网络流里的组件标记（解析器写），
 * 后半部分来自页面上组件 iframe 收到的文档（主进程写）。所有字段可选，旧消息没有这些字段。
 */
export interface AppWidgetData {
  /** 网络流里的组件标记名（TemplateWidget / GenerateWidget …） */
  tag?: string
  /** 模板名（bar_chart …） */
  templateName?: string
  /** 平台的组件占位 id（Gemini：im_…），用来把页面上的组件和这个块对上 */
  placeholderId?: string
  title?: string
  /** 组件类型（GenerateWidget type="inline_visualization"） */
  type?: string
  /** 标记里写的高度（px） */
  height?: number
  /** 标记内的数据：JSON 解析结果，解析不了时为原文 */
  spec?: unknown
  /** 组件完整 HTML 文档（lizhi-asset://<sha>.html），与原网页组件 iframe 里运行的是同一份代码 */
  html?: string
  /** 原网页组件 iframe 的地址（还原相对路径用） */
  frameUrl?: string
  /** 捕获时原网页组件 iframe 的高度（px） */
  frameHeight?: number
  /** 旧版：没拿到文档时的截图（Pro 不再产生，旧会话照常显示） */
  shot?: LzAsset
  /** 定稿后等待超时，没拿到组件文档 */
  missing?: boolean
}

export interface LzRelayInfo {
  kind: 'task-result'
  round: number
  maxRounds: number
  taskIds: string[]
  total: number
  done: number
  failed: number
  /** 参与执行的 Agent 名称（去重，按出现顺序） */
  agents: string[]
}

export interface LzConversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  /** 每个账号在原平台对应的会话 URL（续聊用） */
  nativeThreads: Record<string, string>
  pinned?: boolean
  /** 用户最近一次在输入框选择的执行端（派单以它为准；旧会话没有时按「自动」处理） */
  agent?: AgentTarget
  /** 旧版：整段会话一个「已告知的执行端」（已由 agentAnnouncedBy 取代，只读兼容） */
  agentAnnounced?: string
  /** 旧版：整段会话一个协议轮数（已由 protoAgeBy 取代，只读兼容） */
  protoAge?: number
  /** 每个账号（原网页线程）已确认告知的执行端：accountId → agentKey（与当前选择不同时，下一条发给它的消息附变更说明） */
  agentAnnouncedBy?: Record<string, string>
  /** 每个账号距上次确认发出完整协议已过的轮数（长对话里每 10 轮重发一次） */
  protoAgeBy?: Record<string, number>
}

/* ------------------------------------------------------------------ */
/* 流式增量（页面注入脚本 → 主进程 → 渲染进程）                          */
/* ------------------------------------------------------------------ */

/** 块级增量：upsert 整块（覆盖同 id）/ append 文本（markdown、thinking、code）/ 完成 */
export type LzDelta =
  | { op: 'upsert'; block: LzBlock }
  | { op: 'append'; id: string; text: string }
  | { op: 'remove'; id: string }
  | { op: 'meta'; model?: string; nativeUrl?: string; firstToken?: boolean }

export interface StreamEvent {
  messageId: string
  deltas: LzDelta[]
  status?: MessageStatus
  error?: string
}

/* ------------------------------------------------------------------ */
/* 账号                                                                */
/* ------------------------------------------------------------------ */

/** sleeping = 休眠（为省内存卸载了网页，使用时自动唤醒；不是加载中） */
export type AccountStatus = 'ready' | 'busy' | 'cooldown' | 'needs_login' | 'loading' | 'sleeping' | 'error' | 'disabled'

export interface AccountInfo {
  id: string
  platform: Platform
  label: string
  /** 登录后识别到的账号标识（邮箱 / 用户名） */
  identity?: string
  enabled: boolean
  status: AccountStatus
  statusText?: string
  /** 视图是否正在前台显示（登录 / 查看原网页） */
  visible: boolean
  /** 网页是否常驻（已载入）；false = 休眠，下次用时自动载入 */
  resident?: boolean
  proxy?: string
  /** 出口时区（IANA）；未设置 = 系统值（FIXPLAN #38） */
  timezone?: string
  /** 出口语言（BCP 47，如 en-US）；未设置 = 系统值 */
  locale?: string
  createdAt: number
  cooldownUntil?: number
  /** 档位：hot 显示中 / 回复中；warm 网页活着但已节流摘下；cold 没有网页，只留登录数据（FIXPLAN #34） */
  tier?: 'hot' | 'warm' | 'cold'
  /** 正在唤醒（冷 → 暖 / 热，打开网页中或排队等预热） */
  waking?: boolean
  /** 风控锁（FIXPLAN #37）：ban = 封号 / 禁言 → 已永久停用；hold = 风控挑战 / 验证码 / 限流 → 暂停 24 小时 */
  risk?: AccountRisk
  /**
   * 不参与自动使用（轮询 / 广播 / Agent 派单 / 自动回传 / 追发 / 开发端口）的原因：
   * risk = 出现过风控信号，直到用户点「恢复自动使用」；level = 高风险平台默认不参与（配置表），用户点「恢复自动使用」可放开
   */
  autoOff?: 'risk' | 'level'
  /** 地区（配置表 + 账号标记）：cn = 国内平台（发往它的内容强制做敏感话题拦截） */
  region?: 'cn' | 'global'
  /** 平台风险等级（配置表）：high = 默认不参与自动使用 */
  riskLevel?: 'high' | 'normal'
}

/** 账号风控锁（FIXPLAN #37） */
export interface AccountRisk {
  level: 'ban' | 'hold'
  kind: import('./riskProfile').RiskKind
  reason: string
  /** 识别时间 */
  at: number
  /** 平台给的到期时间（如禁言到期）；ban 到期也不自动恢复 */
  until?: number
  /** hold：暂停到这个时间（24 小时）；期间所有发送（含手动）都先提示用户去原网页处理 */
  holdUntil?: number
  /** 证据（字段名 / 错误码），不含用户数据 */
  evidence?: string
  /** 本地模拟信号（开发验证用） */
  simulated?: boolean
  /** 用户已在横幅上点过「知道了」 */
  ackAt?: number
}

/* ------------------------------------------------------------------ */
/* 执行 Agent                                                          */
/* ------------------------------------------------------------------ */

export type AgentDriver = 'hermes-api' | 'acp'

export interface AgentConfig {
  id: string
  name: string
  driver: AgentDriver
  /** 角色说明：网页 AI 生成任务单时参考 */
  role: string
  enabled: boolean
  isDefault: boolean
  /** hermes-api */
  baseUrl?: string
  hasApiKey?: boolean
  model?: string
  /** acp（DeepSeek Harness 或任意 ACP Agent） */
  command?: string
  args?: string[]
  profile?: string
  cwd?: string
  reasoning?: 'profile' | 'low' | 'medium' | 'high'
  permission?: 'allow_once' | 'allow_always' | 'ask'
  /** 运行 */
  concurrency?: number
  timeoutSec?: number
}

export interface AgentStatus {
  id: string
  /** 线路层是否可用（内部判断用；界面「在线」以 health === 'model_ok' 为准） */
  online: boolean
  text: string
  /**
   * 真连通级别（启动时测一次 + 真实任务被动刷新；可选字段，旧代码不受影响）：
   *   unconfigured 未配置 / 已停用 · checking 检测中 · line 线路通但模型未验证 · model_ok 模型返回正常 · error 失败（见 healthError）
   */
  health?: 'unconfigured' | 'checking' | 'line' | 'model_ok' | 'error'
  /** 最近一次模型验证通过的时间（ms） */
  modelCheckedAt?: number
  /** 最近一次模型探测耗时（ms） */
  latencyMs?: number
  /** 探测 / 任务里看到的模型名 */
  model?: string
  /** 失败原因（health === 'error'，或线路断开时） */
  healthError?: string
}

/* ------------------------------------------------------------------ */
/* 任务                                                                */
/* ------------------------------------------------------------------ */

export type TaskStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled' | 'skipped'

export interface TaskStep {
  id: string
  kind: 'plan' | 'message' | 'tool' | 'log' | 'permission' | 'diff' | 'result'
  title?: string
  text?: string
  status?: 'pending' | 'running' | 'done' | 'error'
  at: number
}

export interface LzTask {
  id: string
  conversationId: string
  /** 产生它的 assistant 消息 */
  messageId: string
  title: string
  goal: string
  steps?: string[]
  acceptance?: string
  agentId: string
  dependsOn?: string[]
  cwd?: string
  status: TaskStatus
  createdAt: number
  startedAt?: number
  endedAt?: number
  log: TaskStep[]
  summary?: string
  /** 回灌给网页 AI 的轮次 */
  round: number
  /** 声明的改动目标（目标锁用） */
  targets?: string[]
  /** 只读任务：不改动任何文件，不占目标锁 */
  readOnly?: boolean
  /** 跳过网页 AI 直接派发：结果不回传网页 AI */
  direct?: boolean
  /** 直接派单时负责拆分任务的规划任务（只读，完成后按它的任务单分派） */
  planner?: { agentIds: string[] }
  /** 任务码编号（本轮任务码-序号，如 7F3K2Q-1）：AI、荔枝、Agent、回传全程用它对应 */
  code?: string
}

/** 网页 AI 输出的任务单（```lizhi-task JSON） */
export interface TaskEnvelope {
  title: string
  goal: string
  steps?: string[]
  agent?: string
  cwd?: string
  acceptance?: string
  depends_on?: string[]
  /** 会改动的目标（文件或目录）；同一目标同一时间只允许一个会改动的任务在执行 */
  targets?: string[]
  /** 只读任务（出方案、想创意、找根因、审查）：不改文件，可与其他任务同时执行 */
  readonly?: boolean
}

/* ------------------------------------------------------------------ */
/* 发送                                                                */
/* ------------------------------------------------------------------ */

/** auto = 自动轮询（按会话在全部账号里轮流）；all = 同时对话（全部可用账号各答一份）；group = 平台组；account = 单个账号 */
export type RouteTarget = { kind: 'auto' } | { kind: 'all' } | { kind: 'account'; accountId: string } | { kind: 'group'; groupId: string }

/** 分组回答方式：轮询回答（按会话挑一个可用成员，按顺序轮换，失败自动替补）/ 同时回答（所有可用成员各答一份） */
export type GroupMode = 'round' | 'all'

/** 左侧网页 AI 平台分组（固定 5 个，id = 平台；存在应用设置里） */
export interface AccountGroup {
  id: string
  name: string
  mode: GroupMode
  collapsed: boolean
  /** 组内顺序（账号 id）；不在里面的账号按创建时间排在后面 */
  members: string[]
}

/** 用户消息上的「发给分组」记录 */
export interface LzGroupSend {
  groupId: string
  name: string
  mode: GroupMode
  /** 被跳过的成员：「平台 · 账号（原因）」 */
  skipped?: string[]
}
/** 多 Agent 并行的分工方式：split = 分工（各做各的，可改动）；same = 同做（同一件事各做一份，只读：方案、创意、找根因、审查） */
export type MultiMode = 'split' | 'same'

/**
 * none = 停止派单；auto = 自动派单；agent = 指定 Agent；
 * multi = 多 Agent 并行：勾选的 Agent 同时在线、同时响应（agentIds 为空 = 全部已启用）。
 * 分工还是同做不在这里选，由网页 AI 或用户在对话里安排决定。
 */
export type AgentTarget = { kind: 'none' } | { kind: 'auto' } | { kind: 'agent'; agentId: string } | { kind: 'multi'; agentIds: string[] }

export interface SendRequest {
  conversationId: string
  text: string
  attachments?: { path: string; name: string; mime: string }[]
  route: RouteTarget
  agent: AgentTarget
  /** 不可用时不切换到其他账号 */
  strict?: boolean
  /** 开关：深度思考 / 联网 / 生图（适配器尽力映射） */
  options?: { deepThink?: boolean; search?: boolean; image?: boolean }
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

export interface AppSettings {
  maxRounds: number
  dangerousCommand: 'allow_once' | 'ask'
  /** 手动常驻上限；0 = 不限（默认：全部启用账号常驻，只在可用内存 < 2 GB 时让空闲超 30 分钟的休眠） */
  maxResident: number
  /** 用户自己设过常驻上限（没设过时按默认「不限」处理） */
  maxResidentCustom?: boolean
  /** 暖账号上限（网页活着但节流摘下）；未设 = 4，0 = 不保留暖账号（FIXPLAN #34） */
  warmLimit?: number
  /** 冷账号登录态 / 额度检查：每 30 分钟轮流短暂唤醒 1 个，检查完立即回冷；未设 = 开 */
  coldCheck?: boolean
  /** 自动派单时跳过网页 AI 直接给 Agent */
  directDispatch: boolean
  /** 开发调试控制端口（127.0.0.1），0 = 关闭；荔枝Pro 默认 17322（旧版荔枝 17321），两个应用可同时开 */
  devPort: number
  /**
   * 开发开关（FIXPLAN #37 P0-4）：允许开发端口 /send、/eval 作用于网页 AI 账号页（默认关）。
   * 也可用环境变量 LIZHI_DEV_ACCOUNTS=1 临时打开。打开后 /send 仍受全部风控 / 敏感内容 / 节奏规则约束。
   */
  devAccountAccess?: boolean
  /** 左侧网页 AI 分组 */
  accountGroups: AccountGroup[]
  /** 界面布局（可选；读不到时用默认宽度） */
  ui?: UiLayoutSettings
}

/** 界面布局偏好：侧栏 / 任务中心展开时的宽度（px，渲染层负责夹紧到合法范围） */
export interface UiLayoutSettings {
  sidebarWidth?: number
  taskCenterWidth?: number
}

export const DEFAULT_SETTINGS: AppSettings = {
  maxRounds: 30,
  dangerousCommand: 'ask',
  maxResident: 0,
  directDispatch: false,
  devPort: 0,
  accountGroups: []
}
