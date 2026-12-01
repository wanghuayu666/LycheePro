/**
 * 防风控配置表（FIXPLAN #37，所有平台通用；纯数据 + 纯函数，主进程与页面注入脚本共用）。
 *
 * 原则：防风控是所有平台都要做的事，机制一律按本表驱动，不写某个平台的专用分支；某平台只是表里的一行。
 *   - region：cn = 国内平台（发往它的内容一律做敏感话题拦截，任何开关都不能绕过）；global = 海外平台。
 *     表里没有的平台 / 未知地区一律按 cn 处理（宁严勿松）；账号可在 accounts.json 里手动标记 region 覆盖。
 *   - riskLevel：high = 高风险平台，默认不参与自动轮询、广播、Agent 派单回路（用户在侧栏点「恢复自动使用」可放开）；
 *     normal = 默认参与。出现过风控信号的任何账号都会自动退出自动使用，直到用户手动恢复（与等级无关）。
 *   - maxChars：单条消息长度上限（含前言）。用户手打超限 → 拒发并提示；自动消息超限 → 截断。
 *   - codes：平台已知的结构化风控错误码（JSON 里 code / biz_code / error_code 等字段），只对本平台生效，避免跨平台误判。
 *   - tokens：结构化风控字符串（错误类型 / 错误码字符串，精确匹配，大小写不敏感），所有平台共用一张表 + 平台补充。
 * 用户可在 userData/lizhi/risk-config.json 里覆盖或补充（见 mergeRiskConfig）。
 */

export type Region = 'cn' | 'global'
export type RiskLevel = 'high' | 'normal'

/** 风控信号类别 */
export type RiskKind = 'banned' | 'muted' | 'challenge' | 'captcha' | 'unsafe_env' | 'rate_limit' | 'blocked'

/** 处置等级：ban = 封号 / 禁言 → 账号永久停用（到期也不自动恢复）；hold = 风控挑战 / 验证码 / 限流 → 停所有自动用途 24 小时 */
export type RiskSeverity = 'ban' | 'hold'

export function severityOf(kind: RiskKind): RiskSeverity {
  return kind === 'banned' || kind === 'muted' ? 'ban' : 'hold'
}

export interface RiskCodeRule {
  code: number | string
  kind: RiskKind
  reason: string
}

/**
 * 「账号自身」的接口与对象路径（FIXPLAN #38 误报修复）：账号级字段（is_deactivated / disabled / banned / is_muted / mute_until …）
 * 只在这里列出的接口（path = 匹配 URL pathname 的正则源码）的这些对象路径（objects，点分键路径，'' = 根对象，
 * '*' = 任意一个键，'**' = 任意多层键）上才算。数组元素一律不算（工作区 / 成员 / GPT / 项目 / 插件列表里的对象不是当前账号）。
 */
export interface SelfEndpointRule {
  path: string
  objects: string[]
}

export interface PlatformRiskProfile {
  region: Region
  riskLevel: RiskLevel
  maxChars: number
  codes: RiskCodeRule[]
  tokens?: Record<string, RiskKind>
  /** 账号自身的接口与对象路径（见 SelfEndpointRule）；没有的平台账号级字段只在错误对象里才算 */
  selfEndpoints?: SelfEndpointRule[]
  /** 平台显示名（提示文案用；没有时用平台 id） */
  label?: string
}

/** 所有平台共用的结构化字符串（错误类型 / 错误码）；精确匹配整个字符串值 */
export const COMMON_RISK_TOKENS: Record<string, RiskKind> = {
  challenge_required: 'challenge',
  captcha_required: 'captcha',
  arkose_required: 'captcha',
  arkose_challenge: 'captcha',
  turnstile_required: 'captcha',
  account_banned: 'banned',
  user_banned: 'banned',
  account_suspended: 'banned',
  user_suspended: 'banned',
  account_deactivated: 'banned',
  account_disabled: 'banned',
  account_terminated: 'banned',
  organization_disabled: 'banned',
  account_muted: 'muted',
  user_muted: 'muted',
  unusual_activity: 'unsafe_env',
  suspicious_activity: 'unsafe_env',
  abnormal_activity: 'unsafe_env',
  bot_detected: 'blocked',
  automated_traffic: 'blocked'
}

/**
 * 平台配置表。DeepSeek 的错误码来自公开资料（WebChat2api account-scheduling.md 等，见 FIXPLAN #37 §3）：
 * code/biz_code 5 + mute_until = 禁言、50006 + end_at = 禁言、40012 = 封禁；40003 INVALID_TOKEN 是掉登录，不是风控（不在表里）。
 * 其它平台多以错误类型字符串 / 文案表达（account_deactivated、"Your account has been disabled" 等），走 tokens 与文案层。
 */
