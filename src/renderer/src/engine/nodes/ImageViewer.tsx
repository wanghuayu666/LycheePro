/** 大图查看器：缩放（滚轮 / 按钮 / 双击）、拖拽平移、左右切换、下载、复制；Esc 关闭 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ChevronLeft, ChevronRight, Copy, Check, Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { copyImage, saveAsset } from './lib/platformApi'
import { useFlash } from './lib/hooks'

export interface ViewerImage {
  url: string
  mime?: string
  name?: string
  alt?: string
}

let root: Root | null = null
let host: HTMLDivElement | null = null

/** 打开查看器（全局单例） */
export function openImageViewer(images: ViewerImage[], index = 0): void {
  if (!images.length) return
  if (!host) {
    host = document.createElement('div')
    host.className = 'lz-viewer-host'
    document.body.appendChild(host)
    root = createRoot(host)
  }
  root!.render(<ImageViewer key={Date.now()} images={images} index={index} onClose={closeImageViewer} />)
}

export function closeImageViewer(): void {
  root?.render(null)
}

const MIN = 0.1
const MAX = 10

function ImageViewer(props: { images: ViewerImage[]; index: number; onClose: () => void }) {
  const { images, onClose } = props
  const [idx, setIdx] = useState(Math.min(props.index, images.length - 1))
  const [scale, setScale] = useState(1)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [copied, flashCopied] = useFlash()
  const [failed, setFailed] = useState(false)
  const drag = useRef<{ x: number; y: number; px: number; py: number; moved: boolean } | null>(null)
  const img = images[idx]

  const reset = useCallback(() => {
    setScale(1)
    setPos({ x: 0, y: 0 })
  }, [])

  const go = useCallback(
    (d: number) => {
      if (images.length < 2) return
      setIdx((i) => (i + d + images.length) % images.length)
      setFailed(false)
      reset()
    },
    [images.length, reset]
  )

  const zoom = useCallback((f: number) => setScale((s) => Math.min(MAX, Math.max(MIN, s * f))), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === '+' || e.key === '=') zoom(1.25)
      else if (e.key === '-') zoom(0.8)
      else if (e.key === '0') reset()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, zoom, reset, onClose])

  return (
    <div
      className="lz-viewer"
      role="dialog"
      aria-modal="true"
      onWheel={(e) => {
        const f = Math.exp(-e.deltaY * 0.0015)
        setScale((s) => Math.min(MAX, Math.max(MIN, s * f)))
      }}
      onMouseDown={(e) => {
        if (e.button !== 0) return
        drag.current = { x: e.clientX, y: e.clientY, px: pos.x, py: pos.y, moved: false }
      }}
      onMouseMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX - d.x
        const dy = e.clientY - d.y
        if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
        if (d.moved) setPos({ x: d.px + dx, y: d.py + dy })
      }}
      onMouseUp={(e) => {
        const d = drag.current
        drag.current = null
        // 点击空白处关闭
        if (d && !d.moved && (e.target as HTMLElement).classList.contains('lz-viewer-stage')) onClose()
      }}
    >
      <div className="lz-viewer-stage">
        {failed ? (
          <div className="lz-viewer-failed">图片加载失败</div>
        ) : (
          <img
            src={img.url}
            alt={img.alt || img.name || ''}
            draggable={false}
            onError={() => setFailed(true)}
            onDoubleClick={() => (scale === 1 ? setScale(2) : reset())}
            style={{ transform: `translate(${pos.x}px, ${pos.y}px) scale(${scale})` }}
          />
        )}
      </div>
      <div className="lz-viewer-bar" onMouseDown={(e) => e.stopPropagation()}>
        {images.length > 1 && (
          <span className="lz-viewer-count">
            {idx + 1} / {images.length}
          </span>
        )}
        <button type="button" title="缩小" onClick={() => zoom(0.8)}>
          <ZoomOut size={18} />
        </button>
        <span className="lz-viewer-scale">{Math.round(scale * 100)}%</span>
        <button type="button" title="放大" onClick={() => zoom(1.25)}>
          <ZoomIn size={18} />
        </button>
        <button type="button" title="还原" onClick={reset}>
          <RotateCcw size={17} />
        </button>
        <span className="lz-viewer-sep" />
        <button type="button" title="复制图片" onClick={async () => (await copyImage(img.url)) && flashCopied()}>
          {copied ? <Check size={18} /> : <Copy size={18} />}
        </button>
        <button type="button" title="下载" onClick={() => void saveAsset(img.url, img.name)}>
          <Download size={18} />
        </button>
        <button type="button" title="关闭（Esc）" onClick={onClose}>
          <X size={19} />
        </button>
      </div>
      {images.length > 1 && (
        <>
          <button type="button" className="lz-viewer-nav is-prev" title="上一张" onMouseDown={(e) => e.stopPropagation()} onClick={() => go(-1)}>
            <ChevronLeft size={26} />
          </button>
          <button type="button" className="lz-viewer-nav is-next" title="下一张" onMouseDown={(e) => e.stopPropagation()} onClick={() => go(1)}>
            <ChevronRight size={26} />
          </button>
        </>
      )}
    </div>
  )
}
