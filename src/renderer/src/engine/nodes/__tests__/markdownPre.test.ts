import { describe, expect, it } from 'vitest'
import { citeKeyToIndex, preprocessMath, splitChunks, splitCode, stabilizeStreaming, transformCitations, prepareMarkdown } from '../lib/markdownPre'

describe('splitCode', () => {
  it('保留原文并切出围栏与行内代码', () => {
    const src = 'a `b` c\n```js\nx = 1\n```\nd'
    const segs = splitCode(src)
    expect(segs.map((s) => s.text).join('')).toBe(src)
    expect(segs.filter((s) => s.type === 'code').map((s) => s.text)).toEqual(['`b`', '```js\nx = 1\n```\n'])
  })
  it('未闭合的围栏延伸到结尾', () => {
    const segs = splitCode('hi\n```py\nprint(1)')
    expect(segs[segs.length - 1]).toEqual({ type: 'code', text: '```py\nprint(1)' })
  })
})

describe('preprocessMath 公式预处理', () => {
  it('\\( \\) → $ $', () => {
    expect(preprocessMath('设 \\(x^2\\) 为平方')).toBe('设 $x^2$ 为平方')
  })
  it('\\[ \\] 独占行 → 块级 $$', () => {
    expect(preprocessMath('公式：\n\\[\nE=mc^2\n\\]\n结束')).toBe('公式：\n$$\nE=mc^2\n$$\n结束')
  })
  it('\\[ \\] 行内 → $$..$$', () => {
    expect(preprocessMath('所以 \\[a+b\\] 成立')).toBe('所以 $$a+b$$ 成立')
  })
  it('列表项中的块级公式保持缩进', () => {
    const out = preprocessMath('- 第一步：\n  \\[ x = 1 \\]')
    expect(out).toBe('- 第一步：\n  $$\n  x = 1\n  $$')
  })
  it('独占一行的 $$x$$ → 块级', () => {
    expect(preprocessMath('$$a^2+b^2=c^2$$')).toBe('$$\na^2+b^2=c^2\n$$')
  })
  it('不改动代码里的写法', () => {
    const src = '```latex\n\\(x\\)\n```\n和 `\\[y\\]`'
    expect(preprocessMath(src)).toBe(src)
  })
  it('$ 与 $$ 原样保留', () => {
    expect(preprocessMath('行内 $a$ 与\n$$\nb\n$$')).toBe('行内 $a$ 与\n$$\nb\n$$')
  })
})

describe('transformCitations 引用角标', () => {
  it('[1] → 角标链接（有来源时）', () => {
    expect(transformCitations('研究表明[1]。', true)).toBe('研究表明[1](lz-cite:1)。')
  })
  it('[1, 2] 与 [1][2]', () => {
    expect(transformCitations('见[1, 2]', true)).toBe('见[1](lz-cite:1)[2](lz-cite:2)')
    expect(transformCitations('见 [1][2][3]', true)).toBe('见 [1](lz-cite:1)[2](lz-cite:2)[3](lz-cite:3)')
  })
  it('没有来源时不转换裸 [1]', () => {
    expect(transformCitations('数组 [1] 项', false)).toBe('数组 [1] 项')
  })
  it('不误伤链接、引用定义、数组下标、图片', () => {
    expect(transformCitations('[1](https://a.com)', true)).toBe('[1](https://a.com)')
    expect(transformCitations('[1]: https://a.com', true)).toBe('[1]: https://a.com')
    expect(transformCitations('arr[1] = 2', true)).toBe('arr[1] = 2')
    expect(transformCitations('![1](x.png)', true)).toBe('![1](x.png)')
  })
  it('不改动代码与公式', () => {
    expect(transformCitations('`a[1]` 和 $x[1]$', true)).toBe('`a[1]` 和 $x[1]$')
  })
  it('【3†source】 总是转换', () => {
    expect(transformCitations('据报道【3†source】', false)).toBe('据报道[3](lz-cite:3)')
  })
  it('ChatGPT 私有区标记', () => {
    const t = '结论\ue200cite\ue202turn0search0\ue202turn0search2\ue201。'
    expect(transformCitations(t, false)).toBe('结论[1](lz-cite:1)[3](lz-cite:3)。')
    expect(transformCitations('a\ue200entity\ue202["x"]\ue201b', false)).toBe('ab')
  })
  it('citeKeyToIndex', () => {
    expect(citeKeyToIndex('turn0search4')).toBe(5)
    expect(citeKeyToIndex('7')).toBe(7)
    expect(citeKeyToIndex('abc')).toBeNull()
  })
})

describe('stabilizeStreaming 流式稳定化', () => {
  it('隐藏未闭合的 $$', () => {
    expect(stabilizeStreaming('前文\n$$\n\\int_0^1')).toBe('前文\n')
  })
  it('隐藏半行表格与只有表头的表格', () => {
    expect(stabilizeStreaming('表：\n| a | b |\n| --- | --- |\n| 1 | 2')).toBe('表：\n| a | b |\n| --- | --- |')
    expect(stabilizeStreaming('表：\n| a | b |\n')).toBe('表：\n')
  })
  it('隐藏未写完的链接', () => {
    expect(stabilizeStreaming('看 [文档](https://exa')).toBe('看 ')
  })
  it('代码块内部不处理', () => {
    const s = '```\n| a |\n$$'
    expect(stabilizeStreaming(s)).toBe(s)
  })
})

describe('splitChunks 分段', () => {
  it('按空行切分，代码块内空行不切', () => {
    const src = '# 标题\n\n段落一\n\n```js\na\n\nb\n```\n\n段落二'
    const chunks = splitChunks(src)
    expect(chunks.join('')).toBe(src)
    expect(chunks.some((c) => c.includes('a\n\nb'))).toBe(true)
    expect(chunks.length).toBe(4)
  })
  it('多个空行也能还原原文', () => {
    const src = 'A\n\n\nB\n\nC'
    expect(splitChunks(src).join('')).toBe(src)
  })
  it('缩进续行不切（列表项内段落）', () => {
    const chunks = splitChunks('1. 第一项\n\n   续写\n\n2. 第二项')
    expect(chunks.length).toBe(2)
  })
  it('含脚注定义时整体返回', () => {
    expect(splitChunks('a[^1]\n\nb\n\n[^1]: 注').length).toBe(1)
  })
  it('$$ 块内空行不切', () => {
    expect(splitChunks('$$\na\n\nb\n$$\n\nc').length).toBe(2)
  })
})

describe('prepareMarkdown', () => {
  it('组合流水线', () => {
    expect(prepareMarkdown('见 \\(x\\)[1]', { citations: true, streaming: false })).toBe('见 $x$[1](lz-cite:1)')
  })
})
