/**
 * 轻量 JSX 转换器（离线可用，不依赖 Babel）。
 *
 * 输出：JSX → __h(tag, props, ...children)；片段 → __h(__Frag, null, ...)。
 * 处理：字符串 / 模板字符串（含 ${} 中的 JSX）/ 注释 / 正则字面量 / 属性展开 / 嵌套表达式。
 * 不处理 TypeScript 类型注解（遇到语法错误时，沙箱在联网模式下会退回 Babel）。
 */

const KEYWORDS_BEFORE_EXPR = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'extends', 'default'
])

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", copy: '©', reg: '®', trade: '™', times: '×', divide: '÷',
  middot: '·', hellip: '…', mdash: '—', ndash: '–', rarr: '→', larr: '←', uarr: '↑', darr: '↓', bull: '•', deg: '°', plusmn: '±',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', hearts: '♥', check: '✓', infin: '∞', le: '≤', ge: '≥', ne: '≠'
}

function decodeJsxEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return NAMED_ENTITIES[e] ?? m
  })
}

/** Babel 同款 JSX 文本空白规则 */
function cleanJsxText(text: string): string {
  const lines = text.split(/\r\n|\n|\r/)
  let lastNonEmpty = 0
  lines.forEach((l, i) => {
    if (/[^ \t]/.test(l)) lastNonEmpty = i
  })
  let str = ''
  lines.forEach((line, i) => {
    const isFirst = i === 0
    const isLast = i === lines.length - 1
    let t = line.replace(/\t/g, ' ')
    if (!isFirst) t = t.replace(/^[ ]+/, '')
    if (!isLast) t = t.replace(/[ ]+$/, '')
    if (t) {
      if (i !== lastNonEmpty) t += ' '
      str += t
    }
  })
  return str
}

export class JsxSyntaxError extends Error {}

type Prev = 'start' | 'punct-expr' | 'punct-end' | 'word' | 'keyword' | 'value'

class JsxTransformer {
  private i = 0
  constructor(private s: string) {}

  run(): string {
    const out = this.code(false)
    if (this.i < this.s.length) throw new JsxSyntaxError(`意外的字符 "${this.s[this.i]}"（位置 ${this.i}）`)
    return out
  }

  private err(msg: string): never {
    const before = this.s.slice(0, this.i)
    const line = before.split('\n').length
    throw new JsxSyntaxError(`${msg}（第 ${line} 行）`)
  }

