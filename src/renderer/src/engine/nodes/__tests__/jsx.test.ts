import { describe, expect, it } from 'vitest'
import { JsxSyntaxError, rewriteModules, transformJsx } from '../artifact/jsx'

describe('transformJsx', () => {
  it('基本元素与属性', () => {
    expect(transformJsx('const a = <div className="x" id={y}>hi</div>')).toBe('const a = __h("div", {className: "x", id: (y)}, "hi")')
  })
  it('自闭合、组件、片段、展开', () => {
    expect(transformJsx('<><Foo.Bar {...p} a /></>')).toBe('__h(__Frag, null, __h(Foo.Bar, {...(p), a: true}))')
  })
  it('嵌套表达式中的 JSX 与 map', () => {
    const out = transformJsx('return <ul>{xs.map(x => <li key={x}>{x}</li>)}</ul>')
    expect(out).toBe('return __h("ul", null, (xs.map(x => __h("li", {key: (x)}, (x)))))')
  })
  it('JSX 文本空白规则与实体', () => {
    expect(transformJsx('<p>\n  你好&nbsp;世界\n  再见\n</p>')).toBe('__h("p", null, "你好\u00a0世界 再见")')
  })
  it('不把比较运算 / 泛型位置误判为 JSX', () => {
    expect(transformJsx('if (a < b && c > d) x = 1')).toBe('if (a < b && c > d) x = 1')
    expect(transformJsx('for (let i=0;i<n;i++) {}')).toBe('for (let i=0;i<n;i++) {}')
  })
  it('字符串、正则、模板中的 < 不受影响，模板 ${} 中的 JSX 被转换', () => {
    expect(transformJsx("const s = '<div>'; const r = /<a>/g")).toBe("const s = '<div>'; const r = /<a>/g")
    expect(transformJsx('const t = `x ${ok ? <b>y</b> : null}`')).toBe('const t = `x ${ok ? __h("b", null, "y") : null}`')
  })
  it('注释子节点被忽略', () => {
    expect(transformJsx('<div>{/* 注释 */}<span/></div>')).toBe('__h("div", null, __h("span", null))')
  })
  it('三元与 && 中的 JSX', () => {
    expect(transformJsx('x = ok ? <A/> : <B/>')).toBe('x = ok ? __h(A, null) : __h(B, null)')
  })
  it('标签不匹配时报错', () => {
    expect(() => transformJsx('<div></span>')).toThrow(JsxSyntaxError)
  })
})

describe('rewriteModules', () => {
  it('改写 import / export default', () => {
    const r = rewriteModules("import React, { useState as us } from 'react'\nimport * as L from 'lucide-react'\nimport './a.css'\nexport default function App() {}\n")
    expect(r.mods).toEqual(['react', 'lucide-react'])
    expect(r.code).toContain('const __m0 = __mod("react"); const React = __default(__m0); const { useState: us } = __m0;')
    expect(r.code).toContain('const L = __m1;')
    expect(r.code).not.toContain('a.css')
    expect(r.code).toContain('function App() {}')
    expect(r.code.trim().endsWith('__exports.default = App;')).toBe(true)
    expect(r.candidates).toEqual(['App'])
  })
  it('export default 表达式与具名导出', () => {
    const r = rewriteModules('export const Foo = () => null\nexport default Foo')
    expect(r.code).toBe('const Foo = () => null\n__exports.default = Foo')
    expect(r.candidates).toEqual(['Foo'])
  })
  it('export { X as default }', () => {
    expect(rewriteModules('function W(){}\nexport { W as default }').code).toContain('__exports.default = W;')
  })
})
