import { describe, expect, it } from 'vitest'
import { classifyRiskBody, classifyRiskJson, classifyRiskText, endpointKey, matchObjectPath } from './riskSignals'
import { DEFAULT_RISK_CONFIG, mergeRiskConfig, regionOf, severityOf } from './riskProfile'

const NOW = Date.parse('2026-12-01T14:00:00+08:00')
const MUTE_UNTIL_S = 1796634669 // 2026-12-07 17:11:09 CST

describe('结构化风控：HTTP 200 + JSON 也要识别（所有平台）', () => {
  it('DeepSeek chat/status 200：mute.mute_until 是未来时间 → 禁言，带到期', () => {
    const h = classifyRiskJson({ code: 0, data: { biz_code: 0, biz_data: { mute: { mute_until: MUTE_UNTIL_S, msg: null } } } }, { platform: 'deepseek', status: 200, url: 'https://chat.deepseek.com/api/v0/chat/status', now: NOW })
    expect(h?.kind).toBe('muted')
    expect(h?.until).toBe(MUTE_UNTIL_S * 1000)
    expect(h?.reason).toContain('至 2026-12-07')
    expect(severityOf(h!.kind)).toBe('ban')
    // 没有平台错误码：不是决定性信号（需第二个独立信号确认才永久停用）
    expect(h?.definitive).toBeFalsy()
  })
  it('DeepSeek users/current：biz_data.chat.is_muted / mute_until（自身接口）→ 禁言；同样结构在别的接口不算', () => {
    const body = { code: 0, data: { biz_code: 0, biz_data: { id: 'u', chat: { is_muted: true, mute_until: MUTE_UNTIL_S } } } }
    expect(classifyRiskJson(body, { platform: 'deepseek', url: 'https://chat.deepseek.com/api/v0/users/current', now: NOW })?.kind).toBe('muted')
    expect(classifyRiskJson(body, { platform: 'deepseek', url: 'https://chat.deepseek.com/api/v0/chat_session/fetch_page', now: NOW })).toBeNull()
  })
  it('DeepSeek 对话流 code=5 + mute_until → 禁言', () => {
    const body = 'data: {"code":5,"msg":"","data":{"mute_until":1796634669}}\n\n'
    const h = classifyRiskBody(body, { platform: 'deepseek', status: 200, now: NOW })
    expect(h?.kind).toBe('muted')
    expect(h?.until).toBe(MUTE_UNTIL_S * 1000)
    // 平台错误码 5 → 决定性
    expect(h?.definitive).toBe(true)
  })
  it('DeepSeek 50006 + end_at → 禁言；40012 → 封禁', () => {
    expect(classifyRiskJson({ code: 50006, msg: 'x', data: { end_at: MUTE_UNTIL_S } }, { platform: 'deepseek', now: NOW })?.kind).toBe('muted')
    expect(classifyRiskJson({ code: 40012, msg: '' }, { platform: 'deepseek', now: NOW })?.kind).toBe('banned')
  })
  it('DeepSeek users/current chat.mute 为 null → 不算；40003 INVALID_TOKEN 是掉登录不是风控', () => {
    expect(classifyRiskJson({ code: 0, data: { biz_data: { chat: { mute: null } } } }, { platform: 'deepseek', now: NOW })).toBeNull()
    expect(classifyRiskJson({ code: 40003, msg: 'INVALID_TOKEN', data: null }, { platform: 'deepseek', status: 200, now: NOW })).toBeNull()
  })
  it('CHALLENGE_REQUIRED（任意平台）→ 风控挑战（hold）', () => {
    const h = classifyRiskJson({ code: 40301, msg: 'CHALLENGE_REQUIRED', data: null }, { platform: 'deepseek', now: NOW })
    expect(h?.kind).toBe('challenge')
    expect(severityOf('challenge')).toBe('hold')
    expect(classifyRiskJson({ error: { type: 'challenge_required' } }, { platform: 'claude', now: NOW })?.kind).toBe('challenge')
  })
  it('ChatGPT：account_deactivated / "Your account has been disabled"', () => {
    expect(classifyRiskJson({ detail: { code: 'account_deactivated', message: 'You do not have an account because it has been deleted or deactivated.' } }, { platform: 'chatgpt', status: 401, now: NOW })?.kind).toBe('banned')
    expect(classifyRiskBody('{"error":{"message":"Your account has been disabled for violating our usage policies."}}', { platform: 'chatgpt', status: 403, now: NOW })?.kind).toBe('banned')
  })
  it('Claude：permission_error "Your account has been disabled" / organization_disabled', () => {
    expect(classifyRiskJson({ type: 'error', error: { type: 'permission_error', message: 'Your account has been disabled. Please contact support.' } }, { platform: 'claude', status: 403, now: NOW })?.kind).toBe('banned')
    expect(classifyRiskJson({ type: 'error', error: { type: 'organization_disabled', message: 'x' } }, { platform: 'claude', status: 403, now: NOW })?.kind).toBe('banned')
  })
  it('Gemini / Grok：unusual activity、rate limit 文案（错误对象里）', () => {
    expect(classifyRiskJson({ error: { code: 429, message: 'Too many requests', status: 'RESOURCE_EXHAUSTED' } }, { platform: 'gemini', status: 429, now: NOW })?.kind).toBe('rate_limit')
    expect(classifyRiskJson({ error: { code: 7, message: 'We detected unusual activity from your account.' } }, { platform: 'grok', status: 200, now: NOW })?.kind).toBe('unsafe_env')
  })
  it('结构化标志 is_muted / account_suspended：只在自身接口对象或错误对象里、且为 true 才算', () => {
    const me = 'https://claude.ai/api/account'
    expect(classifyRiskJson({ uuid: 'x', is_muted: true }, { platform: 'claude', url: me, now: NOW })?.kind).toBe('muted')
    expect(classifyRiskJson({ uuid: 'x', is_disabled: true }, { platform: 'claude', url: me, now: NOW })?.kind).toBe('banned')
    expect(classifyRiskJson({ error: { account_suspended: true } }, { platform: 'gemini', status: 403, now: NOW })?.kind).toBe('banned')
    expect(classifyRiskJson({ uuid: 'x', is_muted: false, account_suspended: false }, { platform: 'claude', url: me, now: NOW })).toBeNull()
    // 不在自身接口：普通对象里的同名字段不算（#37 时 user / account 父键也算，已收紧）
    expect(classifyRiskJson({ user: { is_muted: true } }, { platform: 'claude', now: NOW })).toBeNull()
    expect(classifyRiskJson({ user: { account_suspended: true } }, { platform: 'gemini', now: NOW })).toBeNull()
    // 错误对象里裸名 disabled / banned 也不算（太通用）
    expect(classifyRiskJson({ error: { disabled: true, message: 'x' } }, { platform: 'claude', status: 400, now: NOW })).toBeNull()
  })
  it('ChatGPT /backend-api/me 根对象、accounts/check 旧版 accounts.default.account → 自身对象', () => {
    expect(classifyRiskJson({ object: 'user', id: 'user-x', is_deactivated: true }, { platform: 'chatgpt', url: 'https://chatgpt.com/backend-api/me', now: NOW })?.kind).toBe('banned')
    const dict = { accounts: { default: { account: { structure: 'personal', is_deactivated: true } } }, account_ordering: ['a'] }
    expect(classifyRiskJson(dict, { platform: 'chatgpt', url: 'https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27?timezone_offset_min=-480', now: NOW })?.kind).toBe('banned')
    // 结构化命中但不是平台码：非决定性
    expect(classifyRiskJson(dict, { platform: 'chatgpt', url: 'https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27', now: NOW })?.definitive).toBeFalsy()
  })
})

