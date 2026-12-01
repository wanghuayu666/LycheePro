/**
 * 风控信号识别（纯函数，页面注入脚本与 vitest 共用；FIXPLAN #36 ⑦ / #37）。
 *  - 文字：环境不安全 / 异常访问 / 请求过于频繁 / 安全验证 / unusual activity / verify you are human …
 *  - 验证码 iframe / 容器：reCAPTCHA、hCaptcha、Cloudflare Turnstile、极验 GeeTest、数美滑块、Arkose
 * 只用于提示条、对话框、错误响应等「页面自己的提示」，不扫对话正文。
 */

// 文案层与结构化层已移到 shared/riskSignals.ts（FIXPLAN #37：所有平台通用，主进程 / 页面 / 单测共用）
export type { RiskKind } from '../../../shared/riskProfile'
export type { RiskHit } from '../../../shared/riskSignals'
export { classifyRiskText, classifyRiskJson, classifyRiskBody, endpointKey } from '../../../shared/riskSignals'

/** 验证码服务 iframe 的地址特征（不认 reCAPTCHA v3 / Turnstile 的不可见模式） */
const FRAME_RULES: { re: RegExp; name: string }[] = [
  { re: /(?:google\.com|recaptcha\.net)\/recaptcha\/.*\/(?:bframe|anchor)/i, name: 'reCAPTCHA' },
  { re: /hcaptcha\.com\/captcha|newassets\.hcaptcha\.com/i, name: 'hCaptcha' },
  { re: /challenges\.cloudflare\.com\/cdn-cgi\/challenge-platform/i, name: 'Cloudflare 验证' },
  { re: /geetest\.com|geevisit\.com/i, name: '极验' },
  { re: /fengkongcloud\.com|ishumei\.com/i, name: '数美滑块' },
  { re: /arkoselabs\.com|funcaptcha\.com/i, name: 'Arkose 验证' }
]

/** iframe 地址 → 验证码服务名；不可见模式（size=invisible）不算 */
export function captchaFrameName(src: string): string | null {
  const s = String(src || '')
  if (!s || /[?&#]size=invisible\b/i.test(s)) return null
  for (const r of FRAME_RULES) if (r.re.test(s)) return r.name
  return null
}

/** 验证码容器（页面内嵌的滑块 / 挑战表单）选择器 → 服务名 */
export const CAPTCHA_CONTAINERS: { sel: string; name: string }[] = [
  { sel: '#challenge-form, #cf-challenge-running, #challenge-stage', name: 'Cloudflare 验证' },
  { sel: '.geetest_panel, .geetest_box, .geetest_holder, [class^="geetest_"][class*="_box"]', name: '极验' },
  { sel: '[class*="shumei_captcha"], [id*="sm-captcha" i], .sm-captcha', name: '数美滑块' },
  { sel: '.h-captcha, .g-recaptcha[data-size="normal"], .cf-turnstile', name: '人机验证' }
]

/** 验证码 iframe 是否像在等用户操作：足够大（≥100×60）才算（隐形徽标、0 尺寸不算） */
export function frameLooksInteractive(width: number, height: number): boolean {
  return width >= 100 && height >= 60
}
