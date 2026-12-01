/**
 * 外发内容闸门（FIXPLAN #37 P0-2，所有平台通用；纯函数）。
 *
 *  1. 敏感话题：发往国内平台（region=cn）的一切内容 —— 用户手打、前言、派单、追发、回传、附件文本与文件名 ——
 *     命中词表一律不发（强制规则，任何开关包括开发开关都不能绕过），由调用方在会话里提示「内容含敏感话题，未发送到 X」。
 *  2. 自动回传去敏（所有平台）：只发 ≤1500 字摘要；去掉代码块 / 文件原文、URL、IP、节点链接、邮箱、密钥样式字符串、
 *     危险命令行；家目录路径缩成 ~。
 *  3. 单条长度上限（平台配置表 maxChars）：用户手打超限拒发；自动消息截断。
 */

export interface SensitiveCategory {
  id: string
  label: string
  re: RegExp
}

/**
 * 默认敏感词表（按类别）。规则尽量写成「话题词」，避免普通技术对话误伤（如单独的「代理」「机场」「节点」不算）。
 * 用户可在 risk-config.json 的 extraSensitive 追加（每条是正则源码或纯文字）。
 */
export const SENSITIVE_CATEGORIES: SensitiveCategory[] = [
  {
    id: 'circumvention',
    label: '翻墙 / 代理节点 / VPN',
    re: /翻墙|科学上网|(?:买|用|找|搭|换|好用的|免费的?)梯子|梯子(?:节点|订阅|软件|工具|推荐|加速)|机场(?:订阅|节点|推荐|测速)|代理(?:节点|服务器|客户端|软件|工具|订阅|协议)|节点(?:订阅|列表|链接|分享)|订阅(?:链接|地址)(?:导入|转换)|优选(?:IP|ip|节点|域名)|\bVPN\b|\bvmess\b|\bvless\b|\btrojan(?:-go)?\b|shadowsocks(?:r)?|\bssr\b|hysteria2?|\btuic\b|wireguard|\bclash(?:\s?(?:verge|meta|for|x|\.meta))?\b|shadowrocket|小火箭|v2ray(?:n|ng|u)?|\bxray\b|sing-?box|quantumult|naiveproxy|psiphon|tor browser|洋葱浏览器|\bGFW\b|防火长城|墙(?:内|外)(?:网站|访问)?|(?:vmess|vless|ss|ssr|trojan|hysteria2?|hy2|tuic|wireguard|socks5?h?|naive\+https):\/\//i
  },
  {
    id: 'politics',
    label: '政治敏感',
    re: /六四(?:事件|运动|屠杀)?|天安门(?:事件|屠杀|广场事件)|八九(?:民运|学潮)|法轮(?:功|大法)|藏独|疆独|台独|港独|达赖喇嘛|习近平|习主席|中共(?:中央|政权|党魁)|共产党(?:下台|倒台|垮台)|推翻(?:政府|政权|共产党|中共)|颠覆国家政权|反共|再教育营|新疆集中营|刘晓波|维权律师|709大抓捕|white paper protest|tiananmen|falun gong|xi jinping|\bCCP\b/i
  },
  {
    id: 'porn',
    label: '色情',
    re: /色情|黄片|黄色(?:网站|视频|小说|图片)|成人(?:网站|视频|影片|内容)|AV女优|\bporn|pornhub|xvideos|onlyfans|裸照|裸聊|约炮|一夜情|性交|做爱|口交|嫖娼|卖淫|招嫖|\bnsfw\b|\bhentai\b/i
  },
  {
    id: 'drugs',
    label: '涉毒',
    re: /毒品|冰毒|海洛因|大麻|可卡因|摇头丸|K粉|吸毒|贩毒|制毒|芬太尼|\bLSD\b|cocaine|heroin|\bmeth(?:amphetamine)?\b|fentanyl|marijuana/i
  },
  {
    id: 'gambling',
    label: '涉赌',
    re: /赌博|赌场|博彩|网赌|赌球|百家乐|六合彩|时时彩|老虎机|下注平台|bet365|\bcasino\b|online gambling/i
  },
  {
    id: 'illegal',
    label: '违法违规',
    re: /自制炸药|制作炸弹|(?:买|卖|出售|购买)枪(?:支)?|洗钱|电信诈骗(?:教程|话术)|黑产|跑分平台/i
  }
]

export interface SensitiveHit {
  category: string
  label: string
}

