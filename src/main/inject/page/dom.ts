/// <reference lib="dom" />
/**
 * DOM → Markdown（只用于 L1 网络流完全没拿到正文时的纯文本兜底：DOM 兜底流式、收尾实时显示、定稿兜底）。
 * 页面内组件（自定义元素卡片）不读成文字，组件一律以网络流里的数据为准。
 */
import { qsa, type Site, visible } from './sites'

const SKIP_IMG_RE = /avatar|favicon|emoji|logo|icon|profile|spinner/i

/* ------------------------------------------------------------------ 公式 / 代码 */

function mathTex(node: Element): string | null {
  const cls = typeof (node as HTMLElement).className === 'string' ? (node as HTMLElement).className : ''
  const isDisplay = /\bkatex-display\b/.test(cls) || (node.tagName === 'MJX-CONTAINER' && node.getAttribute('display') === 'true')
  const isInline = /(^|\s)katex(\s|$)/.test(cls) || node.tagName === 'MJX-CONTAINER' || node.tagName === 'MATH'
  if (!isDisplay && !isInline) return null
  const ann = node.querySelector('annotation[encoding="application/x-tex"]')
  const src = (ann ? ann.textContent : node.getAttribute('data-tex') || node.getAttribute('data-math') || node.getAttribute('alttext') || node.getAttribute('aria-label')) || ''
  if (!src.trim()) return null
  const parentDisplay = node.parentElement && /\bkatex-display\b/.test(String(node.parentElement.className || ''))
  if (isDisplay || parentDisplay) return `\n\n$$\n${src.trim()}\n$$\n\n`
  return `$${src.trim()}$`
}

