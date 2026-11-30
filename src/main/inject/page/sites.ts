/// <reference lib="dom" />
/**
 * 各平台的 DOM 定位知识（输入框、发送 / 停止按钮、助手消息、上传、新会话、模型名、登录墙…）。
 * 选择器按优先级排列；网页改版时只需改这里。来源：参考工程实测 + 2026-11 页面结构。
 */
import type { Platform } from '@shared/types'

export interface Site {
  platform: Platform
  input: string[]
  send: string[]
  stop: string[]
  /** 助手消息根（取文档顺序最后一个） */
  assistant: string[]
  fileInput: string[]
  newChat: string[]
  /** 新会话按钮找不到时按文字找 */
  newChatText: RegExp
  modelLabel: string[]
  /** DOM 纯文本兜底时跳过（工具栏、按钮、头像、思考区等 L1 已覆盖的部分） */
  ignore: string[]
  /** DOM 纯文本兜底时直接下钻的自定义元素 */
  transparent: string[]
  /** 平台原生组件标签：DOM 纯文本兜底时不读成文字（组件以网络流数据为准） */
  widgets?: string[]
  /** 已登录时才会出现的元素（找不到且出现 loginHints 则判未登录） */
  loginHints: string[]
  loginPath?: RegExp
  /** 账号标识接口（返回文本里找邮箱） */
  identityApis: string[]
  /** 开关的按钮文字 */
  toggles: { deepThink?: RegExp; search?: RegExp; image?: RegExp }
  /** 发送键：Enter 能否发送（找不到发送按钮时兜底） */
  enterSends: boolean
  /**
   * 「仍在工作」状态区（研究 / 深度思考时显示「已工作 N 分钟 · 已浏览 N 页」「Thinking…」的地方）。
   * 网络流结束后取本轮最后一个匹配元素开头的文字判断页面是否还在工作；没有配置的平台不做这项判断。
   */
  working?: string[]
  /**
   * 沙盒组件 iframe 的域名白名单（'*.x.y' 匹配子域）：发给这些 iframe 的组件文档会被原样捕获（frames.ts）。
   * 预留的各家域名见 frames.ts 的 APP_FRAME_HOSTS；只有解析器会产出 widget(app) 块的平台才启用。
   */
  appFrameHosts?: string[]
}

const COMMON_IGNORE = ['button', '[role="button"]', '[role="toolbar"]', 'nav', 'script', 'style', 'noscript', 'textarea', 'input', '.sr-only', '[aria-hidden="true"]:not(svg):not(img)', '[data-lizhi-skip]']

