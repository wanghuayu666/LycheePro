/**
 * 可交互产物（Claude Artifacts / ChatGPT Canvas / Gemini Canvas / HTML 演示）。
 * html / react / svg 跑在沙箱 iframe（无 allow-same-origin，srcdoc 注入，高度自适应）；
 * mermaid / markdown / code 用对应块渲染。
 */
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react'
import { AppWindow, Code, Download, ExternalLink, Eye, Maximize2, Minimize2, RotateCcw, Sparkles } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { useBlocksEnv } from './context'
import { buildSandboxDoc, buildStandaloneHtml, type SandboxType } from './artifact/srcdoc'
// 沙箱载入页：以普通 URL 加载，不继承主窗口 CSP（srcdoc 会继承 script-src 'self'，导致内联脚本无法运行）
import sandboxUrl from './artifact/sandbox.html?url'
import { downloadText, openExternal, openHtmlInBrowser } from './lib/platformApi'
import { Badge, CopyButton, IconButton, Spinner, cx } from './ui'
import { CodeView, langExt } from './CodeBlock'
import { MermaidView } from './DiagramBlock'
import { MarkdownView } from './MarkdownBlock'

type ArtifactBlockT = Extract<LzBlock, { kind: 'artifact' }>

const SANDBOX = 'allow-scripts allow-popups allow-modals allow-forms'
const MAX_HEIGHT = 1400

interface FrameMsg {
  __lz?: string
  id?: string
  type?: string
  height?: number
  message?: string
  url?: string
}

