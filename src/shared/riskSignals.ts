/**
 * 风控信号识别：结构化（JSON 字段 / 错误码）+ 文案（中英日）两层（FIXPLAN #37 P0-1，所有平台通用；纯函数）。
 * 页面注入脚本（net.ts / signals.ts）与 vitest 共用。
 *
 * 文案层只用于「页面自己的提示」（提示条、对话框、错误响应里的 message 字段），不扫对话正文；
 * 封号 / 禁言文案要求是「已经发生」的陈述（已被 / has been / 因违反），条件句、提醒句（如果… / 请勿… / may be…）不算。
 */
import { COMMON_RISK_TOKENS, profileOf, type RiskConfig, type RiskKind, DEFAULT_RISK_CONFIG } from './riskProfile'

export interface RiskHit {
  kind: RiskKind
  /** 给用户看的中文原因 */
  reason: string
  /** 平台给的到期时间（ms），如禁言到期；没有为 undefined */
  until?: number
  /** 证据（字段名 / 错误码，不含用户数据），便于复盘 */
  evidence?: string
  /**
   * 平台明确的风控错误码 / 本平台补充的风控字符串命中（FIXPLAN #38）：可直接永久停用。
   * 其余封号 / 禁言类信号需同一账号 10 分钟内第二个独立信号确认，否则只记「疑似」。
   */
  definitive?: boolean
}

/* ------------------------------------------------------------------ 文案层 */

