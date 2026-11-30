/**
 * 模板样式拆分：Shadow DOM 里的 @font-face / @property 不生效，要挂到文档级；其余规则进组件自己的 Shadow DOM。
 * 纯字符串处理（按大括号配对），不依赖 DOM。
 */
export function splitCss(css: string): { shadow: string; document: string } {
  let shadow = ''
  let doc = ''
  let i = 0
  const n = css.length
  while (i < n) {
    const at = css.indexOf('@', i)
    if (at < 0) {
      shadow += css.slice(i)
      break
    }
    const m = /^@(font-face|property)\b/.exec(css.slice(at, at + 12))
    if (!m) {
      // 不是要搬走的规则：把 @ 之前的部分和这个 @ 一起留下，继续往后找
      shadow += css.slice(i, at + 1)
      i = at + 1
      continue
    }
    const open = css.indexOf('{', at)
    if (open < 0) {
      shadow += css.slice(i)
      break
    }
    let depth = 0
    let j = open
    for (; j < n; j++) {
      if (css[j] === '{') depth++
      else if (css[j] === '}' && --depth === 0) break
    }
    shadow += css.slice(i, at)
    doc += css.slice(at, j + 1)
    i = j + 1
  }
  return { shadow, document: doc }
}
