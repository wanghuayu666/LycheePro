/// <reference lib="dom" />
/**
 * 页面状态信号：未登录 / 人机验证 / 额度提示 / 账号标识与模型名。只在变化时上报。
 */
import type { Platform } from '@shared/types'
import { QUOTA_RE } from '../parsers/common'
import { up } from './bridge'
import { pageModel } from './automation'
import { identityFromApis } from './platformApi'
import { findFirst, qsa, type Site, visible } from './sites'
import { CAPTCHA_CONTAINERS, captchaFrameName, classifyRiskText, frameLooksInteractive, type RiskHit } from './risk'

const NOTICE_SEL = ['[role="alert"]', '[role="status"]', '[aria-live="assertive"]', '[data-testid*="toast" i]', '[class*="toast" i]', '[class*="banner" i]', '[class*="snackbar" i]', 'mat-snack-bar-container', '[class*="limit" i]']

/** 从提示文字里解析恢复时间（ms 时间戳） */
export function parseCooldown(text: string): number | undefined {
  const t = String(text || '')
  let m = /(?:in|after|约)\s*(\d+)\s*(hours?|hrs?|小时)/i.exec(t) || /(\d+)\s*(hours?|小时)后/i.exec(t)
  if (m) return Date.now() + Number(m[1]) * 3600_000
  m = /(?:in|after|约)\s*(\d+)\s*(minutes?|mins?|分钟)/i.exec(t) || /(\d+)\s*(分钟)后/i.exec(t)
  if (m) return Date.now() + Number(m[1]) * 60_000
  m = /(?:resets?|until|after|at|于)\s*(?:at\s*)?(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(t)
  if (m) {
    let h = Number(m[1])
    const min = Number(m[2])
    const ap = (m[3] || '').toLowerCase()
    if (ap === 'pm' && h < 12) h += 12
    if (ap === 'am' && h === 12) h = 0
    const at = new Date()
    at.setHours(h, min, 0, 0)
    if (at.getTime() <= Date.now()) at.setDate(at.getDate() + 1)
    return at.getTime() + 60_000
  }
  return undefined
}

export function noticeText(site: Site): string {
  const parts: string[] = []
  for (const s of NOTICE_SEL) {
    for (const el of qsa(s)) {
      if (!visible(el)) continue
      const t = ((el as HTMLElement).innerText || '').trim()
      if (t && t.length < 800) parts.push(t)
    }
  }
  const input = findFirst(site.input)
  const form = input?.closest('form') || input?.parentElement?.parentElement?.parentElement
  if (form?.parentElement) {
    const t = ((form.parentElement as HTMLElement).innerText || '').trim()
    if (t && t.length < 1500) parts.push(t)
  }
  return parts.join('\n')
}

/** 通用提示条里额外认的限额说法（QUOTA_RE 没覆盖的：「限额已达上限」「额度已达上限」） */
const EXTRA_QUOTA_RE = /(?:免费版?)?限额已达上限|额度已达上限/

/** 限额提示卡的标题（Grok「免费版限额已达上限」及英文界面的同类说法） */
export const LIMIT_CARD_TITLE_RE = /^(?:免费版?)?限额已达上限[。.!！]?$|^额度已达上限[。.!！]?$|^(?:free|basic)\b[\w\s]{0,24}\blimit (?:has been )?reached\.?$|^you(?:'|’)ve reached your (?:[\w.\- ]+ )?limit\b.{0,40}$/i
/** 提示卡里的升级按钮文字 */
export const LIMIT_CARD_BUTTON_RE = /^(?:升级|立即升级|升级到\s*\S{1,16}|upgrade|upgrade now|upgrade to \S{1,16}|get supergrok|获取\s*supergrok)$/i

/**
 * 从提示卡的整段文字里拆出标题 / 说明（纯函数）：
 *   lines 为卡片 innerText 的各行；title 为命中标题的那一行；说明 = 其余行去掉按钮文字。
 */
export function splitLimitCard(lines: string[], title: string): { title: string; detail: string } {
  const detail = lines
    .map((l) => l.trim())
    .filter((l) => l && l !== title && !LIMIT_CARD_BUTTON_RE.test(l))
    .join('\n')
  return { title, detail }
}

function inComposer(el: Element, site: Site): boolean {
  if (el.closest('[contenteditable="true"], textarea, input')) return true
  const input = findFirst(site.input)
  const form = input?.closest('form')
  return !!form && form.contains(el)
}

/**
 * 页面里的限额提示卡（Grok：图标 +「免费版限额已达上限」+ 说明 +「升级」按钮，出现在用户气泡下方）。
 * 只认「标题短句 + 同一张卡里有升级按钮」的组合，避免把对话正文（用户 / AI 提到「限额」）当成提示。
 */
export function findLimitCard(site: Site): { title: string; detail: string; text: string } | null {
  const body = document.body
  if (!body) return null
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  let n = 0
  for (let node = walker.nextNode(); node && n < 20000; node = walker.nextNode(), n++) {
    const raw = (node.nodeValue || '').trim()
    if (raw.length < 4 || raw.length > 120 || !LIMIT_CARD_TITLE_RE.test(raw)) continue
    const host = node.parentElement
    if (!host || inComposer(host, site) || !visible(host)) continue
    let card: Element | null = host
    for (let up = 0; card && up < 7; up++, card = card.parentElement) {
      const text = ((card as HTMLElement).innerText || '').trim()
      if (text.length > 600) break
      const btn = qsa('button, a, [role="button"]', card).find((b) => LIMIT_CARD_BUTTON_RE.test(((b as HTMLElement).innerText || b.textContent || '').trim()))
      if (!btn) continue
      const parts = splitLimitCard(text.split('\n'), raw)
      return { ...parts, text }
    }
  }
  return null
}

export function detectQuota(site: Site): { text: string; until?: number } | null {
  // 原网页的限额提示卡：上报「标题\n说明」，主进程据此画出同样的提示卡
  const card = findLimitCard(site)
  if (card) {
    const until = parseCooldown(card.text)
    return { text: card.detail ? `${card.title}\n${card.detail}` : card.title, ...(until ? { until } : {}) }
  }
  const hay = noticeText(site)
  const m = QUOTA_RE.exec(hay) || EXTRA_QUOTA_RE.exec(hay)
  if (!m) return null
  const until = parseCooldown(hay)
  return { text: m[0], ...(until ? { until } : {}) }
}

/** 页面里的验证码（可见且像在等用户操作的验证码 iframe / 容器，或挑战页标题）→ 服务名 */
export function detectCaptcha(): string | null {
  for (const f of qsa('iframe')) {
    const name = captchaFrameName((f as HTMLIFrameElement).src || f.getAttribute('src') || '')
    if (!name || !visible(f)) continue
    const r = f.getBoundingClientRect()
    if (frameLooksInteractive(r.width, r.height)) return name
  }
  for (const c of CAPTCHA_CONTAINERS) if (qsa(c.sel).some(visible)) return c.name
  const title = document.title || ''
  if (/just a moment|verify you are human|attention required|安全验证|人机验证/i.test(title)) return '人机验证'
  return null
}

const RISK_SEL = ['[role="dialog"]', '[role="alertdialog"]', '[class*="modal" i]', '[class*="warn" i]', '[class*="notice" i]', '[class*="alert" i]', ...NOTICE_SEL]

/** 风控：验证码，或提示条 / 对话框里的风控文字（环境不安全、异常访问、请求过于频繁…） */
export function detectRisk(site: Site): RiskHit | null {
  const cap = detectCaptcha()
  if (cap) return { kind: 'captcha', reason: `网页要求完成人机验证（${cap}）` }
  const parts: string[] = []
  for (const s of RISK_SEL) {
    for (const el of qsa(s)) {
      if (!visible(el) || inComposer(el, site)) continue
      const t = ((el as HTMLElement).innerText || '').trim()
      if (t && t.length < 800) parts.push(t)
    }
  }
  return parts.length ? classifyRiskText(parts.join('\n')) : null
}

export function detectLoginWall(site: Site): boolean {
  if (site.loginPath && site.loginPath.test(location.pathname)) return true
  if (/accounts\.google\.com|auth\.openai\.com|accounts\.x\.ai/.test(location.hostname)) return true
  const hint = qsa(site.loginHints.join(',')).find(visible)
  if (!hint) return false
  // 有登录按钮且没有输入框 → 未登录（ChatGPT 未登录也有输入框，再看登录按钮是否显眼）
  return !findFirst(site.input) || site.platform === 'chatgpt'
}

let lastState = ''
let lastIdentity = ''
let lastModel = ''

export function startSignals(platform: Platform, site: Site, extraModel: () => string | undefined): void {
  const tick = async (): Promise<void> => {
    try {
      const risk = detectRisk(site)
      const login = !risk && detectLoginWall(site)
      const quota = !risk && !login ? detectQuota(site) : null
      const state = risk ? `risk:${risk.kind}:${risk.reason}` : login ? 'login' : quota ? `quota:${quota.text}` : 'ok'
      if (state !== lastState) {
        const wasRisk = lastState.startsWith('risk:')
        lastState = state
        if (risk) up({ type: 'risk', kind: risk.kind, reason: risk.reason, source: 'page' })
        else if (wasRisk) up({ type: 'risk', cleared: true })
        if (login) up({ type: 'needs_login' })
        else if (quota) up({ type: 'quota', ...(quota.until ? { until: quota.until } : {}), text: quota.text })
      }
      if (state === 'ok') await reportIdentity(platform, site, extraModel())
    } catch {
      /* ignore */
    }
  }
  setTimeout(() => void tick(), 2500)
  setInterval(() => void tick(), 4000)
}

let identityAt = 0
export async function reportIdentity(platform: Platform, site: Site, model?: string): Promise<void> {
  const m = model || pageModel(site) || ''
  let id = lastIdentity
  if (!id || Date.now() - identityAt > 10 * 60_000) {
    identityAt = Date.now()
    id = (await identityFromApis(platform, site.identityApis)) || domIdentity() || ''
  }
  if ((id && id !== lastIdentity) || (m && m !== lastModel && id)) {
    lastIdentity = id
    lastModel = m
    up({ type: 'identity', identity: id, ...(m ? { model: m } : {}) })
  }
}

function domIdentity(): string | null {
  for (const el of qsa('[aria-label*="@"], [title*="@"], [data-email]')) {
    const s = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.getAttribute('data-email') || ''}`
    const m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(s)
    if (m) return m[0]
  }
  return null
}