describe('结构化风控：误判反例', () => {
  it.each([
    // 普通业务 JSON
    [{ code: 0, data: { messages: [{ text: '你的账号已被封禁了吗？我在写小说' }] } }, 'deepseek'],
    // 正文里出现风控词（不是错误对象）
    [{ message: { content: { parts: ['Your account has been suspended — 这是我小说里的台词'] } } }, 'chatgpt'],
    // 视频静音、功能开关、配置名
    [{ player: { muted: true, is_muted: true }, feature: { suspended: true, banned: true, is_banned: true } }, 'gemini'],
    [{ gates: { name: 'account_banned_banner' }, flags: { experiment: 'challenge_required' } }, 'chatgpt'],
    // 活动结束时间 end_at（非错误对象）
    [{ code: 0, data: { promo: { end_at: MUTE_UNTIL_S } } }, 'deepseek'],
    // 过去的 mute_until
    [{ mute: { mute_until: 1700000000 } }, 'deepseek'],
    // 别的平台出现 DeepSeek 的码 5：不跨平台套用
    [{ code: 5, msg: 'ok' }, 'claude'],
    // 普通错误
    [{ error: { message: 'Something went wrong. Please try again.' } }, 'claude'],
    [{ error: { message: 'Conversation not found' } }, 'chatgpt']
  ])('不命中 %#', (json, platform) => {
    expect(classifyRiskJson(json, { platform: platform as string, status: 200, now: NOW })).toBeNull()
  })
  it('ChatGPT 12-01 15:59 误报样例（脱敏）：accounts/check 新版工作区数组里某个工作区 is_deactivated=true → 不算', () => {
    // 结构按 chatgpt.com 前端解析器（TzfR：account_residency_region / can_access_with_session / is_deactivated /
    // is_fedramp_compliant_workspace / sso_connection_name，逐项解析 accounts[]）脱敏重建；id / 名称均为假值
    const sample = {
      accounts: [
        { id: 'ws-0001', structure: 'workspace', plan_type: 'team', name: 'W', is_deactivated: true, can_access_with_session: false, account_residency_region: 'no_constraint', is_fedramp_compliant_workspace: false, sso_connection_name: null },
        { id: 'acct-0002', structure: 'personal', plan_type: 'free', name: null, is_deactivated: false, can_access_with_session: true }
      ],
      account_ordering: ['acct-0002', 'ws-0001']
    }
    for (const u of ['https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27', 'https://chatgpt.com/backend-api/accounts/check', 'https://chatgpt.com/backend-api/workspaces', undefined]) {
      expect(classifyRiskJson(sample, { platform: 'chatgpt', status: 200, url: u, now: NOW })).toBeNull()
      expect(classifyRiskBody(JSON.stringify(sample), { platform: 'chatgpt', status: 200, url: u, now: NOW })).toBeNull()
    }
    // 旧版字典里非 default 的工作区（另一个 account id 键）被停用：也不算
    const dict = { accounts: { default: { account: { is_deactivated: false } }, 'ws-0001': { account: { structure: 'workspace', is_deactivated: true } } } }
    expect(classifyRiskJson(dict, { platform: 'chatgpt', url: 'https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27', now: NOW })).toBeNull()
  })
  it.each([
    // ChatGPT：GPT / 项目 / 成员 / 插件 / 模型对象的停用状态
    [{ items: [{ id: 'g-1', gizmo: { is_deactivated: true, disabled: true } }] }, 'chatgpt', 'https://chatgpt.com/backend-api/gizmos/bootstrap'],
    [{ gizmo: { id: 'g-1', is_deactivated: true } }, 'chatgpt', 'https://chatgpt.com/backend-api/gizmos/g-1'],
    [{ members: [{ user: { is_deactivated: true, account_disabled: true } }] }, 'chatgpt', 'https://chatgpt.com/backend-api/accounts/ws-1/users'],
    [{ models: [{ slug: 'old', disabled: true, is_deactivated: true }] }, 'chatgpt', 'https://chatgpt.com/backend-api/models'],
    [{ connectors: [{ name: 'x', is_disabled: true, status: 'account_disabled' }] }, 'chatgpt', 'https://chatgpt.com/backend-api/aip/connectors/list'],
    // /backend-api/me 里 orgs / 工作区列表中的停用项
    [{ object: 'user', id: 'user-x', orgs: { data: [{ id: 'org-1', is_deactivated: true }] } }, 'chatgpt', 'https://chatgpt.com/backend-api/me'],
    // Claude：组织成员 / 项目
    [{ uuid: 'u', memberships: [{ organization: { uuid: 'o', is_disabled: true, account_banned: true } }] }, 'claude', 'https://claude.ai/api/account'],
    [{ project: { uuid: 'p', is_deactivated: true } }, 'claude', 'https://claude.ai/api/organizations/o/projects/p'],
    // Gemini / Grok：设置、分享对象
    [{ settings: { muted: true, is_muted: true, disabled: true } }, 'gemini', 'https://gemini.google.com/_/BardChatUi/data/x'],
    [{ conversations: [{ id: 'c', is_banned: true, mute_until: MUTE_UNTIL_S }] }, 'grok', 'https://grok.com/rest/app-chat/conversations'],
    // DeepSeek：会话列表里的到期字段 / 标志
    [{ code: 0, data: { biz_data: { chat_sessions: [{ id: 's', is_muted: true, mute_until: MUTE_UNTIL_S }] } } }, 'deepseek', 'https://chat.deepseek.com/api/v0/chat_session/fetch_page'],
    // 自身接口但字段在数组元素里
    [{ code: 0, data: { biz_data: { devices: [{ is_banned: true }] } } }, 'deepseek', 'https://chat.deepseek.com/api/v0/users/current']
  ])('别的对象 / 数组元素里的账号级字段不算 %#', (json, platform, url) => {
    expect(classifyRiskJson(json, { platform: platform as string, status: 200, url: url as string, now: NOW })).toBeNull()
  })
  it('错误数组（errors: [...]）里的错误仍然算', () => {
    expect(classifyRiskJson({ errors: [{ code: 'account_deactivated', message: 'x' }] }, { platform: 'chatgpt', status: 401, now: NOW })?.kind).toBe('banned')
  })
  it('endpointKey：只留路径，ID 段换成 :id，不含查询串', () => {
    expect(endpointKey('https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27?timezone_offset_min=-480')).toBe('/backend-api/accounts/check/v4-2023-04-27')
    expect(endpointKey('https://chatgpt.com/backend-api/conversation/6a1b2c3d-1111-2222-3333-444455556666')).toBe('/backend-api/conversation/:id')
    expect(endpointKey('https://chat.deepseek.com/api/v0/chat/status')).toBe('/api/v0/chat/status')
  })
  it('matchObjectPath：根 / * / **', () => {
    expect(matchObjectPath('', [])).toBe(true)
    expect(matchObjectPath('', ['a'])).toBe(false)
    expect(matchObjectPath('accounts.default.account', ['accounts', 'default', 'account'])).toBe(true)
    expect(matchObjectPath('accounts.default.account', ['accounts', 'ws-1', 'account'])).toBe(false)
    expect(matchObjectPath('data.biz_data.**', ['data', 'biz_data'])).toBe(true)
    expect(matchObjectPath('data.biz_data.**', ['data', 'biz_data', 'chat', 'mute'])).toBe(true)
    expect(matchObjectPath('a.*.c', ['a', 'b', 'c'])).toBe(true)
  })
  it('非 JSON 的 200 正文不看文案', () => {
    expect(classifyRiskBody('Your account has been disabled', { platform: 'claude', status: 200, now: NOW })).toBeNull()
  })
})