export const SITES: Record<Platform, Site> = {
  chatgpt: {
    platform: 'chatgpt',
    input: ['#prompt-textarea[contenteditable="true"]', 'div.ProseMirror[contenteditable="true"]', 'form div[contenteditable="true"]', 'textarea#prompt-textarea', 'textarea[name="prompt-textarea"]'],
    send: ['button[data-testid="send-button"]', 'button#composer-submit-button', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]', 'form button[type="submit"]'],
    stop: ['button[data-testid="stop-button"]', 'button[aria-label*="Stop streaming" i]', 'button[aria-label*="Stop" i]', 'button[aria-label*="停止"]'],
    assistant: [
      'article[data-turn="assistant"]',
      'article[data-testid^="conversation-turn"]:has([data-message-author-role="assistant"])',
      '[data-message-author-role="assistant"]',
      // 2026-11 新版页面：没有 data-message-author-role，回复体是 [data-response-body]
      '[data-content-search-turn-key]:has([data-response-body])'
    ],
    fileInput: ['input[type="file"][multiple]', 'input[type="file"]'],
    newChat: ['a[data-testid="create-new-chat-button"]', 'button[data-testid="create-new-chat-button"]', 'a[aria-label*="New chat" i]', 'a[aria-label*="新聊天"]'],
    newChatText: /^(new chat|新聊天|新对话)$/i,
    modelLabel: ['button[data-testid="model-switcher-dropdown-button"]', '[data-testid="model-switcher-dropdown-button"] span'],
    ignore: [...COMMON_IGNORE, '[data-message-author-role="user"]', 'h5.sr-only', 'h6.sr-only', '[data-testid*="copy"]', '[data-testid="feedback"]'],
    transparent: [],
    loginHints: ['button[data-testid="login-button"]', 'a[href*="/auth/login"]'],
    identityApis: ['/api/auth/session'],
    toggles: { deepThink: /^(think|思考|深度思考|thinking)$/i, search: /^(search|搜索|联网搜索|web search)$/i, image: /^(create image|生成图片|图片|image)$/i },
    enterSends: true
  },
  claude: {
    platform: 'claude',
    input: ['div.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]'],
    send: ['button[aria-label="Send message"]', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]', 'fieldset button[type="submit"]'],
    stop: ['button[aria-label="Stop response"]', 'button[aria-label*="Stop" i]', 'button[aria-label*="停止"]'],
    assistant: ['[data-is-streaming]', 'div.font-claude-response', 'div.font-claude-message'],
    fileInput: ['input[data-testid="file-upload"]', 'input[type="file"]'],
    newChat: ['a[href="/new"]', 'a[aria-label*="New chat" i]'],
    newChatText: /^(new chat|新聊天|新对话)$/i,
    modelLabel: ['button[data-testid="model-selector-dropdown"]', '[data-testid="model-selector-dropdown"] div'],
    ignore: [...COMMON_IGNORE, '[data-testid="user-message"]', '.font-user-message', '[data-testid="action-bar-copy"]'],
    transparent: [],
    loginHints: ['a[href*="/login"]', 'button[data-testid="login-with-google"]'],
    loginPath: /^\/(login|signup|logout)/,
    identityApis: ['/api/account', '/api/bootstrap'],
    toggles: { deepThink: /^(extended thinking|扩展思考|思考)$/i, search: /^(web search|网页搜索|联网搜索)$/i },
    enterSends: true
  },
  gemini: {
    platform: 'gemini',
    input: ['rich-textarea div.ql-editor[contenteditable="true"]', 'div.ql-editor[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]'],
    send: ['button.send-button:not(.stop)', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]'],
    stop: ['button.send-button.stop', 'button[aria-label*="Stop" i]', 'button[aria-label*="停止"]'],
    assistant: ['model-response'],
    fileInput: ['input[type="file"]'],
    newChat: ['side-navigation-content [data-test-id="new-chat-button"] a', '[data-test-id="new-chat-button"] button', 'button[aria-label*="New chat" i]', 'a[aria-label*="New chat" i]', 'button[aria-label*="发起新对话"]'],
    newChatText: /^(new chat|发起新对话|新对话)$/i,
    modelLabel: ['[data-test-id="bard-mode-menu-button"]', 'bard-mode-switcher button', '.model-picker-container button'],
    ignore: [...COMMON_IGNORE, 'model-thoughts', 'message-actions', 'mat-icon', '.response-footer', 'sources-carousel-inline', 'tts-control', 'bard-avatar', '.avatar-gutter', 'thinking-overlay'],
    transparent: ['model-response', 'model-response-content', 'response-container', 'message-content', 'structured-content-container', 'response-element', 'generated-image', 'single-image', 'code-block', 'immersive-entry-chip', 'mat-card', 'response-container-content', 'div', 'span'],
    widgets: ['weather-card', 'mini-app', 'finance-card', 'map-card', 'flight-card', 'hotel-card', 'sports-card'],
    appFrameHosts: ['*.scf.usercontent.goog'],
    loginHints: ['a[href*="ServiceLogin"]', 'a[href*="accounts.google.com/signin"]'],
    identityApis: [],
    toggles: { deepThink: /^(deep think|深度思考|thinking)$/i, search: /^(deep research|深度研究)$/i, image: /^(image|create image|生成图片|图片)$/i },
    enterSends: true
  },
  grok: {
    platform: 'grok',
    input: ['textarea[aria-label*="Ask" i]', 'div.tiptap.ProseMirror[contenteditable="true"]', 'div.ProseMirror[contenteditable="true"]', 'textarea[placeholder]', 'form textarea'],
    send: ['button[type="submit"]:not([disabled])', 'button[aria-label*="Submit" i]', 'button[aria-label*="提交"]', 'button[aria-label*="Send" i]'],
    stop: ['button[aria-label*="Stop" i]', 'button[aria-label*="停止"]', 'button[aria-label*="Cancel" i]'],
    assistant: ['div[id^="response-"]:has(.message-bubble):not(:has(.items-end))', '.items-start .message-bubble', '[class*="items-start"] .message-bubble'],
    fileInput: ['input[type="file"]'],
    newChat: ['a[href="/"][aria-label]', 'a[data-sidebar="menu-button"][href="/"]'],
    newChatText: /^(new chat|新聊天|新对话|chat)$/i,
    modelLabel: ['button#model-select-trigger', '[id="model-select-trigger"] span'],
    ignore: [...COMMON_IGNORE, '.thinking-container', '[class*="thinking" i] [class*="markdown"]', '.action-buttons'],
    transparent: [],
    loginHints: ['a[href*="/sign-in"]', 'a[href*="accounts.x.ai"]'],
    loginPath: /^\/(sign-in|sign-up)/,
    identityApis: ['/rest/auth/get-user', '/rest/users/me'],
    toggles: { deepThink: /^(think|思考)$/i, search: /^(deepsearch|deep search|深度搜索)$/i },
    enterSends: true,
    // 推测（未实测）：回复容器开头就是「已工作 N 秒 · 权衡选项」这类状态行；思考区类名含 thinking
    working: ['.thinking-container', '[class*="thinking" i]', 'div[id^="response-"]']
  },
  deepseek: {
    platform: 'deepseek',
    input: ['textarea#chat-input', 'textarea[placeholder*="DeepSeek"]', 'textarea'],
    // 2026-11-29 DeepSeek 改版：发送按钮是 div[role=button].ds-button--primary.ds-button--filled，可用时不带 aria-disabled 属性
    send: ['div[role="button"].ds-button--primary.ds-button--filled', 'div[role="button"][aria-disabled="false"]:has(svg):last-of-type', 'button[aria-label*="Send" i]', 'button[aria-label*="发送"]'],
    stop: ['div[role="button"]:has(svg rect)'],
    assistant: ['.ds-message:has(.ds-markdown)', '._4f9bf79:has(.ds-markdown)'],
    fileInput: ['input[type="file"]'],
    newChat: [],
    newChatText: /^(开启新对话|新对话|new chat)$/i,
    modelLabel: [],
    ignore: [...COMMON_IGNORE, '.ds-think-content', '._58a6d71', '.ds-flex:has(> .ds-icon-button)'],
    transparent: [],
    loginHints: ['a[href*="sign_in"]'],
    loginPath: /^\/(sign_in|sign_up)/,
    identityApis: ['/api/v0/users/current'],
    toggles: { deepThink: /^(深度思考|deepthink|deep ?think|r1)/i, search: /^(联网搜索|search)$/i },
    enterSends: true
  }
}