/** 沙箱 iframe（可单独复用：markdown 代码块的「运行预览」、vega-lite 图表） */
export const ArtifactFrame = memo(function ArtifactFrame(props: {
  type: SandboxType
  source: string
  allowNetwork?: boolean
  title?: string
  /** 改变它会重新运行 */
  runKey?: number
  /** 全屏时撑满 */
  fill?: boolean
  initialHeight?: number
  className?: string
}) {
  const { dark } = useBlocksEnv()
  const frameId = useId()
  const ref = useRef<HTMLIFrameElement>(null)
  const [doc, setDoc] = useState<string | null>(null)
  const [height, setHeight] = useState(props.initialHeight ?? (props.type === 'svg' ? 160 : 360))
  const [errors, setErrors] = useState<string[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [buildError, setBuildError] = useState<string | null>(null)
  const [frameReady, setFrameReady] = useState(false)
  const sentRef = useRef(false)
  // 每次重新生成文档都换一个新的 iframe（document.write 只能写一次）
  const [gen, setGen] = useState(0)

  useEffect(() => {
    let alive = true
    setErrors([])
    setNotice(null)
    setBuildError(null)
    setFrameReady(false)
    sentRef.current = false
    setGen((g) => g + 1)
    setDoc(null)
    buildSandboxDoc({ frameId, type: props.type, source: props.source, allowNetwork: props.allowNetwork, dark })
      .then((d) => alive && setDoc(d))
      .catch((e) => alive && setBuildError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [frameId, props.type, props.source, props.allowNetwork, dark, props.runKey])

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return
      const d = e.data as FrameMsg & { __lzSandbox?: string }
      if (d && d.__lzSandbox === 'ready') {
        setFrameReady(true)
        return
      }
      if (!d || d.__lz !== 'artifact' || d.id !== frameId) return
      if (d.type === 'height' && typeof d.height === 'number') setHeight(Math.min(MAX_HEIGHT, Math.max(48, d.height)))
      else if (d.type === 'error' && d.message) setErrors((xs) => (xs.includes(d.message!) || xs.length > 4 ? xs : [...xs, d.message!]))
      else if (d.type === 'notice' && d.message) setNotice(d.message)
      else if (d.type === 'open' && d.url && /^https?:/i.test(d.url)) openExternal(d.url)
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [frameId])

  // 载入页就绪 + 文档生成完毕 → 发送一次
  useEffect(() => {
    if (!frameReady || doc === null || sentRef.current) return
    const win = ref.current?.contentWindow
    if (!win) return
    sentRef.current = true
    win.postMessage({ __lzSandbox: 'load', html: doc }, '*')
  }, [frameReady, doc])

  if (buildError) return <div className="lz-artifact-error">无法生成预览：{buildError}</div>
  return (
    <div className={cx('lz-frame-wrap', props.fill && 'is-fill', props.className)}>
      {doc === null && (
        <div className="lz-frame-loading" style={{ height }}>
          <Spinner /> 正在准备运行环境…
        </div>
      )}
      <iframe
        ref={ref}
        key={gen}
        className="lz-frame"
        title={props.title || '荔枝Pro沙箱'}
        sandbox={SANDBOX}
        src={sandboxUrl}
        style={doc === null ? { display: 'none' } : props.fill ? undefined : { height }}
        allow="fullscreen; clipboard-write; autoplay"
      />
      {notice && <div className="lz-frame-notice">{notice}</div>}
      {errors.length > 0 && (
        <div className="lz-frame-errors">
          {errors.map((m, i) => (
            <div key={i}>⚠ {m}</div>
          ))}
        </div>
      )}
    </div>
  )
})

const TYPE_LABEL: Record<ArtifactBlockT['type'], string> = {
  html: 'HTML',
  react: 'React',
  svg: 'SVG',
  markdown: '文档',
  code: '代码',
  mermaid: '图表'
}

function artifactLang(b: ArtifactBlockT): string {
  switch (b.type) {
    case 'html':
      return 'html'
    case 'react':
      return b.lang || 'jsx'
    case 'svg':
      return 'xml'
    case 'markdown':
      return 'markdown'
    case 'mermaid':
      return 'mermaid'
    case 'code':
      return b.lang || 'text'
  }
}

function artifactFilename(b: ArtifactBlockT): string {
  const base = (b.title || 'artifact').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'artifact'
  const ext = b.type === 'html' ? 'html' : b.type === 'react' ? (b.lang === 'tsx' ? 'tsx' : 'jsx') : b.type === 'svg' ? 'svg' : b.type === 'markdown' ? 'md' : b.type === 'mermaid' ? 'mmd' : langExt(b.lang || 'txt')
  return `${base}.${ext}`
}

export const ArtifactBlock = memo(function ArtifactBlock({ block, streaming }: { block: ArtifactBlockT; streaming?: boolean }) {
  const runsInFrame = block.type === 'html' || block.type === 'react' || block.type === 'svg'
  const hasPreview = block.type !== 'code'
  const [view, setView] = useState<'preview' | 'source'>('preview')
  const [runKey, setRunKey] = useState(0)
  const [full, setFull] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const showSource = streaming || !hasPreview || view === 'source'

  useEffect(() => {
    const onFs = () => setFull(document.fullscreenElement === wrapRef.current)
    document.addEventListener('fullscreenchange', onFs)
    return () => document.removeEventListener('fullscreenchange', onFs)
  }, [])

  const toggleFull = useCallback(() => {
    const el = wrapRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else if (el.requestFullscreen) void el.requestFullscreen().catch(() => setFull((v) => !v))
    else setFull((v) => !v)
  }, [])

  const openInBrowser = useCallback(async () => {
    if (!runsInFrame) return
    const html = await buildStandaloneHtml(block.type as SandboxType, block.source, block.title)
    await openHtmlInBrowser(html, artifactFilename({ ...block, type: 'html' }))
  }, [block, runsInFrame])

  return (
    <div ref={wrapRef} className={cx('lz-artifact', full && 'is-full')}>
      <div className="lz-artifact-head">
        <span className="lz-artifact-icon">{block.type === 'react' || block.type === 'html' ? <AppWindow size={15} /> : <Sparkles size={15} />}</span>
        <span className="lz-artifact-title" title={block.title}>
          {block.title || '未命名产物'}
        </span>
        <Badge>{TYPE_LABEL[block.type]}</Badge>
        {streaming && (
          <span className="lz-artifact-status">
            <Spinner size={12} /> 生成中
          </span>
        )}
        <span className="lz-flex1" />
        {hasPreview && !streaming && (
          <span className="lz-seg">
            <button type="button" className={cx(view === 'preview' && 'is-on')} onClick={() => setView('preview')}>
              <Eye size={13} /> 预览
            </button>
            <button type="button" className={cx(view === 'source' && 'is-on')} onClick={() => setView('source')}>
              <Code size={13} /> 源码
            </button>
          </span>
        )}
        <span className="lz-artifact-actions">
          {runsInFrame && !streaming && view === 'preview' && (
            <IconButton title="重新运行" onClick={() => setRunKey((k) => k + 1)}>
              <RotateCcw size={14} />
            </IconButton>
          )}
          <IconButton title={full ? '退出全屏' : '全屏'} onClick={toggleFull}>
            {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <CopyButton getText={() => block.source} title="复制源码" />
          <IconButton title="下载" onClick={() => downloadText(block.source, artifactFilename(block))}>
            <Download size={14} />
          </IconButton>
          {runsInFrame && !streaming && (
            <IconButton title="在浏览器打开" onClick={() => void openInBrowser()}>
              <ExternalLink size={14} />
            </IconButton>
          )}
        </span>
      </div>
      <div className="lz-artifact-body">
        {showSource ? (
          <CodeView code={block.source} lang={artifactLang(block)} streaming={streaming} bare collapsible={!full} />
        ) : runsInFrame ? (
          <ArtifactFrame type={block.type as SandboxType} source={block.source} allowNetwork={block.allowNetwork} title={block.title} runKey={runKey} fill={full} />
        ) : block.type === 'mermaid' ? (
          <MermaidView source={block.source} />
        ) : (
          <div className="lz-artifact-doc">
            <MarkdownView text={block.source} />
          </div>
        )}
      </div>
    </div>
  )
})
