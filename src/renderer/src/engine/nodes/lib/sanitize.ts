/**
 * HTML / SVG 净化（纯字符串实现，不依赖 DOM，可在 node 单测）。
 *
 * 规则：
 * - 整段删除：script / noscript / iframe / frame / frameset / object / embed / applet / base / meta / link / template / portal
 * - 删除所有 on* 事件属性、srcdoc、formaction 等
 * - URL 属性（href/src/xlink:href/action/poster/background/data/srcset/...）禁止 javascript: / vbscript: / data:（data:image/* 除外，但 data:image/svg+xml 只允许出现在 img src）
 * - SVG 的 animate/set 若改写 href 或值里含 javascript: → 删除；<use> 只允许 # 片段引用
 * - style 属性 / <style> 中的 expression() 与 javascript: 去掉
 * - 注释、<!DOCTYPE>、CDATA、处理指令丢弃
 */

const DROP_WITH_CONTENT = new Set(['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'template', 'portal', 'xmp', 'plaintext'])
const DROP_TAG = new Set(['base', 'meta', 'link', 'param'])
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'background', 'data', 'cite', 'longdesc', 'lowsrc', 'dynsrc', 'ping', 'manifest', 'codebase', 'archive', 'itemtype'])
const DROP_ATTRS = new Set(['srcdoc', 'formaction', 'http-equiv', 'nonce', 'integrity'])
const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

export interface SanitizeOptions {
  /** 保留 <style> 元素（快照 / SVG 需要） */
  allowStyle?: boolean
  /** 保留 <form>（会去掉 action） */
  allowForms?: boolean
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: ' ', lpar: '(', rpar: ')' }

/** 解码 HTML 实体（用于判断 URL 协议） */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
    }
    const v = ENTITY[e.toLowerCase()]
    return v !== undefined ? v : m
  })
}

const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 判断 URL 是否安全 */
export function isSafeUrl(raw: string, opts: { tag?: string; attr?: string } = {}): boolean {
  // eslint-disable-next-line no-control-regex
  const v = decodeEntities(raw).replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase()
  if (!v) return true
  const m = /^([a-z][a-z0-9+.-]*):/.exec(v)
  if (!m) return true // 相对地址 / 片段
  const scheme = m[1]
  if (scheme === 'javascript' || scheme === 'vbscript' || scheme === 'livescript') return false
  if (scheme === 'data') {
    if (/^data:image\/svg\+xml/.test(v)) return opts.tag === 'img' || opts.tag === 'image' || opts.tag === 'source'
    return /^data:(image|video|audio|font)\//.test(v) || /^data:application\/(font|x-font)/.test(v)
  }
  return ['http', 'https', 'mailto', 'tel', 'lizhi-asset', 'blob', 'about'].includes(scheme)
}

