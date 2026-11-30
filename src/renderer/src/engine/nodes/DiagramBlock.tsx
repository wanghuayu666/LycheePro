/** 架构图 / 流程图：mermaid（懒加载、主题跟随）、svg（净化后 Shadow DOM 渲染）、graphviz（降级为源码） */
import { memo, useEffect, useMemo, useState } from 'react'
import { Code, Download, Expand, Image as ImageIcon } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { mermaidTheme } from './lib/theme'
import { useBlocksEnv } from './context'
import { renderMermaid } from './lib/engines'
import { useThrottled } from './lib/hooks'
import { downloadBlob, downloadText } from './lib/platformApi'
import { sanitizeSvg } from './lib/sanitize'
import { CopyButton, IconButton, ShadowHtml, Spinner, cx } from './ui'
import { CodeView } from './CodeBlock'
import { openImageViewer } from './ImageViewer'

const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

/** SVG → PNG 下载 */
async function downloadSvgAsPng(svg: string, name: string) {
  const img = new Image()
  img.src = svgDataUrl(svg)
  await img.decode()
  const scale = 2
  const w = img.naturalWidth || 800
  const h = img.naturalHeight || 600
  const canvas = document.createElement('canvas')
  canvas.width = w * scale
  canvas.height = h * scale
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  canvas.toBlob((b) => b && downloadBlob(b, name), 'image/png')
}

const DIAGRAM_CSS = `.lz-snap-root{display:flex;justify-content:center;overflow-x:auto}.lz-snap-root svg{max-width:100%;height:auto}`

/** mermaid 视图（markdown 中的 ```mermaid、diagram 块、artifact 共用） */
export const MermaidView = memo(function MermaidView(props: { source: string; streaming?: boolean; title?: string; toolbar?: boolean }) {
  const env = useBlocksEnv()
  const theme = mermaidTheme(env.dark)
  const src = useThrottled(props.source, 400, !!props.streaming)
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showSource, setShowSource] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    renderMermaid(src.trim(), theme)
      .then((out) => {
        if (!alive) return
        setSvg(sanitizeSvg(out))
        setError(null)
      })
      .catch((e) => {
        if (!alive) return
        // 流式中源码不完整，保留上一次成功的结果，不报错
        if (!props.streaming) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => alive && setLoading(false))
    return () => {
      alive = false
    }
  }, [src, theme, props.streaming])

  const toolbar = props.toolbar !== false
  return (
    <div className="lz-diagram">
      {toolbar && (
        <div className="lz-diagram-head">
          <span className="lz-diagram-title">{props.title || 'Mermaid'}</span>
          {loading && <Spinner size={12} />}
          <span className="lz-flex1" />
          <IconButton title={showSource ? '查看图' : '查看源码'} active={showSource} onClick={() => setShowSource((v) => !v)}>
            {showSource ? <ImageIcon size={14} /> : <Code size={14} />}
          </IconButton>
          {svg && (
            <>
              <IconButton title="放大查看" onClick={() => openImageViewer([{ url: svgDataUrl(svg), mime: 'image/svg+xml', name: `${props.title || 'diagram'}.svg` }], 0)}>
                <Expand size={14} />
              </IconButton>
              <IconButton title="下载 SVG" onClick={() => downloadText(svg, `${props.title || 'diagram'}.svg`, 'image/svg+xml')}>
                <Download size={14} />
              </IconButton>
              <IconButton title="下载 PNG" label="PNG" onClick={() => void downloadSvgAsPng(svg, `${props.title || 'diagram'}.png`)}>
                <ImageIcon size={14} />
              </IconButton>
            </>
          )}
          <CopyButton getText={() => props.source} title="复制源码" />
        </div>
      )}
      {showSource ? (
        <CodeView code={props.source} lang="mermaid" bare />
      ) : error && !svg ? (
        <div className="lz-diagram-error">
          <div>图表渲染失败：{error.split('\n')[0]}</div>
          <CodeView code={props.source} lang="mermaid" bare />
        </div>
      ) : svg ? (
        <ShadowHtml html={svg} className={cx('lz-diagram-svg', loading && 'is-stale')} extraCss={DIAGRAM_CSS} />
      ) : (
        <div className="lz-diagram-loading">
          <Spinner /> 正在绘制图表…
        </div>
      )}
    </div>
  )
})

/** 净化后的 SVG 视图 */
export const SvgView = memo(function SvgView(props: { source: string; title?: string }) {
  const clean = useMemo(() => sanitizeSvg(props.source), [props.source])
  return (
    <div className="lz-diagram">
      <div className="lz-diagram-head">
        <span className="lz-diagram-title">{props.title || 'SVG'}</span>
        <span className="lz-flex1" />
        <IconButton title="放大查看" onClick={() => openImageViewer([{ url: svgDataUrl(clean), mime: 'image/svg+xml', name: 'image.svg' }], 0)}>
          <Expand size={14} />
        </IconButton>
        <IconButton title="下载 SVG" onClick={() => downloadText(clean, `${props.title || 'image'}.svg`, 'image/svg+xml')}>
          <Download size={14} />
        </IconButton>
        <CopyButton getText={() => props.source} title="复制源码" />
      </div>
      <ShadowHtml html={clean} className="lz-diagram-svg" extraCss={DIAGRAM_CSS} />
    </div>
  )
})

export const DiagramBlock = memo(function DiagramBlock({ block, streaming }: { block: Extract<LzBlock, { kind: 'diagram' }>; streaming?: boolean }) {
  if (block.engine === 'mermaid') return <MermaidView source={block.source} streaming={streaming} title={block.title} />
  if (block.engine === 'svg') return <SvgView source={block.source} title={block.title} />
  return (
    <div className="lz-diagram">
      <div className="lz-diagram-head">
        <span className="lz-diagram-title">{block.title || 'Graphviz'}</span>
        <span className="lz-diagram-note">暂以源码显示</span>
      </div>
      <CodeView code={block.source} lang="dot" bare />
    </div>
  )
})