describe('文案层（中英日）', () => {
  it.each([
    ['您的账号已被禁言，禁言至 2026-12-07 17:11', 'muted'],
    ['因违反用户使用规范，您的账号已被限制使用', 'banned'],
    ['账号已被封禁', 'banned'],
    ['您的账户已停用', 'banned'],
    ['Your account has been suspended.', 'banned'],
    ['This account has been banned', 'banned'],
    ['Your account has been disabled', 'banned'],
    ["You've been muted until tomorrow", 'muted'],
    ['利用規約違反のため、アカウントが停止されました', 'banned'],
    ['アカウントは一時停止されています', 'banned']
  ])('命中：%s', (t, kind) => {
    expect(classifyRiskText(t)?.kind).toBe(kind)
  })
  it.each([
    '如果违反使用规范，账号将被封禁',
    '请勿发布违规内容，否则账号会被停用',
    'Accounts may be suspended if you violate our terms.',
    'To avoid having your account banned, follow the rules.',
    '如何解除禁言？（帮助文档标题）'.replace('禁言', '静音')
  ])('不命中（条件 / 提醒句）：%s', (t) => {
    const h = classifyRiskText(t)
    expect(h === null || (h.kind !== 'banned' && h.kind !== 'muted')).toBe(true)
  })
})

