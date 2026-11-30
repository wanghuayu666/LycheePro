/**
 * 平台模板 + 流里的数据：在 Shadow DOM 里用平台的组件骨架与裁剪后的平台样式显示组件（engine/templates）。
 *   - 每个模板一份共享的 CSSStyleSheet（单例），只 adopt 该模板自己的样式；@font-face / @property 在 Shadow DOM 里不生效，挂到文档级（每个模板一次）；
 *   - 显示值由模板的 view(data, 状态, 环境) 算出，绑定器填进骨架；
 *   - 交互：骨架里 data-lz-on 声明的事件在 Shadow 根上委托监听，按模板的交互声明改状态后重绘（平台脚本不跑）；
 *   - 数据不够显示（view 返回 null）：生成中显示占位，否则回到重画组件 / 原始数据卡。
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WidgetNode } from '../../../engine/core/types'
import { applyInteraction, eventsOf, NON_BUBBLING, parseOn, renderTemplate, splitCss, type TemplateState, type WidgetTemplate } from '../../../engine/templates'
import { useIsDark } from './nodes/lib/hooks'
import { RawWidget, RebuiltWidget, WidgetSkeleton } from './nodes/RebuiltWidgets'
import { hasRebuilt } from './widgetRoute'

const shadowSheets = new Map<string, CSSStyleSheet>()
const docInstalled = new Set<string>()

function sheetFor(tpl: WidgetTemplate<object>): CSSStyleSheet {
  let sh = shadowSheets.get(tpl.id)
  if (!sh) {
    const { shadow, document: docCss } = splitCss(tpl.css)
    sh = new CSSStyleSheet()
    sh.replaceSync(shadow)
    shadowSheets.set(tpl.id, sh)
    if (docCss && !docInstalled.has(tpl.id)) {
      const ds = new CSSStyleSheet()
      ds.replaceSync(docCss)
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, ds]
      docInstalled.add(tpl.id)
    }
  }
  return sh
}

export const TemplateWidget = memo(function TemplateWidget({ tpl, block, streaming }: { tpl: WidgetTemplate<object>; block: WidgetNode; streaming: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState<ShadowRoot | null>(null)
  const [state, setState] = useState<TemplateState>(() => tpl.initialState(block.data))
  const [width, setWidth] = useState<number | undefined>(undefined)
  const dark = useIsDark()

  // Shadow 根 + 模板样式（单例共享）
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const sr = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    sr.adoptedStyleSheets = [sheetFor(tpl)]
    setRoot(sr)
  }, [tpl])

  // 可用宽度（按宽度排版的模板用，如图表）
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((es) => {
      const w = Math.round(es[0]?.contentRect.width ?? 0)
      if (w > 0) setWidth((old) => (old === w ? old : w))
    })
    ro.observe(host)
    return () => ro.disconnect()
  }, [])

  const vm = useMemo(() => tpl.view(block.data, state, { dark, width }), [tpl, block.data, state, dark, width])
  const html = useMemo(() => (vm ? renderTemplate(tpl.html, vm) : ''), [tpl, vm])

  // 绑定：整段替换 Shadow 内容（同样的 HTML 不重绘），横向滚动位置保留
  const lastHtml = useRef('')
  useLayoutEffect(() => {
    if (!root || !html || html === lastHtml.current) return
    const keep = [...root.querySelectorAll<HTMLElement>('[data-lz-keep-scroll]')].map((e) => e.scrollLeft)
    root.innerHTML = html
    lastHtml.current = html
    root.querySelectorAll<HTMLElement>('[data-lz-keep-scroll]').forEach((e, i) => {
      if (keep[i]) e.scrollLeft = keep[i]!
    })
  }, [root, html])

  // 交互：骨架里声明的事件委托到 Shadow 根（捕获阶段，进入 / 离开这类不冒泡的事件也收得到）
  useEffect(() => {
    if (!root) return
    const evs = eventsOf(tpl.html)
    const handler = (e: Event): void => {
      const t = e.target as Element | null
      if (!t || typeof (t as Element).closest !== 'function') return
      const el = NON_BUBBLING.has(e.type) ? (t.hasAttribute('data-lz-on') ? t : null) : t.closest('[data-lz-on]')
      if (!el) return
      const act = parseOn(el.getAttribute('data-lz-on'))[e.type]
      if (!act) return
      const decl = tpl.interactions[act]
      if (!decl) return
      setState((s) => applyInteraction(s, decl, el.getAttribute('data-lz-arg')))
    }
    for (const ev of evs) root.addEventListener(ev, handler, true)
    return () => {
      for (const ev of evs) root.removeEventListener(ev, handler, true)
    }
  }, [root, tpl])

  // 宿主元素始终挂着（Shadow 根与宽度观察只建一次），数据不够时隐藏并显示占位 / 回退组件
  const fallback = vm ? null : block.partial || streaming ? <WidgetSkeleton /> : hasRebuilt(block.platform, block.widget) ? <RebuiltWidget block={block} /> : <RawWidget block={block} />
  return (
    <>
      {fallback}
      <div ref={hostRef} className={`lz-tpl${dark ? ' lz-dark' : ''}`} data-template={tpl.id} hidden={!vm} />
    </>
  )
})
