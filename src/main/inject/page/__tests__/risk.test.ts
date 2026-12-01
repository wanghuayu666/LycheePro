import { describe, expect, it } from 'vitest'
import { CAPTCHA_CONTAINERS, captchaFrameName, classifyRiskText, frameLooksInteractive } from '../risk'

describe('classifyRiskText 风控文字识别', () => {
  it.each([
    ['当前环境不安全，请更换浏览器后重试', 'unsafe_env'],
    ['检测到您的设备存在异常', 'unsafe_env'],
    ['系统检测到异常访问，请稍后再试', 'unsafe_env'],
    ['We detected unusual activity from your account', 'unsafe_env'],
    ['Suspicious traffic detected', 'unsafe_env'],
    ['请求过于频繁，请稍后再试', 'rate_limit'],
    ['Too many requests. Please slow down.', 'rate_limit'],
    ['请完成安全验证', 'captcha'],
    ['拖动滑块完成拼图', 'captcha'],
    ['Verify you are human by completing the action below.', 'captcha'],
    ["Please verify that you're a human", 'captcha'],
    ['Our systems have detected automated queries', 'blocked'],
    ['Bot activity detected', 'blocked']
  ])('命中：%s', (text, kind) => {
    const hit = classifyRiskText(text)
    expect(hit?.kind).toBe(kind)
    expect(hit?.reason).toBeTruthy()
  })

  it.each([
    '',
    '   ',
    // 普通对话框 / 设置弹窗
    '新建项目\n项目名称\n取消 创建',
    'Settings General Appearance Language',
    'Rename chat  Cancel  Save',
    '确定要删除这个对话吗？此操作无法撤销。',
    // 平台常见 warning / 免责声明
    'Claude can make mistakes. Please double-check responses.',
    'Gemini may display inaccurate info, including about people, so double-check its responses.',
    'Warning: this file is larger than 10 MB and may take longer to upload.',
    '警告：文件过大，上传可能较慢',
    'ChatGPT can make mistakes. Check important info.',
    'You are approaching your usage limit.',
    '网络连接已断开，正在重新连接…',
    'Something went wrong. Please try again.',
    '内容由 AI 生成，请仔细甄别'
  ])('不命中：%s', (text) => {
    expect(classifyRiskText(text)).toBeNull()
  })

  it('只看前 4000 字（正文后面出现关键词不算）', () => {
    expect(classifyRiskText('a'.repeat(5000) + '请求过于频繁')).toBeNull()
  })
})

describe('captchaFrameName 验证码 iframe', () => {
  it.each([
    ['https://www.google.com/recaptcha/api2/anchor?ar=1&k=x&size=normal', 'reCAPTCHA'],
    ['https://www.google.com/recaptcha/api2/bframe?hl=zh-CN&k=x', 'reCAPTCHA'],
    ['https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html', 'hCaptcha'],
    ['https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x', 'Cloudflare 验证'],
    ['https://static.geetest.com/static/js/slide.html', '极验'],
    ['https://castatic.fengkongcloud.com/pr/v1.0.4/index.html', '数美滑块'],
    ['https://client-api.arkoselabs.com/fc/gc/?token=x', 'Arkose 验证']
  ])('识别：%s', (src, name) => {
    expect(captchaFrameName(src)).toBe(name)
  })

  it.each([
    '',
    'https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible',
    'https://claude.ai/embed/artifact',
    'https://www.youtube.com/embed/abc',
    'https://abc.scf.usercontent.goog/shim.html',
    'about:blank'
  ])('不识别：%s', (src) => {
    expect(captchaFrameName(src)).toBeNull()
  })
})

describe('验证码容器与尺寸', () => {
  it('隐形徽标、零尺寸不算待操作', () => {
    expect(frameLooksInteractive(0, 0)).toBe(false)
    expect(frameLooksInteractive(256, 60)).toBe(true)
    expect(frameLooksInteractive(70, 60)).toBe(false)
    expect(frameLooksInteractive(300, 40)).toBe(false)
  })

  it('容器选择器不含普通 modal / dialog', () => {
    for (const c of CAPTCHA_CONTAINERS) {
      expect(c.sel).not.toMatch(/\[role="?dialog"?\]|\.modal\b|dialog\b/i)
      expect(c.name).toBeTruthy()
    }
  })
})
