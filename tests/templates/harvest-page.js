/**
 * 组件模板采集器 · 页面侧脚本（开发期工具，不打包进应用）。
 * 由 harvest.mjs 通过荔枝Pro 开发端口 POST /eval 注入到平台页面执行，入口是 __lzHarvest(cfg)。
 *
 * 做的事（页面 CSP 不许 eval，所以 cfg 里的表达式由 harvest.mjs 内联成函数传进来）：
 *   1. 定位组件根元素（cfg.root()，返回 Element）；
 *   2. 依次进入各个状态（点标签 / 单位、悬停…），每个状态克隆一份子树（含状态里新出现的浮层，如图表悬停提示），
 *      导出骨架 HTML（去掉注释、框架内部属性，Angular 作用域属性改成短名 data-n<k>）；
 *   3. 遍历 document.styleSheets（跨域样式表用 fetch 取文本再解析），把每条样式规则的选择器去掉动态伪类 / 伪元素后，
 *      在「脱离页面的克隆子树」上测试是否命中（只看子树自己，不靠页面上的祖先）：命中的规则保留（原选择器，含 :hover、::before），
 *      @media / @supports / @container / @layer 外壳原样保留；只命中页面祖先才成立的规则记进报告（context），不进模板；
 *   4. 收集保留规则里用到的 CSS 变量（递归），在根元素上取计算值，写成 :host 变量；cfg.dark 给出切换深色的语句时，
 *      再取一遍深色值写到 :host(.lz-dark)；
 *   5. 保留规则里用到的 @keyframes、@property、@font-face（只要拉丁字符区段，CJK 交给系统字体）；
 *   6. 根元素在页面上继承到的文字属性（字体、字号、行高、颜色…）写到 :host。
 * 结果：{ states: [{ name, html }], css, report }。
 */
