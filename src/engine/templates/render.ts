/**
 * 模板绑定器（纯字符串，无 DOM，主进程 / 渲染进程 / 单测通用）。
 *
 * 骨架语法（类 Mustache，只有这几样）：
 *   {{a.b}}                 取值并做 HTML 转义（文本和属性值里都可用）；undefined / null / false 输出空
 *   {{#each list}}…{{/each}} 重复区：里面的路径先在当前项上找，找不到再往外层找；{{.}} 是当前项，{{@index}} 是序号
 *   {{#if x}}…{{else}}…{{/if}}、{{#unless x}}…{{/unless}}  条件区（空数组算假）
 * 不支持输出未转义的 HTML：值一律转义，数据里的文字不会变成标签。
 */

type Node =
  | { t: 'text'; v: string }
  | { t: 'var'; path: string }
  | { t: 'each'; path: string; body: Node[] }
  | { t: 'if'; path: string; neg: boolean; body: Node[]; alt: Node[] }

const TAG_RE = /\{\{\s*([#/]?)([\w.@]+|else|\.)?\s*([\w.@]*)\s*\}\}/g

/** 编译骨架；语法错误（区块没闭合 / 错位）直接抛出，开发期就能发现 */
export function compileTemplate(src: string): Node[] {
  const root: Node[] = []
  const stack: { node: Extract<Node, { t: 'each' } | { t: 'if' }> | null; out: Node[]; inAlt: boolean }[] = [{ node: null, out: root, inAlt: false }]
  let last = 0
  const top = (): (typeof stack)[number] => stack[stack.length - 1]!
  const push = (n: Node): void => {
    const f = top()
    if (f.node && f.node.t === 'if' && f.inAlt) f.node.alt.push(n)
    else f.out.push(n)
  }
  TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_RE.exec(src))) {
    if (m.index > last) push({ t: 'text', v: src.slice(last, m.index) })
    last = m.index + m[0].length
    const [, sigil, word = '', arg = ''] = m
    if (sigil === '#') {
      if (word !== 'each' && word !== 'if' && word !== 'unless') throw new Error(`模板区块不认识：${m[0]}`)
      if (!arg) throw new Error(`模板区块缺路径：${m[0]}`)
      const node: Extract<Node, { t: 'each' } | { t: 'if' }> = word === 'each' ? { t: 'each', path: arg, body: [] } : { t: 'if', path: arg, neg: word === 'unless', body: [], alt: [] }
      push(node)
      stack.push({ node, out: node.body, inAlt: false })
    } else if (sigil === '/') {
      const f = stack.pop()
      const want = word === 'each' ? 'each' : 'if'
      if (!f || !f.node || f.node.t !== want) throw new Error(`模板区块错位：${m[0]}`)
    } else if (word === 'else') {
      const f = top()
      if (!f.node || f.node.t !== 'if') throw new Error('模板 {{else}} 不在 {{#if}} 里')
      f.inAlt = true
    } else push({ t: 'var', path: word })
  }
  if (last < src.length) push({ t: 'text', v: src.slice(last) })
  if (stack.length !== 1) throw new Error('模板区块没闭合')
  return root
}

export function escapeHtml(v: unknown): string {
  if (v === undefined || v === null || v === false) return ''
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

type Scope = { v: unknown; index: number }

function lookup(path: string, scopes: Scope[]): unknown {
  if (path === '.' || path === 'this') return scopes[scopes.length - 1]!.v
  if (path === '@index') return scopes[scopes.length - 1]!.index
  const keys = path.split('.')
  for (let i = scopes.length - 1; i >= 0; i--) {
    let cur: unknown = scopes[i]!.v
    if (!cur || typeof cur !== 'object' || !(keys[0]! in (cur as object))) continue
    for (const k of keys) {
      if (cur === null || cur === undefined) return undefined
      cur = (cur as Record<string, unknown>)[k]
    }
    return cur
  }
  return undefined
}

const truthy = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : !!v)

function run(nodes: Node[], scopes: Scope[]): string {
  let out = ''
  for (const n of nodes) {
    if (n.t === 'text') out += n.v
    else if (n.t === 'var') out += escapeHtml(lookup(n.path, scopes))
    else if (n.t === 'each') {
      const list = lookup(n.path, scopes)
      if (Array.isArray(list)) list.forEach((item, index) => (out += run(n.body, [...scopes, { v: item, index }])))
    } else {
      const ok = truthy(lookup(n.path, scopes)) !== n.neg
      out += run(ok ? n.body : n.alt, scopes)
    }
  }
  return out
}

const cache = new Map<string, Node[]>()

/** 骨架 + 显示值 → HTML（骨架编译结果按源码缓存） */
export function renderTemplate(src: string, vm: object): string {
  let ast = cache.get(src)
  if (!ast) {
    ast = compileTemplate(src)
    cache.set(src, ast)
  }
  return run(ast, [{ v: vm, index: 0 }])
}