/** 净化 CSS 文本（style 属性或 <style> 内容） */
export function sanitizeCss(css: string): string {
  return css
    .replace(/expression\s*\(/gi, 'x(')
    .replace(/(?:java|vb)script\s*:/gi, '')
    .replace(/-moz-binding\s*:[^;}]*/gi, '')
    .replace(/behavior\s*:[^;}]*/gi, '')
    .replace(/@import\s+(?:url\()?\s*['"]?(?!lizhi-asset:)[^;]*;?/gi, '')
}

interface Attr {
  name: string
  value: string | null
}

function parseAttrs(s: string): Attr[] {
  const attrs: Attr[] = []
  let i = 0
  while (i < s.length) {
    while (i < s.length && /[\s/]/.test(s[i])) i++
    if (i >= s.length) break
    let name = ''
    while (i < s.length && !/[\s=/>]/.test(s[i])) name += s[i++]
    while (i < s.length && /\s/.test(s[i])) i++
    let value: string | null = null
    if (s[i] === '=') {
      i++
      while (i < s.length && /\s/.test(s[i])) i++
      const q = s[i]
      if (q === '"' || q === "'") {
        const end = s.indexOf(q, i + 1)
        value = end === -1 ? s.slice(i + 1) : s.slice(i + 1, end)
        i = end === -1 ? s.length : end + 1
      } else {
        let v = ''
        while (i < s.length && !/[\s>]/.test(s[i])) v += s[i++]
        value = v
      }
    }
    if (name) attrs.push({ name, value })
  }
  return attrs
}

/** 找到标签结束的 '>'（跳过引号内的 >） */
function findTagEnd(src: string, from: number): number {
  let q: string | null = null
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    if (q) {
      if (c === q) q = null
    } else if (c === '"' || c === "'") q = c
    else if (c === '>') return i
  }
  return -1
}

function cleanAttrs(tag: string, attrs: Attr[]): Attr[] | null {
  const out: Attr[] = []
  for (const a of attrs) {
    const n = a.name.toLowerCase()
    if (n.startsWith('on')) continue
    if (DROP_ATTRS.has(n)) continue
    if (!/^[a-z_:][\w:.-]*$/i.test(n)) continue
    let v = a.value
    if (v !== null) {
      if (URL_ATTRS.has(n) || n.endsWith(':href')) {
        if (!isSafeUrl(v, { tag, attr: n })) continue
        if (tag === 'use' && (n === 'href' || n === 'xlink:href') && !decodeEntities(v).trim().startsWith('#')) continue
      }
      if (n === 'srcset') {
        const ok = v.split(',').every((part) => isSafeUrl(part.trim().split(/\s+/)[0] || '', { tag, attr: 'src' }))
        if (!ok) continue
      }
      if (n === 'style') v = sanitizeCss(v)
      // SVG 动画改写 href / 值中含脚本协议
      if ((tag === 'animate' || tag === 'set' || tag === 'animatetransform' || tag === 'animatemotion') && /(?:java|vb)script:/i.test(decodeEntities(v).replace(/\s/g, ''))) return null
      if ((tag === 'animate' || tag === 'set') && n === 'attributename' && /href|^on/i.test(v)) return null
      if (/(?:java|vb)script:/i.test(decodeEntities(v).replace(/[\s\u0000-\u001f]/g, '')) && (n === 'values' || n === 'to' || n === 'from' || n === 'by')) return null
    }
    out.push({ name: a.name, value: v })
  }
  if (tag === 'form') return out.filter((a) => a.name.toLowerCase() !== 'action')
  return out
}

/**
 * 净化 HTML（含内联 SVG）。返回可安全赋给 innerHTML 的字符串。
 */
export function sanitizeHtml(src: string, opts: SanitizeOptions = {}): string {
  let out = ''
  let i = 0
  const n = src.length
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt === -1) {
      out += src.slice(i)
      break
    }
    out += src.slice(i, lt)
    i = lt
    // 注释 / doctype / cdata / 处理指令
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      i = end === -1 ? n : end + 3
      continue
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i)
      // CDATA 内容按文本保留（转义）
      const body = src.slice(i + 9, end === -1 ? n : end)
      out += body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      i = end === -1 ? n : end + 3
      continue
    }
    if (src[i + 1] === '!' || src[i + 1] === '?') {
      const end = src.indexOf('>', i)
      i = end === -1 ? n : end + 1
      continue
    }
    const closing = src[i + 1] === '/'
    const nameMatch = /^[a-zA-Z][\w:-]*/.exec(src.slice(i + (closing ? 2 : 1), i + (closing ? 2 : 1) + 64))
    if (!nameMatch) {
      // 不是标签，按文本转义
      out += '&lt;'
      i++
      continue
    }
    const rawName = nameMatch[0]
    const tag = rawName.toLowerCase()
    const end = findTagEnd(src, i + 1)
    if (end === -1) {
      // 残缺标签直接丢弃
      break
    }
    if (closing) {
      if (!DROP_WITH_CONTENT.has(tag) && !DROP_TAG.has(tag) && !(tag === 'style' && !opts.allowStyle) && !(tag === 'form' && !opts.allowForms)) {
        out += `</${rawName}>`
      }
      i = end + 1
      continue
    }
    const inner = src.slice(i + 1 + rawName.length, end)
    const selfClose = /\/\s*$/.test(inner)
    if (DROP_WITH_CONTENT.has(tag) || (tag === 'style' && !opts.allowStyle)) {
      // 跳过直到对应的闭合标签（不区分大小写）
      const re = new RegExp(`</${tag}\\s*>`, 'i')
      const rest = src.slice(end + 1)
      const isVoid = VOID.has(tag) || tag === 'frame'
      const m = selfClose || isVoid ? null : re.exec(rest)
      i = selfClose || isVoid ? end + 1 : m ? end + 1 + m.index + m[0].length : n
      continue
    }
    if (DROP_TAG.has(tag) || (tag === 'form' && !opts.allowForms)) {
      i = end + 1
      continue
    }
    if (tag === 'style') {
      const m = /<\/style\s*>/i.exec(src.slice(end + 1))
      const body = src.slice(end + 1, m ? end + 1 + m.index : n)
      out += `<style>${sanitizeCss(body).replace(/<\/?style/gi, '')}</style>`
      i = m ? end + 1 + m.index + m[0].length : n
      continue
    }
    const attrs = cleanAttrs(tag, parseAttrs(selfClose ? inner.replace(/\/\s*$/, '') : inner))
    if (attrs === null) {
      // 危险的 SVG 动画元素：连同内容一起丢弃
      if (!selfClose) {
        const m = new RegExp(`</${tag}\\s*>`, 'i').exec(src.slice(end + 1))
        i = m ? end + 1 + m.index + m[0].length : end + 1
      } else i = end + 1
      continue
    }
    const attrStr = attrs.map((a) => (a.value === null ? ` ${a.name}` : ` ${a.name}="${escAttr(decodeAttrForReEscape(a.value))}"`)).join('')
    out += `<${rawName}${attrStr}${selfClose && !VOID.has(tag) ? ' /' : ''}>`
    i = end + 1
  }
  return out
}

/** 属性原值里可能已有实体，先解码再统一转义，避免 &amp;amp; */
function decodeAttrForReEscape(v: string): string {
  return v.replace(/&(amp|quot|lt|gt|#39|apos);/g, (_m, e: string) => ({ amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'", apos: "'" })[e] ?? _m)
}

/** 净化 SVG 源码：只保留从第一个 <svg 开始的内容 */
export function sanitizeSvg(src: string): string {
  const start = src.search(/<svg[\s>]/i)
  const body = start >= 0 ? src.slice(start) : src
  return sanitizeHtml(body, { allowStyle: true })
}