/* ------------------------------------------------------------------ 查找工具 */

export function visible(el: Element | null): el is HTMLElement {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  const cs = getComputedStyle(el)
  return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) !== 0
}

export function qsa(sel: string, root: ParentNode = document): Element[] {
  try {
    return Array.from(root.querySelectorAll(sel))
  } catch {
    return []
  }
}

/** 第一个可见匹配；都不可见时退回第一个匹配 */
export function findFirst(sels: string[], root: ParentNode = document): HTMLElement | null {
  let fallback: HTMLElement | null = null
  for (const s of sels) {
    for (const el of qsa(s, root)) {
      if (visible(el)) return el
      if (!fallback) fallback = el as HTMLElement
    }
  }
  return fallback
}

export function findVisible(sels: string[]): HTMLElement | null {
  for (const s of sels) for (const el of qsa(s)) if (visible(el)) return el
  return null
}

/** 同 findVisible，但跳过 inert / aria-hidden 祖先下的元素：切换动画留下的隐藏层（Claude 发送 / 停止按钮交叉淡出）。只用于判断「正在生成」 */
export function findLive(sels: string[]): HTMLElement | null {
  for (const s of sels) for (const el of qsa(s)) if (visible(el) && !el.closest('[inert], [aria-hidden="true"]')) return el
  return null
}

/** 所有选择器里文档顺序最后一个匹配（互相包含时保留外层） */
export function findLast(sels: string[]): HTMLElement | null {
  let best: Element | null = null
  for (const s of sels) {
    const list = qsa(s)
    const last = list[list.length - 1]
    if (!last) continue
    if (!best) {
      best = last
      continue
    }
    if (best === last || best.contains(last)) continue
    if (last.contains(best)) {
      best = last
      continue
    }
    if (best.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) best = last
  }
  return best as HTMLElement | null
}

