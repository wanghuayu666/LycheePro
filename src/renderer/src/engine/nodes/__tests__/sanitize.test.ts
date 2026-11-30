import { describe, expect, it } from 'vitest'
import { isSafeUrl, sanitizeHtml, sanitizeSvg } from '../lib/sanitize'

describe('sanitizeHtml', () => {
  it('去掉 script 及其内容', () => {
    expect(sanitizeHtml('<p>a<script>alert(1)</script>b</p>')).toBe('<p>ab</p>')
    expect(sanitizeHtml('<p>a<SCRIPT type="x">alert(1)</SCRIPT >b</p>')).toBe('<p>ab</p>')
  })
  it('去掉 on* 事件属性', () => {
    expect(sanitizeHtml('<img src="a.png" onerror="alert(1)" alt="x">')).toBe('<img src="a.png" alt="x">')
    expect(sanitizeHtml('<div ONCLICK=alert(1) class=c>t</div>')).toBe('<div class="c">t</div>')
  })
  it('拦截 javascript: / vbscript: / data:text/html（含实体与空白混淆）', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<a href="  jav&#x61;script:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<a href="java\tscript:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(sanitizeHtml('<iframe src="data:text/html,<script>alert(1)</script>"></iframe>ok')).toBe('ok')
    expect(sanitizeHtml('<a href="https://ok.com/?a=1&amp;b=2">x</a>')).toBe('<a href="https://ok.com/?a=1&amp;b=2">x</a>')
  })
  it('保留 lizhi-asset 与 data:image', () => {
    expect(sanitizeHtml('<img src="lizhi-asset://abc.png">')).toBe('<img src="lizhi-asset://abc.png">')
    expect(sanitizeHtml('<img src="data:image/png;base64,AAA">')).toBe('<img src="data:image/png;base64,AAA">')
  })
  it('删除危险元素', () => {
    expect(sanitizeHtml('<object data="x.swf"></object><embed src="y"><base href="http://evil/"><meta http-equiv="refresh" content="0;url=x">t')).toBe('t')
    expect(sanitizeHtml('<form action="http://evil"><input name=a></form>')).toBe('<input name="a">')
  })
  it('style 元素按选项保留并净化', () => {
    expect(sanitizeHtml('<style>a{color:red}</style><b>x</b>')).toBe('<b>x</b>')
    expect(sanitizeHtml('<style>a{width:expression(alert(1))}</style>', { allowStyle: true })).toBe('<style>a{width:x(alert(1))}</style>')
  })
  it('去掉注释、doctype', () => {
    expect(sanitizeHtml('<!doctype html><!-- <script>x</script> --><p>a</p>')).toBe('<p>a</p>')
  })
  it('属性值中的 > 与引号不打断解析', () => {
    expect(sanitizeHtml('<div title="a > b" data-x=\'1"2\'>t</div>')).toBe('<div title="a &gt; b" data-x="1&quot;2">t</div>')
  })
  it('文本中的孤立 < 被转义', () => {
    expect(sanitizeHtml('1 < 2')).toBe('1 &lt; 2')
  })
})

describe('sanitizeSvg', () => {
  it('去掉 svg 中的脚本与事件', () => {
    const out = sanitizeSvg('<?xml version="1.0"?><svg onload="alert(1)"><script>alert(2)</script><rect width="1" onclick="x()"/></svg>')
    expect(out).toBe('<svg><rect width="1" /></svg>')
  })
  it('拦截 SVG 动画改写 href', () => {
    const out = sanitizeSvg('<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text>t</text></a></svg>')
    expect(out).toBe('<svg><a><text>t</text></a></svg>')
  })
  it('<use> 只允许片段引用', () => {
    expect(sanitizeSvg('<svg><use href="#a"/><use xlink:href="http://evil/x.svg#a"/></svg>')).toBe('<svg><use href="#a" /><use /></svg>')
  })
  it('保留 foreignObject 与 style', () => {
    const out = sanitizeSvg('<svg><style>.a{fill:red}</style><foreignObject><div>文字</div></foreignObject></svg>')
    expect(out).toBe('<svg><style>.a{fill:red}</style><foreignObject><div>文字</div></foreignObject></svg>')
  })
})

describe('isSafeUrl', () => {
  it('判定', () => {
    expect(isSafeUrl('https://a.com')).toBe(true)
    expect(isSafeUrl('/rel/path')).toBe(true)
    expect(isSafeUrl('#frag')).toBe(true)
    expect(isSafeUrl('JAVASCRIPT:alert(1)')).toBe(false)
    expect(isSafeUrl('data:image/svg+xml,<svg/>', { tag: 'a' })).toBe(false)
    expect(isSafeUrl('data:image/svg+xml,<svg/>', { tag: 'img' })).toBe(true)
  })
})