export const DEFAULT_PLATFORM_RISK: Record<string, PlatformRiskProfile> = {
  deepseek: {
    label: 'DeepSeek',
    region: 'cn',
    riskLevel: 'high',
    maxChars: 4000,
    codes: [
      { code: 5, kind: 'muted', reason: '账号被禁言' },
      { code: 50006, kind: 'muted', reason: '账号被禁言' },
      { code: 40012, kind: 'banned', reason: '账号已被封禁' }
    ],
    // users/current 与 chat/status 的 biz_data 就是当前用户自己（#37：chat.mute / mute.mute_until 在这里）
    selfEndpoints: [
      { path: '^/api/v0/users/current$', objects: ['data.biz_data.**', 'biz_data.**'] },
      { path: '^/api/v0/chat/status$', objects: ['data.biz_data.**', 'biz_data.**'] }
    ]
  },
  // ChatGPT：/backend-api/me 根对象是当前用户；accounts/check 只认旧版字典里的 accounts.default.account。
  // 新版 accounts/check 的 accounts 是工作区数组（每项有 is_deactivated，指那个工作区被停用，不是当前账号）→ 数组不算（12-01 15:59 误报根因）
  chatgpt: {
    label: 'ChatGPT',
    region: 'global',
    riskLevel: 'normal',
    maxChars: 20000,
    codes: [],
    selfEndpoints: [
      { path: '^/backend-api/me$', objects: [''] },
      { path: '^/backend-api/accounts/check(?:/[^/]+)?$', objects: ['accounts.default.account'] }
    ]
  },
  claude: { label: 'Claude', region: 'global', riskLevel: 'normal', maxChars: 20000, codes: [], selfEndpoints: [{ path: '^/api/account$', objects: [''] }] },
  gemini: { label: 'Gemini', region: 'global', riskLevel: 'normal', maxChars: 20000, codes: [] },
  grok: { label: 'Grok', region: 'global', riskLevel: 'normal', maxChars: 20000, codes: [] },
  // 预留：将来接入的国内平台（平台类型里还没有它们；接入时这几行即生效）
  kimi: { label: 'Kimi', region: 'cn', riskLevel: 'high', maxChars: 4000, codes: [] },
  qwen: { label: '通义', region: 'cn', riskLevel: 'high', maxChars: 4000, codes: [] },
  doubao: { label: '豆包', region: 'cn', riskLevel: 'high', maxChars: 4000, codes: [] },
  yuanbao: { label: '元宝', region: 'cn', riskLevel: 'high', maxChars: 4000, codes: [] }
}

/** 表里没有的平台：按国内、高风险、4000 字处理（宁严勿松） */
export const UNKNOWN_PLATFORM_RISK: PlatformRiskProfile = { region: 'cn', riskLevel: 'high', maxChars: 4000, codes: [] }

/** 风控挑战 / 限流后停止自动用途的时长 */
export const RISK_HOLD_MS = 24 * 60 * 60_000

/**
 * 永久停用的二次确认窗口（FIXPLAN #38）：封号 / 禁言类信号若不是平台明确的风控错误码，
 * 需要同一账号在这段时间内出现第二个独立信号（另一个接口，或页面文案）才永久停用；否则只记账本 + 提示「疑似」。
 */
export const RISK_CONFIRM_WINDOW_MS = 10 * 60_000

export interface RiskConfig {
  platforms: Record<string, PlatformRiskProfile>
  /** 额外的敏感词（正则源码或纯文字），追加到默认词表 */
  extraSensitive?: string[]
}

export const DEFAULT_RISK_CONFIG: RiskConfig = { platforms: DEFAULT_PLATFORM_RISK }

/**
 * 合并用户覆盖（userData/lizhi/risk-config.json）：只接受合法字段。
 * 国内平台的 region 不能被改成 global（敏感内容规避是强制规则，任何配置 / 开关都不能绕过）；海外平台可以改成 cn。
 */