  /** 扫描普通 JS；stopAtBrace=true 时在未配对的 } 处返回（不消费） */
  private code(stopAtBrace: boolean): string {
    const s = this.s
    let out = ''
    let depth = 0
    let prev: Prev = 'start'
    const exprAllowed = () => prev === 'start' || prev === 'punct-expr' || prev === 'keyword'
    while (this.i < s.length) {
      const c = s[this.i]
      const c2 = s[this.i + 1]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        out += c
        this.i++
        continue
      }
      if (c === '/' && c2 === '/') {
        const end = s.indexOf('\n', this.i)
        const stop = end === -1 ? s.length : end
        out += s.slice(this.i, stop)
        this.i = stop
        continue
      }
      if (c === '/' && c2 === '*') {
        const end = s.indexOf('*/', this.i + 2)
        const stop = end === -1 ? s.length : end + 2
        out += s.slice(this.i, stop)
        this.i = stop
        continue
      }
      if (c === '"' || c === "'") {
        out += this.readString(c)
        prev = 'value'
        continue
      }
      if (c === '`') {
        out += this.readTemplate()
        prev = 'value'
        continue
      }
      if (c === '/' && exprAllowed()) {
        out += this.readRegex()
        prev = 'value'
        continue
      }
      if (c === '<' && exprAllowed() && (c2 === '>' || /[A-Za-z_$]/.test(c2 ?? ''))) {
        out += this.element()
        prev = 'value'
        continue
      }
      if (c === '{') {
        depth++
        out += c
        this.i++
        prev = 'punct-expr'
        continue
      }
      if (c === '}') {
        if (depth === 0 && stopAtBrace) return out
        depth--
        out += c
        this.i++
        prev = 'punct-expr'
        continue
      }
      if (/[A-Za-z_$\u00c0-\uffff]/.test(c)) {
        let w = ''
        while (this.i < s.length && /[\w$\u00c0-\uffff]/.test(s[this.i])) w += s[this.i++]
        out += w
        prev = KEYWORDS_BEFORE_EXPR.has(w) ? 'keyword' : 'word'
        continue
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(c2 ?? ''))) {
        let w = ''
        while (this.i < s.length && /[\w.]/.test(s[this.i])) w += s[this.i++]
        out += w
        prev = 'value'
        continue
      }
      out += c
      this.i++
      prev = c === ')' || c === ']' ? 'punct-end' : 'punct-expr'
      // ++ / -- 后缀：之后不是表达式开头
      if ((c === '+' || c === '-') && s[this.i - 2] === c && (prev as Prev) === 'punct-expr') prev = 'punct-end'
    }
    if (stopAtBrace) this.err('缺少 }')
    return out
  }

  private readString(q: string): string {
    const s = this.s
    let j = this.i + 1
    while (j < s.length && s[j] !== q) {
      if (s[j] === '\\') j++
      else if (s[j] === '\n') break
      j++
    }
    const out = s.slice(this.i, j + 1)
    this.i = j + 1
    return out
  }

  private readTemplate(): string {
    const s = this.s
    let out = '`'
    this.i++
    while (this.i < s.length) {
      const c = s[this.i]
      if (c === '\\') {
        out += s.slice(this.i, this.i + 2)
        this.i += 2
        continue
      }
      if (c === '`') {
        out += '`'
        this.i++
        return out
      }
      if (c === '$' && s[this.i + 1] === '{') {
        out += '${'
        this.i += 2
        out += this.code(true)
        if (s[this.i] !== '}') this.err('模板字符串缺少 }')
        out += '}'
        this.i++
        continue
      }
      out += c
      this.i++
    }
    this.err('模板字符串未闭合')
  }

  private readRegex(): string {
    const s = this.s
    let j = this.i + 1
    let inClass = false
    while (j < s.length) {
      const c = s[j]
      if (c === '\\') {
        j += 2
        continue
      }
      if (c === '\n') break
      if (inClass) {
        if (c === ']') inClass = false
      } else if (c === '[') inClass = true
      else if (c === '/') break
      j++
    }
    j++
    while (j < s.length && /[a-z]/i.test(s[j])) j++
    const out = s.slice(this.i, j)
    this.i = j
    return out
  }

  private skipWs() {
    const s = this.s
    while (this.i < s.length) {
      if (/\s/.test(s[this.i])) this.i++
      else if (s[this.i] === '/' && s[this.i + 1] === '*') {
        const e = s.indexOf('*/', this.i + 2)
        this.i = e === -1 ? s.length : e + 2
      } else if (s[this.i] === '/' && s[this.i + 1] === '/') {
        const e = s.indexOf('\n', this.i)
        this.i = e === -1 ? s.length : e + 1
      } else break
    }
  }

  private readName(): string {
    let n = ''
    while (this.i < this.s.length && /[\w$.:-]/.test(this.s[this.i])) n += this.s[this.i++]
    return n
  }

  /** 解析一个 JSX 元素（当前位置为 <） */
  private element(): string {
    const s = this.s
    this.i++ // <
    this.skipWs()
    if (s[this.i] === '>') {
      this.i++
      const children = this.children('')
      return `__h(__Frag, null${children.map((c) => ', ' + c).join('')})`
    }
    const name = this.readName()
    if (!name) this.err('JSX 标签名缺失')
    const props: string[] = []
    let selfClose = false
    for (;;) {
      this.skipWs()
      const c = s[this.i]
      if (c === undefined) this.err(`<${name}> 未闭合`)
      if (c === '/' && s[this.i + 1] === '>') {
        this.i += 2
        selfClose = true
        break
      }
      if (c === '>') {
        this.i++
        break
      }
      if (c === '{') {
        this.i++
        this.skipWs()
        if (!s.startsWith('...', this.i)) this.err('JSX 属性展开需要 ...')
        this.i += 3
        const expr = this.code(true)
        this.i++
        props.push(`...(${expr.trim()})`)
        continue
      }
      const attr = this.readName()
      if (!attr) this.err(`无法解析 <${name}> 的属性`)
      this.skipWs()
      let value = 'true'
      if (s[this.i] === '=') {
        this.i++
        this.skipWs()
        const q = s[this.i]
        if (q === '"' || q === "'") {
          const end = s.indexOf(q, this.i + 1)
          if (end === -1) this.err('属性值未闭合')
          value = JSON.stringify(decodeJsxEntities(s.slice(this.i + 1, end)))
          this.i = end + 1
        } else if (q === '{') {
          this.i++
          const expr = this.code(true)
          this.i++
          if (!expr.replace(/\/\*[\s\S]*?\*\//g, '').trim()) this.err('JSX 属性表达式为空')
          value = `(${expr.trim()})`
        } else if (q === '<') {
          value = this.element()
        } else this.err('无法解析属性值')
      }
      const key = /^[A-Za-z_$][\w$]*$/.test(attr) ? attr : JSON.stringify(attr)
      props.push(`${key}: ${value}`)
    }
    const children = selfClose ? [] : this.children(name)
    const intrinsic = /^[a-z]/.test(name) && !name.includes('.')
    const tag = intrinsic ? JSON.stringify(name) : name
    const propStr = props.length ? `{${props.join(', ')}}` : 'null'
    return `__h(${tag}, ${propStr}${children.map((c) => ', ' + c).join('')})`
  }

  private children(name: string): string[] {
    const s = this.s
    const out: string[] = []
    while (this.i < s.length) {
      if (s[this.i] === '<' && s[this.i + 1] === '/') {
        this.i += 2
        this.skipWs()
        const close = this.readName()
        this.skipWs()
        if (s[this.i] !== '>') this.err(`</${close}> 缺少 >`)
        this.i++
        if (close !== name) this.err(`标签不匹配：<${name || ''}> 与 </${close}>`)
        return out
      }
      if (s[this.i] === '<') {
        out.push(this.element())
        continue
      }
      if (s[this.i] === '{') {
        this.i++
        const expr = this.code(true)
        this.i++
        const bare = expr.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim()
        if (bare) out.push(`(${expr})`)
        continue
      }
      let j = this.i
      while (j < s.length && s[j] !== '<' && s[j] !== '{') j++
      const text = cleanJsxText(s.slice(this.i, j))
      if (text) out.push(JSON.stringify(decodeJsxEntities(text)))
      this.i = j
    }
    this.err(`<${name || '>'}> 未闭合`)
  }
}

/** 把 JSX 源码转换为普通 JS（保留 import/export，交给 rewriteModules 处理） */
export function transformJsx(src: string): string {
  return new JsxTransformer(src).run()
}

/**
 * 把 ES 模块语法改写为沙箱里可执行的函数体。
 * 注意：此函数会被 toString() 注入沙箱（Babel 回退路径），必须自包含、不引用外部变量。
 */
export function rewriteModules(code: string): { code: string; mods: string[]; candidates: string[] } {
  const mods: string[] = []
  let n = 0
  let tail = ''
  const ref = (m: string) => {
    if (mods.indexOf(m) < 0) mods.push(m)
    return '__mod(' + JSON.stringify(m) + ')'
  }
  // import type ... / export type ...
  code = code.replace(/(^|\n)[ \t]*(?:import|export)\s+type\s+[^;\n]*;?/g, '$1')
  // import 'x' / import "./style.css"
  code = code.replace(/(^|\n)[ \t]*import\s+(['"])([^'"\n]+)\2[ \t]*;?/g, (_m, p: string, _q: string, m: string) => {
    if (/\.(css|scss|less)$/.test(m)) return p
    return p + ref(m) + ';'
  })
  // import X, { a, b as c } from 'm' / import * as X from 'm'
  code = code.replace(/(^|\n)[ \t]*import\s+([\w$*\s{},]+?)\s+from\s+(['"])([^'"\n]+)\3[ \t]*;?/g, (_m, p: string, clause: string, _q: string, m: string) => {
    if (/\.(css|scss|less)$/.test(m)) return p
    const tmp = '__m' + n++
    let out = 'const ' + tmp + ' = ' + ref(m) + ';'
    const named = /\{([\s\S]*)\}/.exec(clause)
    const rest = clause
      .replace(/\{[\s\S]*\}/, '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    rest.forEach((r) => {
      const ns = /^\*\s*as\s+([\w$]+)$/.exec(r)
      if (ns) out += ' const ' + ns[1] + ' = ' + tmp + ';'
      else out += ' const ' + r + ' = __default(' + tmp + ');'
    })
    if (named) {
      const items = named[1]
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x && !/^type\s/.test(x))
        .map((x) => {
          const parts = x.split(/\s+as\s+/)
          return parts[1] ? parts[0] + ': ' + parts[1] : parts[0]
        })
      if (items.length) out += ' const { ' + items.join(', ') + ' } = ' + tmp + ';'
    }
    return p + out
  })
  // export default function Name / class Name
  code = code.replace(/(^|\n)([ \t]*)export\s+default\s+((?:async\s+)?function\s*\*?\s*|class\s+)([A-Za-z_$][\w$]*)/g, (_m, p: string, ind: string, kw: string, name: string) => {
    tail += '\n__exports.default = ' + name + ';'
    return p + ind + kw + name
  })
  // export { A as default, B }
  code = code.replace(/(^|\n)[ \t]*export\s*\{([^}]*)\}\s*(?:from\s+(['"])([^'"\n]+)\3)?\s*;?/g, (_m, p: string, body: string, _q: string, from: string) => {
    let out = p
    body.split(',').forEach((x) => {
      const parts = x.trim().split(/\s+as\s+/)
      if (parts[1] === 'default') out += '__exports.default = ' + (from ? ref(from) + '.' + parts[0] : parts[0]) + ';'
    })
    return out
  })
  // export default <表达式>
  code = code.replace(/(^|\n)([ \t]*)export\s+default\s+/g, '$1$2__exports.default = ')
  // export const / function / class / let / var
  code = code.replace(/(^|\n)([ \t]*)export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\b)/g, '$1$2')
  // 候选组件名：大写开头的函数 / 常量
  const candidates: string[] = []
  const re = /(?:^|\n)[ \t]*(?:(?:async\s+)?function\s+([A-Z][\w$]*)|(?:const|let|var)\s+([A-Z][\w$]*)\s*=)/g
  let mm: RegExpExecArray | null
  while ((mm = re.exec(code))) {
    const name = mm[1] || mm[2]
    if (candidates.indexOf(name) < 0) candidates.push(name)
  }
  return { code: code + tail, mods: mods, candidates: candidates }
}