describe('配置表（所有平台通用，DeepSeek 只是一行）', () => {
  it('未知平台按国内处理；国内平台账号标记不能放宽；海外平台可标成国内', () => {
    expect(regionOf('deepseek')).toBe('cn')
    expect(regionOf('deepseek', 'global')).toBe('cn')
    expect(regionOf('claude')).toBe('global')
    expect(regionOf('claude', 'cn')).toBe('cn')
    expect(regionOf('some-new-ai')).toBe('cn')
    expect(regionOf('some-new-ai', 'global')).toBe('global')
  })
  it('用户覆盖：可以收紧、可加错误码；不能把国内平台改成海外', () => {
    const cfg = mergeRiskConfig(DEFAULT_RISK_CONFIG, {
      platforms: { deepseek: { region: 'global', maxChars: 3000 }, claude: { region: 'cn', codes: [{ code: 'x1', kind: 'banned', reason: '测试' }] } },
      extraSensitive: ['测试敏感词']
    })
    expect(cfg.platforms['deepseek']!.region).toBe('cn')
    expect(cfg.platforms['deepseek']!.maxChars).toBe(3000)
    expect(cfg.platforms['claude']!.region).toBe('cn')
    expect(classifyRiskJson({ error: { code: 'x1' } }, { platform: 'claude', cfg })?.kind).toBe('banned')
    expect(cfg.extraSensitive).toEqual(['测试敏感词'])
  })
  it('用户覆盖：可补充「账号自身」接口；坏正则忽略', () => {
    const cfg = mergeRiskConfig(DEFAULT_RISK_CONFIG, { platforms: { grok: { selfEndpoints: [{ path: '^/rest/me$', objects: [''] }, { path: '([', objects: [''] }] } } })
    expect(cfg.platforms['grok']!.selfEndpoints).toEqual([{ path: '^/rest/me$', objects: [''] }])
    expect(classifyRiskJson({ is_banned: true }, { platform: 'grok', url: 'https://grok.com/rest/me', cfg, now: NOW })?.kind).toBe('banned')
    expect(classifyRiskJson({ is_banned: true }, { platform: 'grok', url: 'https://grok.com/rest/other', cfg, now: NOW })).toBeNull()
  })
})