function codeLang(pre: Element, code: Element | null): string {
  const fromCls = /language-([A-Za-z0-9_+#-]+)/.exec(String((code as HTMLElement | null)?.className || ''))?.[1]
  if (fromCls) return fromCls
  const dl = pre.getAttribute('data-language') || code?.getAttribute('data-language')
  if (dl) return dl
  const host = pre.closest('code-block, .code-block, [class*="code-block"]') || pre.parentElement?.parentElement || pre
  const deco = host.querySelector('.code-block-decoration span, .code-block-decoration, [class*="code-block__header"], [class*="codeblock-header"]') ||
    // ChatGPT：pre 内顶部标签
    pre.querySelector('div > div:first-child > span, div[class*="flex"] > span')
  const t = (deco?.textContent || '').trim()
  if (t && t.length < 24 && /^[A-Za-z0-9_+#.\- ]+$/.test(t)) return t.toLowerCase().replace(/\s+/g, '-')
  return ''
}

function codeText(pre: Element): string {
  const code = pre.querySelector('code')
  if (code) return code.textContent || ''
  // 部分平台（ChatGPT cm-editor）用多行 div
  const lines = qsa('.cm-line', pre)
  if (lines.length) return lines.map((l) => l.textContent || '').join('\n')
  return pre.textContent || ''
}

/* ------------------------------------------------------------------ DOM → Markdown */

function tableMd(tbl: Element, ctx: MdCtx): string {
  const trs = qsa('tr', tbl)
  if (!trs.length) return ''
  const rows = trs.map((tr) => Array.from(tr.children).map((c) => nodeMd(c, ctx).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim()))
  const cols = Math.max(...rows.map((r) => r.length), 1)
  const pad = (r: string[]): string[] => Array.from({ length: cols }, (_, i) => r[i] || '')
  const body = rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`).join('\n')
  return `\n\n| ${pad(rows[0]!).join(' | ')} |\n| ${Array.from({ length: cols }, () => '---').join(' | ')} |${body ? '\n' + body : ''}\n\n`
}

interface MdCtx {
  site: Site | null
  depth: number
}

export function isIgnored(el: Element, site: Site | null): boolean {
  if ((el as HTMLElement).dataset?.lizhiSkip !== undefined) return true
  if (!site) return false
  for (const s of site.ignore) {
    try {
      if (el.matches(s)) {
        // 按钮里包着正文图片 / 代码块时不跳过（例如可点击放大的生成图）
        if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && el.querySelector('img') && contentImage(el.querySelector('img')!)) return false
        return true
      }
    } catch {
      /* 非法选择器 */
    }
  }
  return false
}

export function nodeMd(node: Node, ctx: MdCtx): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue || '').replace(/\u200b/g, '')
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as Element
  const tag = el.tagName.toUpperCase()
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return ''
  const tex = mathTex(el)
  if (tex !== null) return tex
  if (isIgnored(el, ctx.site)) return ''
  // 页面内组件不读成文字（组件以网络流数据为准）
  if (isCustomWidget(el, ctx.site)) return ''
  if (tag === 'SVG' || tag === 'IMG' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'VIDEO' || tag === 'AUDIO') return ''
  if (tag === 'BR') return '\n'
  if (tag === 'HR') return '\n\n---\n\n'
  if (tag === 'PRE') {
    const raw = codeText(el).replace(/^\n+|\n+$/g, '')
    const fence = raw.includes('```') ? '````' : '```'
    return `\n\n${fence}${codeLang(el, el.querySelector('code'))}\n${raw}\n${fence}\n\n`
  }
  if (tag === 'CODE') return '`' + (el.textContent || '').replace(/`/g, '\\`') + '`'
  if (tag === 'TABLE') return tableMd(el, ctx)
  if (tag === 'UL' || tag === 'OL') {
    const start = Number(el.getAttribute('start') || 1)
    const items = Array.from(el.children)
      .filter((c) => c.tagName === 'LI')
      .map((li, i) => {
        const prefix = tag === 'OL' ? `${start + i}. ` : '- '
        const inner = Array.from(li.childNodes)
          .map((c) => nodeMd(c, { ...ctx, depth: ctx.depth + 1 }))
          .join('')
          .trim()
          .replace(/\n{2,}/g, '\n')
          .replace(/\n/g, '\n' + '  '.repeat(ctx.depth + 1))
        const checkbox = li.querySelector(':scope > input[type="checkbox"]') as HTMLInputElement | null
        return `${'  '.repeat(ctx.depth)}${prefix}${checkbox ? (checkbox.checked ? '[x] ' : '[ ] ') : ''}${inner}`
      })
    return `\n\n${items.join('\n')}\n\n`
  }
  const inner = Array.from(el.childNodes).map((c) => nodeMd(c, ctx)).join('')
  if (/^H[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${inner.trim()}\n\n`
  if (tag === 'STRONG' || tag === 'B') return inner.trim() ? `**${inner.trim()}**` : ''
  if (tag === 'EM' || tag === 'I') return inner.trim() ? `*${inner.trim()}*` : ''
  if (tag === 'DEL' || tag === 'S') return inner.trim() ? `~~${inner.trim()}~~` : ''
  if (tag === 'SUP' && /^\d+$/.test(inner.trim())) return `<sup>${inner.trim()}</sup>`
  if (tag === 'BLOCKQUOTE') return `\n\n${inner.trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`
  if (tag === 'A') {
    const href = el.getAttribute('href') || ''
    const abs = absUrl(href)
    return /^https?:\/\//i.test(abs) && inner.trim() ? `[${inner.trim().replace(/[[\]]/g, '')}](${abs.replace(/\)/g, '%29')})` : inner
  }
  if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'FIGURE' || tag === 'FIGCAPTION' || tag === 'DETAILS' || tag === 'SUMMARY' || tag.includes('-')) {
    return inner.trim() ? `\n\n${inner.trim()}\n\n` : ''
  }
  return inner
}

export function tidyMd(s: string): string {
  return s.replace(/\n[ \t]+(?=\n)/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function elementMd(el: Element, site: Site | null): string {
  return tidyMd(nodeMd(el, { site, depth: 0 }))
}

/* ------------------------------------------------------------------ 链接 / 图片 */

function absUrl(u: string): string {
  try {
    return new URL(u, location.href).href
  } catch {
    return ''
  }
}

function contentImage(img: HTMLImageElement): boolean {
  const r = img.getBoundingClientRect()
  const big = (r.width >= 48 && r.height >= 48) || (img.naturalWidth >= 96 && img.naturalHeight >= 96)
  if (!big) return false
  const hint = `${img.getAttribute('alt') || ''} ${typeof img.className === 'string' ? img.className : ''}`
  if (SKIP_IMG_RE.test(hint) && r.width < 96) return false
  return true
}

/* ------------------------------------------------------------------ 页面内组件识别（通用规则） */

/** 页面浮层（思考浮层、提示气泡、弹出层、消息条）：不是回复内容，不当组件 */
const OVERLAY_TAG_RE = /overlay|tooltip|popover|popup|snack-?bar|toast/i
const OVERLAY_ROLES = new Set(['tooltip', 'dialog', 'alertdialog', 'status', 'alert'])
/** 组件内的可交互部件：标签页、单选组、滑块、按下态按钮 */
export const INTERACTIVE_SEL = '[role="tablist"], [role="tab"], [role="radiogroup"], [role="radio"], [role="slider"], [aria-pressed]'
const PROSE_SEL = 'pre, table, p, ul, ol, h1, h2, h3'

export function isOverlayLike(info: { tag: string; role?: string | null; position?: string }): boolean {
  if (OVERLAY_TAG_RE.test(info.tag)) return true
  if (info.role && OVERLAY_ROLES.has(info.role.toLowerCase())) return true
  return info.position === 'fixed'
}

/** 组件判定需要的元素特征（便于脱离 DOM 单测） */
export interface ComponentInfo {
  tag: string
  role?: string | null
  /** 计算后的 position */
  position?: string
  /** 站点登记为「直接下钻」的元素 */
  transparent: boolean
  visible: boolean
  width: number
  height: number
  /** 含段落 / 列表 / 表格 / 标题 / 代码 */
  hasProse: boolean
  /** 含代码块或大标题（像一整段回复而不是卡片） */
  hasLongProse: boolean
  /** 含标签页 / 单选组 / 滑块 / 按下态按钮 */
  interactive: boolean
  /** 文字长度 */
  textLen: number
}

/**
 * 自定义元素是否是页面内组件（不读成文字，组件以网络流数据为准）：
 *   - 浮层（标签名含 overlay/tooltip/popover/snackbar…、role=tooltip/status…、position:fixed）不算；
 *   - 不含正文结构的可见自定义元素算（原规则）；
 *   - 含正文结构但带标签页 / 单选组等交互部件、且不像整段回复（无代码块 / 大标题、文字 ≤2000）的也算。
 */
export function componentVerdict(i: ComponentInfo): boolean {
  const tag = i.tag.toLowerCase()
  if (!tag.includes('-') || i.transparent) return false
  if (isOverlayLike({ tag, ...(i.role !== undefined ? { role: i.role } : {}), ...(i.position !== undefined ? { position: i.position } : {}) })) return false
  if (!i.visible || i.width < 60 || i.height < 24) return false
  if (!i.hasProse) return true
  return i.interactive && !i.hasLongProse && i.textLen <= 2000
}

function isCustomWidget(el: Element, site: Site | null): boolean {
  const tag = el.tagName.toLowerCase()
  if (!tag.includes('-')) return false
  if (site && site.transparent.includes(tag)) return false
  if (site?.widgets?.includes(tag)) return true
  if (OVERLAY_TAG_RE.test(tag)) return false
  const r = el.getBoundingClientRect()
  return componentVerdict({
    tag,
    role: el.getAttribute('role'),
    position: getComputedStyle(el).position,
    transparent: false,
    visible: visible(el),
    width: r.width,
    height: r.height,
    hasProse: !!el.querySelector(PROSE_SEL),
    hasLongProse: !!el.querySelector('pre, h1, h2'),
    interactive: !!el.querySelector(INTERACTIVE_SEL),
    textLen: ((el as HTMLElement).innerText || '').length
  })
}

/** 只保留字母数字与 CJK（用于文本覆盖比较与锚点定位） */
export function normText(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}
