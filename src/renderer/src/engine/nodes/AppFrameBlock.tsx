/**
 * 沙盒 iframe 组件（widget app，例如 Gemini mini-app）：原网页组件 iframe 里运行的那份完整 HTML 文档，
 * 在荔枝Pro的沙盒 iframe 里原样运行（同一份代码 → 视觉、交互、动画与网页端一致），不截屏、不投影。
 *
 *   - 沙盒：sandbox 不含 allow-same-origin（组件拿不到荔枝Pro的任何东西）；文档经载入页 postMessage 写入（不继承主窗口 CSP）。
 *   - 高度：先用原网页 iframe 的高度；组件自己发高度消息时跟着变。
 *   - 外壳：荔枝Pro自己的卡片（标题行 + 组件位置，Shadow DOM，iframe 投进 <slot name="lz-app">）。
 *   - 还没拿到文档：生成中显示骨架；定稿后等待中显示静态占位；超时提示未能载入（旧会话里存过的截图照常显示）。
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AppWidgetData, LzBlock } from '@shared/types'
// 与 ArtifactBlock 共用沙箱载入页：以普通 URL 加载、不透明源，父页面 postMessage 发来完整 HTML 后 document.write
import sandboxUrl from './artifact/sandbox.html?url'
import { APP_MIN_H, clampAppHeight, frameHeightFromMessage, NEUTRAL_SHELL_CSS, neutralShellHtml, prepareAppHtml } from './lib/appFrame'
import { Spinner } from './ui'

type WidgetBlockT = Extract<LzBlock, { kind: 'widget' }>

const SANDBOX = 'allow-scripts allow-popups allow-forms allow-pointer-lock allow-downloads'
const DEFAULT_H = 315

let neutralSheet: CSSStyleSheet | null = null
function sheetOf(css: string): CSSStyleSheet {
  const s = new CSSStyleSheet()
  s.replaceSync(css)
  return s
}

export const AppFrameBlock = memo(function AppFrameBlock({ block, streaming }: { block: WidgetBlockT; streaming?: boolean }) {
  const d = (block.data && typeof block.data === 'object' ? block.data : {}) as AppWidgetData
  const title = d.title || d.templateName || ''
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [frameReady, setFrameReady] = useState(false)
  const sentRef = useRef(false)
  const [height, setHeight] = useState(() => clampAppHeight(d.frameHeight || d.height || DEFAULT_H))

  // 原网页 iframe 高度更新（文档到达时）
  useEffect(() => {
    if (d.frameHeight) setHeight(clampAppHeight(d.frameHeight))
  }, [d.frameHeight])

  // 取文档（lizhi-asset://…html）
  useEffect(() => {
    let alive = true
    setDoc(null)
    setLoadError(false)
    setFrameReady(false)
    sentRef.current = false
    if (!d.html) return
    fetch(d.html)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => alive && setDoc(prepareAppHtml(t, d.frameUrl)))
      .catch(() => alive && setLoadError(true))
    return () => {
      alive = false
    }
  }, [d.html, d.frameUrl])

  // 载入页就绪 / 组件高度消息
  useEffect(() => {
    if (!d.html) return
    const onMsg = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return
      const m = e.data as { __lzSandbox?: string } | null
      if (m && m.__lzSandbox === 'ready') {
        setFrameReady(true)
        return
      }
      const h = frameHeightFromMessage(e.data)
      if (h !== null && h >= APP_MIN_H) setHeight(clampAppHeight(h))
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [d.html])

  useEffect(() => {
    if (!frameReady || doc === null || sentRef.current) return
    const win = frameRef.current?.contentWindow
    if (!win) return
    sentRef.current = true
    win.postMessage({ __lzSandbox: 'load', html: doc }, '*')
  }, [frameReady, doc])

  // 外壳：荔枝Pro卡片（标题行 + 组件位置）
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    const sr = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    neutralSheet ??= sheetOf(NEUTRAL_SHELL_CSS)
    sr.adoptedStyleSheets = [neutralSheet]
    sr.innerHTML = neutralShellHtml(title)
  }, [title])

  let body: ReactNode
  if (d.html && !loadError) {
    body = (
      <>
        {doc === null && (
          <div slot="lz-app" className="lz-app-wait" style={{ height }}>
            <Spinner /> 正在载入组件…
          </div>
        )}
        <iframe
          key={d.html}
          ref={frameRef}
          slot="lz-app"
          className="lz-app-frame"
          title={title || '组件'}
          sandbox={SANDBOX}
          src={sandboxUrl}
          style={doc === null ? { display: 'none' } : { height, visibility: 'visible' }}
          allow="fullscreen; clipboard-write; autoplay"
        />
      </>
    )
  } else if (d.shot?.url && d.shot.state !== 'error') {
    // 旧会话：当时存下的截图照常显示（Pro 不再截图）
    body = <img slot="lz-app" className="lz-app-shot" src={d.shot.url} alt={title || '组件截图'} title="旧版组件截图" />
  } else if (loadError || d.missing) {
    body = (
      <div slot="lz-app" className="lz-app-wait is-static">
        {loadError ? '组件内容读取失败' : '组件未能载入：原网页没有把组件内容交给荔枝Pro'}
      </div>
    )
  } else if (streaming) {
    body = (
      <div slot="lz-app" className="lz-app-wait" style={{ height: Math.min(height, 160) }}>
        <Spinner /> 正在生成组件…
      </div>
    )
  } else {
    // 定稿后等待组件文档（最多 20 秒）：静态占位，不放常驻动画
    body = (
      <div slot="lz-app" className="lz-app-wait is-static" style={{ height: Math.min(height, 160) }}>
        正在载入组件…
      </div>
    )
  }

  return (
    <div ref={hostRef} className="lz-app" data-template={d.templateName || undefined} data-placeholder={d.placeholderId || undefined}>
      {body}
    </div>
  )
})