/* ------------------------------------------------------------------ 发送按钮 */

/** 属性快照（纯数据，便于单测） */
export interface ButtonTraits {
  tag: string
  type?: string | null
  role?: string | null
  cls: string
  label: string
}

/**
 * 通用兜底：看起来像「发送」的按钮（站点选择器全部失配时用，防网页改版）。
 * 认：submit 按钮、aria-label / title 含 send/发送/submit/提交、类名含 send/submit、或 primary+filled 这种主按钮样式。
 */
export function looksLikeSend(t: ButtonTraits): boolean {
  if (t.tag !== 'BUTTON' && t.role !== 'button') return false
  if (t.tag === 'BUTTON' && t.type === 'submit') return true
  if (/(^|\s|-)(send|submit)(\s|$|-)|发送|提交/i.test(t.label)) return true
  const cls = t.cls.toLowerCase()
  if (/(^|[\s_-])(send|submit)([\s_-]|$)/.test(cls)) return true
  return /primary/.test(cls) && /(filled|solid|contained)/.test(cls)
}

function traitsOf(el: Element): ButtonTraits {
  return {
    tag: el.tagName,
    type: el.getAttribute('type'),
    role: el.getAttribute('role'),
    cls: String((el as HTMLElement).className || ''),
    label: [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-testid')].filter(Boolean).join(' ')
  }
}

/** 从输入框往上找最近一个「包含候选按钮」的祖先作为作用域（最多 8 层） */
function scopeOf(input: Element | null, sels: string[]): ParentNode {
  let cur: Element | null = input?.parentElement ?? null
  for (let i = 0; cur && i < 8; i++, cur = cur.parentElement) {
    if (sels.some((s) => qsa(s, cur!).some(visible))) return cur
  }
  return document
}

/**
 * 找可用的发送按钮：先在输入框附近按站点选择器找，再全文档按站点选择器找，最后在输入框附近用 looksLikeSend 兜底。
 * 找到但禁用的返回 { el, disabled: true }；完全找不到返回 null。
 */
export function findSend(site: Site, input: Element | null): { el: HTMLElement; disabled: boolean } | null {
  const local = input ? scopeOf(input, site.send) : document
  let firstDisabled: HTMLElement | null = null
  for (const root of local === document ? [document] : [local, document]) {
    for (const s of site.send) {
      for (const el of qsa(s, root)) {
        if (!visible(el)) continue
        if (!isDisabled(el)) return { el, disabled: false }
        if (!firstDisabled) firstDisabled = el
      }
    }
  }
  if (input) {
    let cur: Element | null = input.parentElement
    for (let i = 0; cur && i < 6; i++, cur = cur.parentElement) {
      const cands = qsa('button, [role="button"]', cur).filter((el) => visible(el) && looksLikeSend(traitsOf(el)))
      const usable = cands.filter((el) => !isDisabled(el))
      if (usable.length) return { el: usable[usable.length - 1] as HTMLElement, disabled: false }
      if (cands.length && !firstDisabled) firstDisabled = cands[cands.length - 1] as HTMLElement
    }
  }
  return firstDisabled ? { el: firstDisabled, disabled: true } : null
}

export function countMatches(sels: string[]): number {
  for (const s of sels) {
    const n = qsa(s).length
    if (n) return n
  }
  return 0
}

export function isDisabled(el: Element): boolean {
  // 只认独立的 disabled 类名；Tailwind 变体（aria-disabled:cursor-default、data-[disabled]:…）不算——
  // 之前误判让 Claude 的发送按钮一直被当成「灰」，首条消息发不出去
  const cls = String((el as HTMLElement).className || '').split(/\s+/)
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('data-disabled') || cls.includes('disabled')
}

export function textOf(el: Element): string {
  return ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
}

/** 按文字找可见按钮 */
export function findButtonByText(re: RegExp, root: ParentNode = document): HTMLElement | null {
  for (const el of qsa('button, [role="button"], a[href], [role="menuitem"], [role="switch"], [role="checkbox"]', root)) {
    if (!visible(el)) continue
    const t = textOf(el)
    const a = el.getAttribute('aria-label') || ''
    if ((t && t.length < 40 && re.test(t)) || (a && re.test(a))) return el as HTMLElement
  }
  return null
}