// eslint-disable-next-line no-unused-vars
async function __lzHarvest(cfg) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const root = cfg.root()
  if (!root) throw new Error('找不到组件根元素：' + cfg.root)

  /* ---------------- 状态 + 克隆 ---------------- */
  const ngMap = new Map() // _ngcontent-xxx / _nghost-xxx 的哈希 → 短名
  const ngShort = (hash) => {
    if (!ngMap.has(hash)) ngMap.set(hash, 'n' + (ngMap.size + 1))
    return ngMap.get(hash)
  }
  const cleanClone = (el) => {
    const c = el.cloneNode(true)
    const all = [c, ...c.querySelectorAll('*')]
    for (const e of all) {
      for (const a of [...e.attributes]) {
        const m = /^_ng(content|host)-(.+)$/.exec(a.name)
        if (m) {
          e.removeAttribute(a.name)
          e.setAttribute(`data-${m[1] === 'host' ? 'h' : ''}${ngShort(m[2])}`, '')
        } else if (/^(jslog|jsaction|jscontroller|jsname|data-hveid|data-ved|ng-reflect-.*)$/.test(a.name)) e.removeAttribute(a.name)
      }
    }
    // 去注释
    const tw = document.createTreeWalker(c, NodeFilter.SHOW_COMMENT)
    const cm = []
    while (tw.nextNode()) cm.push(tw.currentNode)
    cm.forEach((n) => n.remove())
    // 大号 data: 图片只留占位，原文进报告
    for (const e of [c, ...c.querySelectorAll('[style*="data:image"]')]) {
      const s = e.getAttribute && e.getAttribute('style')
      if (s && s.length > 2000) e.setAttribute('style', s.replace(/url\((["']?)data:image\/[^)]+\1\)/g, 'url(data:lz-omitted)'))
    }
    return c
  }
  const runStep = async (st) => {
    const el = st.sel ? [...root.querySelectorAll(st.sel)][st.index || 0] : root
    if (!el) throw new Error('状态步骤找不到元素：' + st.sel)
    if (st.click) el.click()
    if (st.hover) {
      const r = el.getBoundingClientRect()
      const x = r.left + (st.at ? st.at[0] : r.width / 2)
      const y = r.top + (st.at ? st.at[1] : r.height / 2)
      for (const t of ['pointerover', 'pointerenter', 'pointermove', 'mouseover', 'mousemove'])
        el.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: x, clientY: y, pointerType: 'mouse' }))
    }
    if (st.leave) for (const t of ['pointerleave', 'pointerout', 'mouseleave', 'mouseout']) el.dispatchEvent(new PointerEvent(t, { bubbles: true, pointerType: 'mouse' }))
    if (st.js) st.js()
    await sleep(st.wait || 450)
  }
  const states = []
  const wrappers = []
  for (const s of cfg.states || [{ name: 'default' }]) {
    const before = s.captureAdded ? new Set(document.querySelectorAll('body *')) : null
    for (const st of s.steps || []) await runStep(st)
    const wrap = document.createElement('div')
    wrap.appendChild(cleanClone(root))
    if (before) {
      const added = [...document.querySelectorAll('body *')].filter((e) => !before.has(e) && !root.contains(e))
      for (const e of added.filter((e) => !added.includes(e.parentElement))) wrap.appendChild(cleanClone(e))
    }
    // 克隆用于匹配时要保留原属性名（规则里写的是 _ngcontent-xxx），所以匹配另用一份原样克隆
    // cfg.wrap：模板里也会带上的外层壳（如 Claude 的 .cds-root），匹配时克隆放进壳里，'{}' 处为组件
    const raw = document.createElement('div')
    // 没有外壳时不用 innerHTML（Gemini 页面强制 Trusted Types）
    if (cfg.wrap) raw.innerHTML = cfg.wrap.replace('{}', '<i data-lz-slot></i>')
    else raw.appendChild(document.createElement('i')).setAttribute('data-lz-slot', '')
    raw.querySelectorAll('*').forEach((e) => e.setAttribute('data-lz-wrap', ''))
    const slot = raw.querySelector('[data-lz-slot]')
    const host = slot.parentNode
    host.insertBefore(root.cloneNode(true), slot)
    if (before) {
      const added = [...document.querySelectorAll('body *')].filter((e) => !before.has(e) && !root.contains(e))
      for (const e of added.filter((e) => !added.includes(e.parentElement))) host.insertBefore(e.cloneNode(true), slot)
    }
    slot.remove()
    if (!s.skip) {
      states.push({ name: s.name, html: wrap.innerHTML })
      wrappers.push(raw)
    }
  }
  for (const st of cfg.restore || []) await runStep(st)

  /* ---------------- 样式表 ---------------- */
  const sheetsRules = []
  const report = { sheets: [], context: [], dropped: 0, kept: 0 }
  for (const sh of [...document.styleSheets, ...(document.adoptedStyleSheets || [])]) {
    let rules = null
    try {
      rules = sh.cssRules
    } catch {
      if (sh.href) {
        try {
          const txt = await (await fetch(sh.href)).text()
          const tmp = new CSSStyleSheet({ baseURL: sh.href })
          tmp.replaceSync(txt.replace(/@import[^;]+;/g, ''))
          rules = tmp.cssRules
          report.sheets.push({ href: sh.href, fetched: true, n: rules.length })
        } catch (e) {
          report.sheets.push({ href: sh.href, error: String(e) })
        }
      }
    }
    if (rules) sheetsRules.push({ rules, base: sh.href || location.href })
  }

  const DYN = /::?(hover|focus-visible|focus-within|focus|active|visited|link|any-link|target|checked|indeterminate|placeholder-shown|autofill|-webkit-autofill|before|after|first-line|first-letter|marker|placeholder|selection|backdrop|file-selector-button|-webkit-[a-z-]+|-moz-[a-z-]+|-ms-[a-z-]+)(?![\w-])(\([^)]*\))?/g
  const splitSel = (s) => {
    const out = []
    let depth = 0
    let cur = ''
    let q = ''
    for (const ch of s) {
      if (q) {
        cur += ch
        if (ch === q) q = ''
        continue
      }
      if (ch === '"' || ch === "'") q = ch
      if (ch === '(' || ch === '[') depth++
      if (ch === ')' || ch === ']') depth--
      if (ch === ',' && depth === 0) {
        out.push(cur.trim())
        cur = ''
      } else cur += ch
    }
    if (cur.trim()) out.push(cur.trim())
    return out
  }
  const testable = (sel) => {
    let t = sel.replace(DYN, '')
    t = t.replace(/:host-context\([^)]*\)/g, '').replace(/:host\(([^)]*)\)/g, '$1').replace(/:host/g, '')
    t = t.replace(/(^|[\s>+~(,])(?=$|[\s>+~),])/g, '$1*').trim()
    return t || '*'
  }
  // 只算组件自己的元素：只命中外层壳（data-lz-wrap）的规则不要（壳上的变量 / 继承属性另取计算值）
  const matchIn = (sel, list) => {
    for (const w of list) {
      try {
        const first = w.querySelector(sel)
        if (!first) continue
        if (!first.hasAttribute('data-lz-wrap')) return true
        for (const e of w.querySelectorAll(sel)) if (!e.hasAttribute('data-lz-wrap')) return true
      } catch {
        return false
      }
    }
    return false
  }
  const liveMatch = (sel) => {
    try {
      return !!root.matches(sel) || !!root.querySelector(sel)
    } catch {
      return false
    }
  }
  const absUrls = (txt, base) =>
    txt.replace(/url\((["']?)([^)"']+)\1\)/g, (m, q, u) => {
      if (/^(data:|https?:|blob:|#)/.test(u)) return m
      try {
        return `url("${new URL(u, base).href}")`
      } catch {
        return m
      }
    })

  const usedAnim = new Set()
  const usedFont = new Set()
  const fontFaces = []
  const keyframes = new Map()
  const props = new Map()
  const layerOrder = []

  /** 返回该规则列表里保留下来的 CSS 文本 */
  const walk = (rules, base) => {
    let out = ''
    for (const r of rules) {
      if (r instanceof CSSStyleRule) {
        const parts = splitSel(r.selectorText)
        // :root / :host 上的规则是页面级变量表（变量另取计算值），不进模板
        const keep = parts.filter((p) => !/:root|:host(?![-\w])/.test(p) && matchIn(testable(p), wrappers))
        if (keep.length) {
          let body = r.style.cssText
          // 嵌套规则（CSS nesting）
          if (r.cssRules && r.cssRules.length) body += walk(r.cssRules, base)
          out += `${keep.join(',')}{${absUrls(body, base)}}`
          report.kept++
          const an = r.style.getPropertyValue('animation-name') || r.style.getPropertyValue('animation')
          if (an) an.split(/[\s,]+/).forEach((x) => usedAnim.add(x))
          const ff = r.style.getPropertyValue('font-family')
          if (ff) ff.split(',').forEach((x) => usedFont.add(x.trim().replace(/^["']|["']$/g, '')))
        } else {
          report.dropped++
          const ctx = parts.filter((p) => liveMatch(testable(p)))
          if (ctx.length && report.context.length < 200) report.context.push(`${ctx.join(',')} { ${r.style.cssText.slice(0, 160)} }`)
        }
      } else if (r instanceof CSSMediaRule || (typeof CSSSupportsRule !== 'undefined' && r instanceof CSSSupportsRule) || (typeof CSSContainerRule !== 'undefined' && r instanceof CSSContainerRule)) {
        const inner = walk(r.cssRules, base)
        if (inner) {
          const kw = r instanceof CSSMediaRule ? '@media' : r instanceof CSSContainerRule ? '@container' : '@supports'
          const cond = r instanceof CSSMediaRule ? r.media.mediaText : r.conditionText || (r.containerName ? r.containerName + ' ' + r.containerQuery : '')
          out += `${kw} ${cond}{${inner}}`
        }
      } else if (typeof CSSLayerBlockRule !== 'undefined' && r instanceof CSSLayerBlockRule) {
        const inner = walk(r.cssRules, base)
        if (r.name && !layerOrder.includes(r.name)) layerOrder.push(r.name)
        if (inner) out += `@layer ${r.name}{${inner}}`
      } else if (typeof CSSLayerStatementRule !== 'undefined' && r instanceof CSSLayerStatementRule) {
        for (const n of r.nameList) if (!layerOrder.includes(n)) layerOrder.push(n)
      } else if (r instanceof CSSKeyframesRule) {
        keyframes.set(r.name, r.cssText)
      } else if (r instanceof CSSFontFaceRule) {
        fontFaces.push({ family: r.style.getPropertyValue('font-family').replace(/^["']|["']$/g, ''), range: r.style.getPropertyValue('unicode-range'), text: absUrls(r.cssText, base) })
      } else if (typeof CSSPropertyRule !== 'undefined' && r instanceof CSSPropertyRule) {
        props.set(r.name, r.cssText)
      } else if (r.cssRules && r.type !== 7) {
        // 其它分组规则（@scope / @starting-style 等）
        const inner = walk(r.cssRules, base)
        if (inner) out += r.cssText.slice(0, r.cssText.indexOf('{')) + `{${inner}}`
      }
    }
    return out
  }
  let css = ''
  for (const s of sheetsRules) css += walk(s.rules, s.base)

  /* ---------------- 动画 / 字体 / @property ---------------- */
  let extra = ''
  for (const a of usedAnim) if (keyframes.has(a)) extra += keyframes.get(a)
  // 字体：用到的字体族，只保留拉丁区段（unicode-range 缺省或含 U+0000-00FF / U+0100-024F）
  const computedFonts = new Set()
  for (const w of [root, ...root.querySelectorAll('*')]) getComputedStyle(w).fontFamily.split(',').forEach((x) => computedFonts.add(x.trim().replace(/^["']|["']$/g, '')))
  const wantFont = (f) => usedFont.has(f) || computedFonts.has(f)
  // unicode-range 与基本拉丁（U+0020-007E）有交集才要；没写 unicode-range 的整字体也要（图标字体等）
  const latin = (range) => {
    if (!range) return true
    return range.split(',').some((part) => {
      const m = /U\+([0-9A-F?]+)(?:-([0-9A-F]+))?/i.exec(part.trim())
      if (!m) return false
      const lo = parseInt(m[1].replace(/\?/g, '0'), 16)
      const hi = m[2] ? parseInt(m[2], 16) : parseInt(m[1].replace(/\?/g, 'F'), 16)
      return lo <= 0x7e && hi >= 0x20
    })
  }
  const ffSeen = new Set()
  for (const ff of fontFaces) if (wantFont(ff.family) && latin(ff.range) && !ffSeen.has(ff.text)) {
    ffSeen.add(ff.text)
    extra += ff.text
  }
  report.fonts = [...new Set(fontFaces.filter((f) => wantFont(f.family)).map((f) => f.family))]

  /* ---------------- 变量 ---------------- */
  const varNames = new Set()
  const collectVars = (txt) => {
    for (const m of txt.matchAll(/var\(\s*(--[\w-]+)/g)) varNames.add(m[1])
  }
  collectVars(css)
  states.forEach((s) => collectVars(s.html.replace(/&quot;/g, '"')))
  const resolveVars = () => {
    const cs = getComputedStyle(root)
    const seen = new Set()
    const out = []
    const queue = [...varNames]
    while (queue.length) {
      const n = queue.shift()
      if (seen.has(n)) continue
      seen.add(n)
      const v = cs.getPropertyValue(n).trim()
      if (!v) continue
      out.push(`${n}:${v}`)
      for (const m of v.matchAll(/var\(\s*(--[\w-]+)/g)) queue.push(m[1])
    }
    return out
  }
  const lightVars = resolveVars()
  for (const n of varNames) if (props.has(n)) extra += props.get(n)
  let darkVars = []
  if (cfg.dark) {
    ;cfg.dark.on()
    await sleep(300)
    darkVars = resolveVars()
    ;cfg.dark.off()
    await sleep(100)
  }

  /* ---------------- 继承来的文字属性 ---------------- */
  const pcs = getComputedStyle(root.parentElement || root)
  const INH = ['font-family', 'font-size', 'line-height', 'font-weight', 'letter-spacing', 'color', 'font-feature-settings', 'font-variation-settings', '-webkit-font-smoothing', 'text-rendering', 'direction', 'word-break', 'overflow-wrap']
  const hostInh = INH.map((p) => `${p}:${pcs.getPropertyValue(p)}`).filter((x) => !/:\s*$/.test(x))

  const ngRewrite = (t) => {
    for (const [hash, short] of ngMap) {
      t = t.split(`[_ngcontent-${hash}]`).join(`[data-${short}]`).split(`[_nghost-${hash}]`).join(`[data-h${short}]`)
    }
    return t
  }
  const header = layerOrder.length ? `@layer ${layerOrder.join(',')};` : ''
  const darkDiff = darkVars.filter((d) => !lightVars.includes(d))
  const hostCss = `:host{${hostInh.join(';')};${lightVars.join(';')}}` + (darkDiff.length ? `:host(.lz-dark){${darkDiff.join(';')}}` : '')
  report.vars = lightVars.length
  report.darkVars = darkDiff.length
  report.layers = layerOrder
  return { states, css: header + hostCss + ngRewrite(css) + extra, report }
}