const RULES: { kind: RiskKind; re: RegExp; reason: string; assert?: boolean }[] = [
  // 禁言（陈述句）
  {
    kind: 'muted',
    re: /已被禁言|禁言(?:至|到|中|期间|将于|时长)|(?:账号|账户|您)(?:目前|当前)?(?:处于|正在)?禁言|you(?:'ve| have) been muted|(?:account|you) (?:is|are|has been) (?:temporarily )?muted|muted until|発言(?:が|を)?(?:制限|停止)されて/i,
    reason: '账号被禁言',
    assert: true
  },
  // 封号 / 停用 / 违反使用规范（陈述句）
  {
    kind: 'banned',
    re: /(?:账号|账户|帐号)(?:已|已经)?(?:被)?(?:永久)?(?:封禁|封停|冻结|停用|注销|限制使用)|(?:已被|已经被)(?:永久)?(?:封禁|封号|封停|停用|冻结)|(?:因|由于|涉嫌|存在)违反(?:了)?(?:《)?(?:用户|使用|服务)?(?:协议|规范|条款|政策|规则)|your account (?:has been|was|is) (?:permanently |temporarily )?(?:disabled|suspended|banned|deactivated|terminated|locked|restricted)|(?:this|the) account (?:has been|was|is) (?:permanently |temporarily )?(?:disabled|suspended|banned|deactivated|terminated)|account (?:suspended|banned|deactivated|terminated)\b|(?:due to|because of|for) (?:a )?(?:violation|violating|violations) (?:of )?(?:our |the )?(?:terms|usage polic|acceptable use|community guidelines)|利用規約(?:に|への)?違反|アカウント(?:が|は)?(?:停止|凍結|無効化|利用停止|一時停止)され/i,
    reason: '账号已被封禁 / 停用',
    assert: true
  },
  { kind: 'unsafe_env', re: /(?:当前|运行|浏览器|设备)?环境(?:存在)?(?:不安全|异常|风险)|设备(?:存在)?(?:异常|风险)|unsafe (?:browser |environment)|insecure (?:browser|environment)/i, reason: '网页提示运行环境不安全' },
  { kind: 'unsafe_env', re: /异常(?:访问|请求|行为|流量|活动)|(?:访问|请求|行为|流量)异常|账号(?:存在)?(?:安全)?(?:风险|异常)|unusual (?:activity|traffic)|suspicious (?:activity|traffic|behavio)|不審なアクティビティ|異常なトラフィック/i, reason: '网页提示检测到异常访问' },
  { kind: 'rate_limit', re: /(?:请求|操作|访问|发送|提问)(?:过于|太过|太)频繁|频繁(?:请求|操作|访问)|too many requests|リクエストが多すぎ/i, reason: '网页提示请求过于频繁' },
  { kind: 'captcha', re: /安全验证|人机验证|验证您?是(?:否为)?(?:真人|人类)|请完成(?:安全|人机)?验证|拖动滑块|滑块验证|verify (?:that )?you(?:'re| are) (?:a )?human|are you a robot|complete the security check|captcha|ロボットではない/i, reason: '网页要求完成人机验证' },
  { kind: 'blocked', re: /automated (?:queries|requests|traffic)|bot (?:activity )?detected|自动化(?:程序|工具|脚本)|机器人(?:行为|访问)/i, reason: '网页拦截了自动化访问' }
]

/** 条件 / 提醒语气：出现在命中位置前 24 字以内时，封号 / 禁言文案不算（「如果违反…将被封禁」「请勿…否则账号会被停用」） */
const HYPOTHETICAL = /(?:如果|若|如若|假如|一旦|否则|请勿|不得|禁止|切勿|不要|避免|可能(?:会)?|将(?:会)?|会被|以免|防止|if |may |might |could |will |would |to avoid|do not|don't|never |prevent|もし|場合)/i

function hypotheticalBefore(t: string, index: number): boolean {
  const before = t.slice(Math.max(0, index - 24), index)
  return HYPOTHETICAL.test(before)
}

/** 一段提示文字是否是风控提示；命中返回类别与原因 */
export function classifyRiskText(text: string): RiskHit | null {
  const t = String(text || '').slice(0, 4000)
  if (!t.trim()) return null
  for (const r of RULES) {
    const m = r.re.exec(t)
    if (!m) continue
    if (r.assert && hypotheticalBefore(t, m.index)) continue
    return { kind: r.kind, reason: r.reason }
  }
  return null
}

/* ------------------------------------------------------------------ 结构化层 */

/** 到期时间字段（秒或毫秒时间戳，或 ISO 字符串） */
const UNTIL_KEYS = new Set(['mute_until', 'muteuntil', 'muted_until', 'muteduntil', 'ban_until', 'banuntil', 'banned_until', 'suspended_until', 'end_at', 'endat'])
/**
 * 账号级布尔标志（true 才算）。FIXPLAN #38 误报修复：这些字段只在两种位置生效——
 *  ① 本平台「账号自身」接口的自身对象路径上（配置表 selfEndpoints）；② 错误对象里（error / errors / 非 0 错误码 / HTTP ≥400）。
 * 其它对象、任何数组元素里（工作区 / 成员 / GPT / 项目 / 插件 / 模型列表）一律不算：那是别的对象的状态，不是当前账号。
 */
const MUTE_FLAGS = new Set(['account_muted', 'user_muted', 'chat_muted', 'is_muted', 'ismuted', 'muted'])
const BAN_FLAGS = new Set([
  'account_banned',
  'user_banned',
  'account_suspended',
  'user_suspended',
  'account_deactivated',
  'account_disabled',
  'is_banned',
  'isbanned',
  'is_suspended',
  'issuspended',
  'is_deactivated',
  'isdeactivated',
  'is_disabled',
  'isdisabled',
  'banned',
  'suspended',
  'deactivated',
  'disabled'
])
/** 裸名（muted / disabled …）太通用（播放器静音、功能开关），错误对象里也不认，只在账号自身对象上认 */
const BARE_FLAGS = new Set(['muted', 'banned', 'suspended', 'deactivated', 'disabled'])
/** 结构化字符串只在这些字段里、或错误对象里才认（避免功能开关 / 配置名误判） */
const TOKEN_KEYS = new Set(['code', 'type', 'error', 'reason', 'status', 'error_code', 'errorcode', 'biz_code', 'msg', 'message', 'detail', 'error_type', 'kind'])
/** 错误码字段 */
const CODE_KEYS = new Set(['code', 'biz_code', 'bizcode', 'error_code', 'errorcode', 'errcode', 'err_code', 'status_code'])
/** 可能放错误文案的字段 */
const MSG_KEYS = new Set(['message', 'msg', 'biz_msg', 'detail', 'error', 'error_message', 'errormessage', 'reason', 'description', 'error_description', 'errmsg'])

function toMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : Math.round(v)
  if (typeof v === 'string' && v.trim()) {
    if (/^\d{9,13}$/.test(v.trim())) return toMs(Number(v.trim()))
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return undefined
}

/** 对象看起来是错误响应：有 error 字段、非 0 错误码、type/status 为 error 等 */
function errorish(o: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(o)) {
    const lk = k.toLowerCase()
    if (lk === 'error' || lk === 'errors' || lk === 'error_code' || lk === 'errorcode') return v !== null && v !== undefined && v !== false && v !== ''
    if (CODE_KEYS.has(lk) && v !== 0 && v !== '0' && v !== null && v !== 200 && v !== '200' && v !== 'ok' && v !== 'OK') return true
    if ((lk === 'type' || lk === 'status') && typeof v === 'string' && /^(error|failed|fail|denied|forbidden)$/i.test(v)) return true
  }
  return false
}

/** URL 的 pathname（解析失败时去掉查询串） */
function pathnameOf(url: string | undefined): string {
  const u = String(url || '')
  if (!u) return ''
  try {
    return new URL(u, 'https://x.invalid/').pathname
  } catch {
    return u.split(/[?#]/)[0] || ''
  }
}

/**
 * 接口键（只含路径，不含主机、查询串；路径里像 ID 的段换成 :id），用于账本 / 日志与「独立信号」判断。
 * 不含任何用户数据。
 */
export function endpointKey(url: string | undefined): string {
  const p = pathnameOf(url)
  if (!p) return ''
  return p
    .split('/')
    .map((seg) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg) || /^\d{4,}$/.test(seg) || /^[0-9a-f]{16,}$/i.test(seg) || (/^[A-Za-z0-9_-]{24,}$/.test(seg) && /\d/.test(seg))
        ? ':id'
        : seg
    )
    .join('/')
    .slice(0, 160)
}

/** 点分路径模式匹配：'' = 根；'*' = 任意一个键；'**' = 任意多层（含 0 层） */
export function matchObjectPath(pattern: string, path: readonly string[]): boolean {
  const pat = pattern === '' ? [] : pattern.split('.')
  const go = (i: number, j: number): boolean => {
    if (i === pat.length) return j === path.length
    const p = pat[i]!
    if (p === '**') {
      for (let k = j; k <= path.length; k++) if (go(i + 1, k)) return true
      return false
    }
    if (j >= path.length) return false
    return (p === '*' || p.toLowerCase() === path[j]!.toLowerCase()) && go(i + 1, j + 1)
  }
  return go(0, 0)
}

/** 这条响应在本平台配置里属于「账号自身」接口时，返回它允许的对象路径模式；否则空 */
function selfObjectsFor(prof: { selfEndpoints?: { path: string; objects: string[] }[] }, url: string | undefined): string[] {
  const p = pathnameOf(url)
  if (!p || !prof.selfEndpoints?.length) return []
  const out: string[] = []
  for (const e of prof.selfEndpoints) {
    try {
      if (new RegExp(e.path).test(p)) out.push(...e.objects)
    } catch {
      /* 配置里的坏正则：跳过 */
    }
  }
  return out
}

export interface JsonScanOpts {
  platform: string
  /** HTTP 状态码（≥400 时任何层级的 message 都按错误文案看） */
  status?: number
  /** 响应的 URL（判断是不是「账号自身」接口；没有时账号级字段只在错误对象里算） */
  url?: string
  now?: number
  cfg?: RiskConfig
}

/**
 * 解析一段 JSON 响应里的风控字段（任意状态码，含 200）。只看结构，不看对话正文：
 *  - 本平台错误码表（code / biz_code …）→ 对应类别，definitive（平台明确的风控码，可直接处置）；
 *  - 账号级标志（is_deactivated / is_muted / account_banned …）为 true、到期字段（mute_until …）是未来时间：
 *    只在「账号自身」接口的自身对象路径上，或错误对象里才算（FIXPLAN #38）；
 *  - 结构化字符串（challenge_required / account_deactivated …，精确匹配整个值）→ 对应类别（本平台补充表里的为 definitive）；
 *  - 错误对象里的 message / msg / detail（≤600 字）→ 文案层。
 * 数组元素（不在错误对象下的）里的任何字段都不算：列表里是别的对象（工作区 / 成员 / GPT / 项目 / 插件）。
 * 遍历最多 6 层、2000 个节点；数组只看前 20 项。
 */
export function classifyRiskJson(json: unknown, opts: JsonScanOpts): RiskHit | null {
  const cfg = opts.cfg ?? DEFAULT_RISK_CONFIG
  const prof = profileOf(opts.platform, cfg)
  const now = opts.now ?? Date.now()
  const platTokens = prof.tokens ?? {}
  const tokens: Record<string, RiskKind> = { ...COMMON_RISK_TOKENS, ...platTokens }
  const codeMap = new Map<string, { kind: RiskKind; reason: string }>()
  for (const c of prof.codes) codeMap.set(String(c.code), { kind: c.kind, reason: c.reason })
  const selfPatterns = selfObjectsFor(prof, opts.url)
  const isSelf = (path: readonly string[] | null): boolean => !!path && selfPatterns.some((p) => matchObjectPath(p, path))
  let nodes = 0
  let best: RiskHit | null = null
  const rank = (k: RiskKind): number => (k === 'banned' ? 3 : k === 'muted' ? 2 : 1)
  const take = (h: RiskHit): void => {
    if (!best) {
      best = h
      return
    }
    const a = rank(h.kind)
    const b = rank(best.kind)
    if (a > b) best = h
    else if (a === b) {
      const cur: RiskHit = best
      if (h.definitive && !cur.definitive) best = { ...h, ...(h.until || !cur.until ? {} : { until: cur.until }) }
      else if (h.until && !cur.until) best = cur.definitive && !h.definitive ? { ...cur, until: h.until, evidence: `${cur.evidence ?? ''} ${h.evidence ?? ''}`.trim() } : h
    }
  }

  /** path：从根到这个对象的键路径；经过数组后为 null（数组元素不可能是「账号自身」对象） */
  const visit = (v: unknown, depth: number, parentErr: boolean, path: string[] | null, inArray: boolean): void => {
    if (nodes++ > 2000 || depth > 6 || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 20)) visit(x, depth + 1, parentErr, null, true)
      return
    }
    const o = v as Record<string, unknown>
    // 数组元素：只有挂在错误对象下（errors: [...]）才看，否则只是列表里的别的对象
    const err = parentErr || (!inArray && errorish(o))
    const active = !inArray || parentErr
    const self = !inArray && isSelf(path)
    if (active) {
      let until: number | undefined
      let untilKey = ''
      let codeHit: { kind: RiskKind; reason: string; key: string; code: string } | undefined
      for (const [k, val] of Object.entries(o)) {
        const lk = k.toLowerCase()
        const flagOk = self || (err && !BARE_FLAGS.has(lk))
        if (UNTIL_KEYS.has(lk)) {
          const ms = toMs(val)
          // end_at 很通用（活动结束时间等），只在错误对象里或有本平台风控码时才算；其它到期字段只在自身对象或错误对象里算
          if (ms && ms > now && (lk === 'end_at' || lk === 'endat' ? err : self || err)) {
            until = ms
            untilKey = k
          }
        } else if (val === true && MUTE_FLAGS.has(lk) && flagOk) take({ kind: 'muted', reason: '账号被禁言', evidence: `${k}=true` })
        else if (val === true && BAN_FLAGS.has(lk) && flagOk) take({ kind: 'banned', reason: '账号已被封禁 / 停用', evidence: `${k}=true` })
        else if (CODE_KEYS.has(lk) && (typeof val === 'number' || typeof val === 'string') && depth <= 4) {
          const c = codeMap.get(String(val))
          if (c) codeHit = { ...c, key: k, code: String(val) }
        }
        if (typeof val === 'string' && val.length <= 64 && /^[A-Za-z_]+$/.test(val) && (err || TOKEN_KEYS.has(lk))) {
          const low = val.toLowerCase()
          const tk = tokens[low]
          if (tk) take({ kind: tk, reason: tokenReason(tk), evidence: `${k}=${val}`, ...(low in platTokens ? { definitive: true } : {}) })
        }
        if (err && MSG_KEYS.has(lk) && typeof val === 'string' && val.length <= 600) {
          const h = classifyRiskText(val)
          if (h) take({ ...h, evidence: `${k}（文案）` })
        }
      }
      if (codeHit) take({ kind: codeHit.kind, reason: codeHit.reason, ...(until ? { until } : {}), evidence: `${codeHit.key}=${codeHit.code}${until ? ` ${untilKey}` : ''}`, definitive: true })
      else if (until && untilKey && !/^end_?at$/i.test(untilKey)) take({ kind: 'muted', reason: '账号被禁言', until, evidence: untilKey })
      else if (until && err) take({ kind: 'muted', reason: '账号被限制使用', until, evidence: untilKey })
    }
    for (const [k, val] of Object.entries(o)) {
      if (val && typeof val === 'object') {
        const childErr = err || (active && (MSG_KEYS.has(k.toLowerCase()) || /^(error|errors)$/i.test(k)))
        visit(val, depth + 1, childErr, path ? [...path, k] : null, inArray && !childErr)
      }
    }
  }
  visit(json, 0, (opts.status ?? 200) >= 400, [], false)
  const hit = best as RiskHit | null
  if (hit && hit.until && hit.kind === 'muted') hit.reason = `${hit.reason}（至 ${fmtUntil(hit.until)}）`
  return hit
}

function tokenReason(k: RiskKind): string {
  switch (k) {
    case 'banned':
      return '账号已被封禁 / 停用'
    case 'muted':
      return '账号被禁言'
    case 'challenge':
      return '平台要求风控挑战（CHALLENGE_REQUIRED）'
    case 'captcha':
      return '网页要求完成人机验证'
    case 'unsafe_env':
      return '平台提示检测到异常活动'
    case 'rate_limit':
      return '平台提示请求过于频繁'
    default:
      return '平台拦截了自动化访问'
  }
}

/** 到期时间显示（本地时间 YYYY-MM-DD HH:mm） */
export function fmtUntil(ms: number): string {
  const d = new Date(ms)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 一段响应文本里的风控信号：整体是 JSON 就按 JSON 看；否则按 SSE / NDJSON 逐行（data: {...}）看前 40 行。
 * 非 JSON 的纯文本只在 HTTP ≥400 时看文案。
 */
export function classifyRiskBody(text: string, opts: JsonScanOpts): RiskHit | null {
  const t = String(text || '').slice(0, 65536)
  const s = t.trim()
  if (!s) return null
  if (s[0] === '{' || s[0] === '[') {
    try {
      return classifyRiskJson(JSON.parse(s), opts)
    } catch {
      /* 不是完整 JSON：按行看 */
    }
  }
  let hit: RiskHit | null = null
  let n = 0
  for (const raw of s.split('\n')) {
    if (++n > 40) break
    const line = raw.replace(/^data:\s*/, '').trim()
    if (!line || (line[0] !== '{' && line[0] !== '[')) continue
    try {
      const h = classifyRiskJson(JSON.parse(line), opts)
      if (h && (!hit || h.kind === 'banned' || (h.kind === 'muted' && hit.kind !== 'banned'))) hit = h
    } catch {
      /* 半行 */
    }
  }
  if (!hit && (opts.status ?? 200) >= 400 && !/^[{[]/.test(s)) hit = classifyRiskText(s.slice(0, 4000))
  return hit
}