export function mergeRiskConfig(base: RiskConfig, raw: unknown): RiskConfig {
  const out: RiskConfig = { platforms: { ...base.platforms }, ...(base.extraSensitive ? { extraSensitive: [...base.extraSensitive] } : {}) }
  if (!raw || typeof raw !== 'object') return out
  const r = raw as { platforms?: Record<string, Partial<PlatformRiskProfile>>; extraSensitive?: unknown }
  if (r.platforms && typeof r.platforms === 'object') {
    for (const [k, v] of Object.entries(r.platforms)) {
      if (!/^[a-z0-9_-]{1,32}$/.test(k) || !v || typeof v !== 'object') continue
      const prev = out.platforms[k] ?? UNKNOWN_PLATFORM_RISK
      const next: PlatformRiskProfile = { ...prev, codes: [...prev.codes] }
      // 只能收紧：已知国内平台（含表外未知平台的默认 cn）不能改成 global，除非它原本就不在默认表里且被显式标为 global
      if (v.region === 'cn') next.region = 'cn'
      else if (v.region === 'global' && prev.region !== 'cn') next.region = 'global'
      else if (v.region === 'global' && !(k in DEFAULT_PLATFORM_RISK)) next.region = 'global'
      if (v.riskLevel === 'high' || v.riskLevel === 'normal') next.riskLevel = v.riskLevel
      if (typeof v.maxChars === 'number' && v.maxChars >= 200 && v.maxChars <= 200_000) next.maxChars = Math.floor(v.maxChars)
      if (Array.isArray(v.codes)) {
        for (const c of v.codes) {
          if (c && (typeof c.code === 'number' || typeof c.code === 'string') && isRiskKind(c.kind) && typeof c.reason === 'string') next.codes.push({ code: c.code, kind: c.kind, reason: c.reason.slice(0, 60) })
        }
      }
      if (Array.isArray(v.selfEndpoints)) {
        const add: SelfEndpointRule[] = []
        for (const e of v.selfEndpoints.slice(0, 20)) {
          if (!e || typeof e.path !== 'string' || !Array.isArray(e.objects)) continue
          try {
            new RegExp(e.path)
          } catch {
            continue
          }
          const objects = e.objects.filter((o): o is string => typeof o === 'string' && o.length <= 120).slice(0, 20)
          if (objects.length) add.push({ path: e.path.slice(0, 200), objects })
        }
        next.selfEndpoints = [...(prev.selfEndpoints ?? []), ...add]
      }
      if (v.tokens && typeof v.tokens === 'object') {
        const t: Record<string, RiskKind> = { ...(prev.tokens ?? {}) }
        for (const [tk, kind] of Object.entries(v.tokens)) if (isRiskKind(kind)) t[tk.toLowerCase()] = kind
        next.tokens = t
      }
      out.platforms[k] = next
    }
  }
  if (Array.isArray(r.extraSensitive)) out.extraSensitive = [...(out.extraSensitive ?? []), ...r.extraSensitive.filter((s): s is string => typeof s === 'string' && !!s.trim()).slice(0, 500)]
  return out
}

export function isRiskKind(v: unknown): v is RiskKind {
  return v === 'banned' || v === 'muted' || v === 'challenge' || v === 'captcha' || v === 'unsafe_env' || v === 'rate_limit' || v === 'blocked'
}

export function profileOf(platform: string, cfg: RiskConfig = DEFAULT_RISK_CONFIG): PlatformRiskProfile {
  return cfg.platforms[platform] ?? UNKNOWN_PLATFORM_RISK
}

/**
 * 账号实际地区：平台表说是 cn 就一定是 cn（账号标记不能放宽）；平台表是 global 时账号可手动标成 cn（收紧）；
 * 表外未知平台默认 cn，账号可手动标成 global。
 */
export function regionOf(platform: string, accountRegion?: Region, cfg: RiskConfig = DEFAULT_RISK_CONFIG): Region {
  const known = cfg.platforms[platform]
  if (known?.region === 'cn') return 'cn'
  if (accountRegion === 'cn') return 'cn'
  if (known) return known.region
  return accountRegion === 'global' ? 'global' : 'cn'
}

export function platformLabelOf(platform: string, cfg: RiskConfig = DEFAULT_RISK_CONFIG): string {
  return profileOf(platform, cfg).label ?? platform
}

/* ------------------------------------------------------------------ 浏览器环境与拟人化（FIXPLAN #38，所有平台通用） */

/**
 * 原则（用户 2026-12-01 定）：不做发送限额 / 配额 / 冷静期 / 人为排队；防风控靠「指纹真实一致、账号隔离、操作像人」，
 * 且不增加用户可感知的等待。拟人输入参数见 HUMANIZE（shared/humanize.ts），这里是浏览器环境项。
 */
export interface BrowserEnvProfile {
  /**
   * WebRTC（不走代理时）：default = 与真 Chrome 完全一致（本机地址以 mDNS「xxxx.local」匿名化，不暴露内网 IP；
   * 公网地址本来就是这台机器的真实出口，与请求 IP 一致）。实测（12-01）default_public_interface_only 下一个候选都没有，
   * 与真 Chrome 的「2 个 .local 候选」不一致，反而成了特征，所以直连用 default。
   */
  webrtcPolicy: 'default' | 'default_public_interface_only' | 'default_public_and_private_interfaces' | 'disable_non_proxied_udp'
  /** WebRTC：配了代理的账号禁止不经代理的 UDP（真实 IP 不会经 STUN 泄露，与代理出口一致） */
  webrtcPolicyProxied: 'default' | 'default_public_interface_only' | 'default_public_and_private_interfaces' | 'disable_non_proxied_udp'
  /** 长消息粘贴方式：clipboard = 真人 Cmd+V（用完还原剪贴板）；insertText = 一次可信插入 */
  pasteVia: 'clipboard' | 'insertText'
}

export const BROWSER_ENV: BrowserEnvProfile = {
  webrtcPolicy: 'default',
  webrtcPolicyProxied: 'disable_non_proxied_udp',
  pasteVia: 'clipboard'
}

/** 账号的 WebRTC 策略：配了代理 → 只走代理（真实 IP 不经 STUN 泄露）；直连 → 与真 Chrome 一致 */
export function webrtcPolicyFor(proxied: boolean, env: BrowserEnvProfile = BROWSER_ENV): BrowserEnvProfile['webrtcPolicy'] {
  return proxied ? env.webrtcPolicyProxied : env.webrtcPolicy
}

export { HUMANIZE, type HumanizeProfile } from './humanize'
