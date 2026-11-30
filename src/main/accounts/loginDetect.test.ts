import { describe, expect, it } from 'vitest'
import { decideLogin, detectPlatform, findDuplicateAccount, hasAuthCookie, isAuthCookieName, isLoginPageUrl, LOGIN_PAGE_URL } from './loginDetect'
import { buildLoginProbeScript } from './loginProbe'

describe('loginDetect', () => {
  it('识别各平台登录页', () => {
    expect(isLoginPageUrl('https://chatgpt.com/auth/login')).toBe(true)
    expect(isLoginPageUrl('https://chatgpt.com/')).toBe(false)
    expect(isLoginPageUrl('https://claude.ai/login?returnTo=/new')).toBe(true)
    expect(isLoginPageUrl('https://claude.ai/new')).toBe(false)
    expect(isLoginPageUrl('https://accounts.google.com/ServiceLogin')).toBe(true)
    expect(isLoginPageUrl('https://chat.deepseek.com/sign_in')).toBe(true)
    expect(isLoginPageUrl('https://accounts.x.ai/sign-in')).toBe(true)
    expect(isLoginPageUrl('not a url')).toBe(false)
    for (const url of Object.values(LOGIN_PAGE_URL)) expect(isLoginPageUrl(url)).toBe(true)
  })

  it('平台识别', () => {
    expect(detectPlatform('https://gemini.google.com/app')).toBe('gemini')
    expect(detectPlatform('https://chat.openai.com/c/1')).toBe('chatgpt')
    expect(detectPlatform('https://accounts.google.com/')).toBe(null)
    expect(detectPlatform('xx')).toBe(null)
  })

  it('cookie 名匹配（含 NextAuth 分片）', () => {
    expect(hasAuthCookie('chatgpt', ['oai-did', '__Secure-next-auth.session-token.0'])).toBe(true)
    expect(hasAuthCookie('chatgpt', ['oai-did', '__cf_bm', 'oai-sc'])).toBe(false)
    expect(hasAuthCookie('claude', ['sessionKey'])).toBe(true)
    expect(hasAuthCookie('gemini', ['NID', '__Secure-1PSID'])).toBe(true)
    expect(hasAuthCookie('grok', ['x-anonuserid'])).toBe(false)
    expect(hasAuthCookie('grok', ['sso', 'sso-rw'])).toBe(true)
    expect(hasAuthCookie('deepseek', ['anything'])).toBe(false)
    expect(isAuthCookieName('claude', 'sessionKey')).toBe(true)
    expect(isAuthCookieName('claude', 'anthropic-device-id')).toBe(false)
  })

  it('游客模式判为未登录', () => {
    const v = decideLogin('chatgpt', { url: 'https://chatgpt.com/', cookieNames: ['oai-did', '__cf_bm'], probe: { loggedIn: false } })
    expect(v.state).toBe('logged_out')
    expect(decideLogin('grok', { url: 'https://grok.com/', cookieNames: ['x-anonuserid'], probe: { loggedIn: null } }).state).toBe('logged_out')
  })

  it('登录页 URL 优先判未登录', () => {
    const v = decideLogin('claude', { url: 'https://claude.ai/login', cookieNames: ['sessionKey'], probe: { loggedIn: true } })
    expect(v).toEqual({ state: 'logged_out', via: 'url' })
  })

  it('cookie 或探针任一确认即已登录，并带出标识', () => {
    expect(decideLogin('claude', { url: 'https://claude.ai/new', cookieNames: ['sessionKey'], probe: null })).toEqual({ state: 'logged_in', identity: undefined, via: 'cookie' })
    const v = decideLogin('chatgpt', { url: 'https://chatgpt.com/', cookieNames: null, probe: { loggedIn: true, identity: '  a@b.com ' } })
    expect(v).toEqual({ state: 'logged_in', identity: 'a@b.com', via: 'probe' })
  })

  it('DeepSeek 无 cookie 规则：靠探针，否则 unknown', () => {
    expect(decideLogin('deepseek', { url: 'https://chat.deepseek.com/', cookieNames: null, probe: { loggedIn: true, identity: '138****0000' } }).state).toBe('logged_in')
    expect(decideLogin('deepseek', { url: 'https://chat.deepseek.com/', cookieNames: null, probe: null }).state).toBe('unknown')
    expect(decideLogin('deepseek', { url: 'https://chat.deepseek.com/', cookieNames: null, probe: { loggedIn: false } }).state).toBe('logged_out')
  })

  it('同平台重复账号识别（不区分大小写）', () => {
    const a = { id: '1', platform: 'chatgpt', identity: 'A@b.com' }
    const b = { id: '2', platform: 'chatgpt', identity: 'a@B.com' }
    const c = { id: '3', platform: 'claude', identity: 'a@b.com' }
    expect(findDuplicateAccount(b, [a, b, c])?.id).toBe('1')
    expect(findDuplicateAccount(c, [a, b, c])).toBeUndefined()
  })

  it('探针脚本语法正确', () => {
    for (const p of ['chatgpt', 'claude', 'gemini', 'grok', 'deepseek'] as const) {
      expect(() => new Function(`return ${buildLoginProbeScript(p)}`)).not.toThrow()
    }
  })
})
