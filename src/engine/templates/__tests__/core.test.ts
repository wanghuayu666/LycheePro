import { describe, expect, it } from 'vitest'
import { splitCss } from '../css'
import { applyInteraction, eventsOf, parseOn } from '../interactions'
import { compileTemplate, escapeHtml, renderTemplate } from '../render'

describe('模板绑定器（字符串）', () => {
  it('取值并转义', () => {
    expect(renderTemplate('<p title="{{a.b}}">{{c}}</p>', { a: { b: '"x"' }, c: '<b>&' })).toBe('<p title="&quot;x&quot;">&lt;b&gt;&amp;</p>')
    expect(renderTemplate('[{{x}}][{{y}}][{{z}}]', { x: 0, y: null, z: false })).toBe('[0][][]')
  })
  it('重复区：当前项、序号、向外层找', () => {
    const out = renderTemplate('{{#each list}}<i data-i="{{@index}}">{{name}}/{{unit}}</i>{{/each}}', { unit: '°', list: [{ name: 'a' }, { name: 'b' }] })
    expect(out).toBe('<i data-i="0">a/°</i><i data-i="1">b/°</i>')
    expect(renderTemplate('{{#each xs}}{{.}},{{/each}}', { xs: ['1', '2'] })).toBe('1,2,')
    expect(renderTemplate('{{#each rows}}{{#each values}}[{{.}}]{{/each}};{{/each}}', { rows: [{ values: [1, 2] }, { values: [3] }] })).toBe('[1][2];[3];')
  })
  it('条件区：if / else / unless，空数组为假', () => {
    const t = '{{#if on}}A{{else}}B{{/if}}{{#unless on}}C{{/unless}}'
    expect(renderTemplate(t, { on: true })).toBe('A')
    expect(renderTemplate(t, { on: false })).toBe('BC')
    expect(renderTemplate('{{#if xs}}有{{else}}无{{/if}}', { xs: [] })).toBe('无')
    expect(renderTemplate('{{#each xs}}{{#if @index}}|{{/if}}{{.}}{{/each}}', { xs: ['a', 'b', 'c'] })).toBe('a|b|c')
  })
  it('区块错位 / 没闭合直接报错', () => {
    expect(() => compileTemplate('{{#if a}}x')).toThrow()
    expect(() => compileTemplate('{{#each a}}x{{/if}}')).toThrow()
    expect(() => compileTemplate('{{else}}')).toThrow()
  })
  it('escapeHtml', () => {
    expect(escapeHtml("a'b")).toBe('a&#39;b')
    expect(escapeHtml(undefined)).toBe('')
  })
})

describe('模板交互（纯函数）', () => {
  it('解析 data-lz-on 与收集事件类型', () => {
    expect(parseOn('click:tab; pointerover:hover')).toEqual({ click: 'tab', pointerover: 'hover' })
    expect(parseOn(null)).toEqual({})
    expect(eventsOf('<a data-lz-on="click:x"></a><b data-lz-on="pointerover:h;pointerleave:u"></b><c data-lz-on="click:{{act}}"></c>').sort()).toEqual(['click', 'pointerleave', 'pointerover'])
  })
  it('set / clear / toggle，状态没变返回原对象', () => {
    const s0 = { tab: 1 }
    expect(applyInteraction(s0, { set: 'tab', as: 'number' }, '2')).toEqual({ tab: 2 })
    expect(applyInteraction(s0, { set: 'tab', as: 'number' }, '1')).toBe(s0)
    expect(applyInteraction(s0, { set: 'tab', as: 'number' }, 'x')).toBe(s0)
    expect(applyInteraction({ mode: 'chart' }, { set: 'mode' }, 'table')).toEqual({ mode: 'table' })
    expect(applyInteraction({ hover: 2 }, { clear: 'hover' }, null)).toEqual({})
    const s1 = {}
    expect(applyInteraction(s1, { clear: 'hover' }, null)).toBe(s1)
    expect(applyInteraction({ u: 'C' }, { toggle: 'u', values: ['C', 'F'] }, null)).toEqual({ u: 'F' })
    expect(applyInteraction(s0, undefined, '3')).toBe(s0)
  })
})

describe('模板样式拆分', () => {
  it('@font-face / @property 搬到文档级，其余留在 Shadow DOM', () => {
    const css = ':host{--a:1}@font-face{font-family:X;src:url(a.woff2)}@media (x){.a{b:c}}@property --p{syntax:"*";inherits:false}.b{c:d}'
    const r = splitCss(css)
    expect(r.document).toBe('@font-face{font-family:X;src:url(a.woff2)}@property --p{syntax:"*";inherits:false}')
    expect(r.shadow).toBe(':host{--a:1}@media (x){.a{b:c}}.b{c:d}')
  })
})