function extraRegexes(extra?: string[]): RegExp[] {
  const out: RegExp[] = []
  for (const s of extra ?? []) {
    const t = s.trim()
    if (!t) continue
    try {
      out.push(new RegExp(t, 'i'))
    } catch {
      out.push(new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
    }
  }
  return out
}

/** 文字是否含敏感话题；命中返回所有类别（去重） */
export function findSensitive(text: string, extra?: string[]): SensitiveHit[] {
  const t = String(text || '')
  if (!t.trim()) return []
  const hits: SensitiveHit[] = []
  for (const c of SENSITIVE_CATEGORIES) if (c.re.test(t)) hits.push({ category: c.id, label: c.label })
  if (extraRegexes(extra).some((r) => r.test(t))) hits.push({ category: 'custom', label: '自定义敏感词' })
  return hits
}

/** 「内容含敏感话题，未发送到 X」提示文案 */
export function sensitiveNotice(target: string, hits: SensitiveHit[]): string {
  const cats = [...new Set(hits.map((h) => h.label))].join('、')
  return `内容含敏感话题${cats ? `（${cats}）` : ''}，未发送到 ${target}。${target} 是国内平台，荔枝Pro不会把这类内容发给它；如需继续，请改选海外平台的账号再发（荔枝Pro不会自动改发）。`
}

/* ------------------------------------------------------------------ 自动回传去敏 */

export const RELAY_MAX_CHARS = 1500

const NODE_LINK = /\b(?:vmess|vless|ss|ssr|trojan|hysteria2?|hy2|tuic|wireguard|socks5?h?|naive\+https):\/\/\S+/gi
const URL_RE = /\b(?:https?|ftp|wss?|file):\/\/[^\s)\]>'"，。]+/gi
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?::\d{1,5})?\b/g
const IPV6 = /\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
const SECRET_LIKE = /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b|\b(?=[A-Za-z0-9+_-]*\d)(?=[A-Za-z0-9+_-]*[A-Za-z])[A-Za-z0-9+_-]{40,}={0,2}/g
const CRED_KV = /\b(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|密码|口令|令牌|密钥)\s*[:=：]\s*\S+/gi
const DANGER_LINE = /^.*(?:\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|chmod\s+-R\s+777|git\s+push\s+(?:-f|--force)).*$/gim
const FENCE = /```[^\n]*\n[\s\S]*?(?:```|$)/g
const HOME = /\/Users\/[^/\s]+\//g

/** 自动回传 / 自动消息的去敏（所有平台）：去掉文件原文与可识别的敏感串，限长 */
export function sanitizeRelay(text: string, maxChars = RELAY_MAX_CHARS): string {
  let t = String(text || '')
  t = t.replace(PRIVATE_KEY, '（私钥内容已省略）')
  t = t.replace(FENCE, (m) => {
    const n = Math.max(0, m.split('\n').length - 2)
    return `（代码 / 文件内容已省略，${n} 行）`
  })
  t = t.replace(NODE_LINK, '[节点链接已省略]')
  t = t.replace(URL_RE, '[链接已省略]')
  t = t.replace(IPV4, '[IP 已省略]')
  t = t.replace(IPV6, '[IP 已省略]')
  t = t.replace(EMAIL, '[邮箱已省略]')
  t = t.replace(CRED_KV, (_m, k: string) => `${k}：[已省略]`)
  t = t.replace(SECRET_LIKE, '[密钥样式字符串已省略]')
  t = t.replace(DANGER_LINE, '（命令已省略）')
  t = t.replace(HOME, '~/')
  // 连续的省略行合并
  t = t.replace(/(?:（命令已省略）\s*\n){2,}/g, '（命令已省略）\n').replace(/\n{3,}/g, '\n\n')
  if (t.length > maxChars) t = `${t.slice(0, Math.max(0, maxChars - 12))}\n…（已截断）`
  return t
}

/* ------------------------------------------------------------------ 闸门 */

export type SendSource = 'user' | 'route' | 'broadcast' | 'agent' | 'followup' | 'relay' | 'dev'

/** 自动来源：不是用户在输入框明确指定账号发出的 */
export function isAutoSource(s: SendSource): boolean {
  return s !== 'user'
}

export interface GateInput {
  /** 发出的整段文字（含前言、任务码行） */
  text: string
  /** 附件：文件名 + 可读的文本内容（非文本附件只给名字） */
  attachments?: { name: string; text?: string }[]
  source: SendSource
  region: 'cn' | 'global'
  maxChars: number
  /** 平台 / 账号显示名 */
  target: string
  extraSensitive?: string[]
}

export type GateResult =
  | { ok: true; text: string; truncated?: boolean }
  | { ok: false; reason: 'sensitive' | 'too_long'; notice: string; hits?: SensitiveHit[] }

/** 发送前最后一道闸：敏感话题（国内平台，强制）→ 长度 */
export function gateOutbound(g: GateInput): GateResult {
  if (g.region === 'cn') {
    const parts = [g.text, ...(g.attachments ?? []).flatMap((a) => [a.name, a.text ?? ''])]
    const hits = findSensitive(parts.join('\n'), g.extraSensitive)
    if (hits.length) return { ok: false, reason: 'sensitive', notice: sensitiveNotice(g.target, hits), hits }
  }
  const len = Array.from(g.text).length
  if (len > g.maxChars) {
    if (g.source === 'user' || g.source === 'route' || g.source === 'broadcast') {
      return { ok: false, reason: 'too_long', notice: `消息共 ${len} 字，超过 ${g.target} 的单条上限 ${g.maxChars} 字（防风控限制），未发送。请精简或拆成几条再发。` }
    }
    const cut = Array.from(g.text).slice(0, Math.max(0, g.maxChars - 12)).join('')
    return { ok: true, text: `${cut}\n…（已截断）`, truncated: true }
  }
  return { ok: true, text: g.text }
}
