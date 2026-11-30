/** 图片 / 多图 / 文件 / 视频 / 音频 / 截图 */
import { memo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  Download,
  File as FileIcon,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  ImageOff,
  RefreshCw
} from 'lucide-react'
import type { LzAsset, LzBlock } from '@shared/types'
import { useBlocksEnv } from './context'
import { formatBytes, openAsset, saveAsset } from './lib/platformApi'
import { openImageViewer, type ViewerImage } from './ImageViewer'
import { Badge, IconButton, Spinner, cx } from './ui'

const toViewer = (a: LzAsset, alt?: string): ViewerImage => ({ url: a.url, mime: a.mime, name: a.name, alt })

/* ------------------------------------------------------------------ */
/* 单张图片（带 pending 骨架 / error 重试）                              */
/* ------------------------------------------------------------------ */

export function AssetImage(props: {
  asset: LzAsset
  blockId: string
  alt?: string
  className?: string
  style?: CSSProperties
  /** 按原比例占位（避免布局跳动） */
  keepRatio?: boolean
  onOpen?: () => void
  children?: ReactNode
}) {
  const { asset } = props
  const env = useBlocksEnv()
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [retry, setRetry] = useState(0)
  const ratio = asset.width && asset.height ? `${asset.width} / ${asset.height}` : undefined
  const style: CSSProperties = { ...(props.keepRatio && ratio ? { aspectRatio: ratio } : {}), ...props.style }

  if (asset.state === 'pending' || (!asset.url && asset.state !== 'error')) {
    return (
      <div className={cx('lz-img', 'is-pending', props.className)} style={{ aspectRatio: ratio ?? '1 / 1', ...props.style }}>
        <div className="lz-skeleton" />
        <span className="lz-img-hint">
          <Spinner size={13} /> 图片生成中…
        </span>
      </div>
    )
  }
  if (asset.state === 'error' || failed) {
    return (
      <div className={cx('lz-img', 'is-error', props.className)} style={{ aspectRatio: ratio ?? '4 / 3', ...props.style }}>
        <ImageOff size={22} />
        <span>图片加载失败</span>
        <button
          type="button"
          className="lz-btn-sm"
          onClick={() => {
            setFailed(false)
            setLoaded(false)
            setRetry((n) => n + 1)
            env.onRetryAsset?.(asset, props.blockId)
          }}
        >
          <RefreshCw size={13} /> 重试
        </button>
      </div>
    )
  }
  const src = retry && !asset.url.startsWith('data:') ? `${asset.url}${asset.url.includes('?') ? '&' : '?'}r=${retry}` : asset.url
  return (
    <div className={cx('lz-img', !loaded && 'is-loading', props.className)} style={style} onClick={props.onOpen}>
      {!loaded && <div className="lz-skeleton" />}
      <img src={src} alt={props.alt || asset.name || ''} loading="lazy" decoding="async" draggable onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
      {props.children}
    </div>
  )
}

export const ImageBlock = memo(function ImageBlock({ block }: { block: Extract<LzBlock, { kind: 'image' }> }) {
  const { asset } = block
  // 按原尺寸显示，最大宽度自适应容器；小图不放大
  const maxW = asset.width ? Math.min(asset.width, 640) : undefined
  return (
    <figure className="lz-image-block" style={maxW ? { maxWidth: maxW } : undefined}>
      <AssetImage asset={asset} blockId={block.id} alt={block.alt} keepRatio onOpen={() => openImageViewer([toViewer(asset, block.alt)], 0)} />
      {block.prompt && <figcaption className="lz-image-prompt">{block.prompt}</figcaption>}
    </figure>
  )
})

/** 多图网格：2 张并排；3 张左大右二；4 张 2×2；更多三列 */
export function ImageGrid(props: { images: LzAsset[]; blockId: string; alt?: string }) {
  const { images } = props
  const n = images.length
  const layout = n === 1 ? 'one' : n === 2 ? 'two' : n === 3 ? 'three' : n === 4 ? 'four' : 'many'
  const viewer = images.map((a) => toViewer(a, props.alt))
  return (
    <div className={cx('lz-gallery', `is-${layout}`)}>
      {images.map((a, i) => (
        <AssetImage key={`${a.url}-${i}`} asset={a} blockId={props.blockId} alt={props.alt} className="lz-gallery-item" onOpen={() => openImageViewer(viewer, i)} />
      ))}
    </div>
  )
}

export const GalleryBlock = memo(function GalleryBlock({ block }: { block: Extract<LzBlock, { kind: 'gallery' }> }) {
  return <ImageGrid images={block.images} blockId={block.id} alt={block.alt} />
})

/* ------------------------------------------------------------------ */
/* 文件                                                                 */
/* ------------------------------------------------------------------ */

function fileIcon(mime: string, name = ''): ReactNode {
  const m = mime.toLowerCase()
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (m.startsWith('image/')) return <FileImage size={22} />
  if (m.startsWith('audio/')) return <FileMusic size={22} />
  if (m.startsWith('video/')) return <FilePlay size={22} />
  if (/zip|tar|gzip|rar|7z|compressed/.test(m) || ['zip', 'rar', '7z', 'gz', 'tgz'].includes(ext)) return <FileArchive size={22} />
  if (/sheet|excel|csv/.test(m) || ['xlsx', 'xls', 'csv', 'numbers'].includes(ext)) return <FileSpreadsheet size={22} />
  if (/json|javascript|typescript|x-python|html|xml|x-sh/.test(m) || ['js', 'ts', 'py', 'json', 'html', 'css', 'sh', 'go', 'rs', 'java'].includes(ext))
    return <FileCode size={22} />
  if (/pdf|text|word|document|markdown|rtf/.test(m) || ['pdf', 'txt', 'md', 'doc', 'docx', 'pages'].includes(ext)) return <FileText size={22} />
  return <FileIcon size={22} />
}

function fileKind(mime: string, name = ''): string {
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : ''
  if (ext && ext.length <= 5) return ext
  const sub = mime.split('/')[1]
  return sub ? sub.toUpperCase().slice(0, 8) : '文件'
}

export function FileCard(props: { asset: LzAsset; compact?: boolean }) {
  const { asset } = props
  const name = asset.name || '未命名文件'
  const pending = asset.state === 'pending'
  const error = asset.state === 'error'
  return (
    <div className={cx('lz-file', props.compact && 'is-compact', error && 'is-error')} title={name}>
      <span className="lz-file-icon">{pending ? <Spinner size={18} /> : fileIcon(asset.mime, name)}</span>
      <span className="lz-file-meta">
        <span className="lz-file-name">{name}</span>
        <span className="lz-file-sub">
          {pending ? '下载中…' : error ? '下载失败' : [fileKind(asset.mime, name), formatBytes(asset.bytes)].filter(Boolean).join(' · ')}
        </span>
      </span>
      {!pending && !error && asset.url && (
        <span className="lz-file-actions">
          <IconButton title="打开" onClick={() => void openAsset(asset.url)}>
            <FolderOpen size={15} />
          </IconButton>
          <IconButton title="保存" onClick={() => void saveAsset(asset.url, asset.name)}>
            <Download size={15} />
          </IconButton>
        </span>
      )}
    </div>
  )
}

export const FileBlock = memo(function FileBlock({ block }: { block: Extract<LzBlock, { kind: 'file' }> }) {
  return <FileCard asset={block.asset} />
})

/* ------------------------------------------------------------------ */
/* 视频 / 音频                                                           */
/* ------------------------------------------------------------------ */

export const VideoBlock = memo(function VideoBlock({ block }: { block: Extract<LzBlock, { kind: 'video' }> }) {
  const { asset, poster } = block
  const [failed, setFailed] = useState(false)
  const ratio = asset.width && asset.height ? `${asset.width} / ${asset.height}` : '16 / 9'
  if (asset.state === 'pending')
    return (
      <div className="lz-video is-pending" style={{ aspectRatio: ratio }}>
        <div className="lz-skeleton" />
        <span className="lz-img-hint">
          <Spinner size={13} /> 视频生成中…
        </span>
      </div>
    )
  if (asset.state === 'error' || failed) return <FileCard asset={{ ...asset, state: 'error' }} />
  return (
    <div className="lz-video" style={{ maxWidth: asset.width ? Math.min(asset.width, 720) : 720 }}>
      <video src={asset.url} poster={poster?.url} controls preload="metadata" playsInline onError={() => setFailed(true)} style={{ aspectRatio: ratio }} />
      <div className="lz-media-foot">
        <span className="lz-media-name">{asset.name || '视频'}</span>
        <IconButton title="保存视频" onClick={() => void saveAsset(asset.url, asset.name)}>
          <Download size={14} />
        </IconButton>
      </div>
    </div>
  )
})

export const AudioBlock = memo(function AudioBlock({ block }: { block: Extract<LzBlock, { kind: 'audio' }> }) {
  const { asset } = block
  if (asset.state === 'pending' || asset.state === 'error') return <FileCard asset={asset} />
  return (
    <div className="lz-audio">
      <div className="lz-media-foot">
        <FileMusic size={16} />
        <span className="lz-media-name">{asset.name || '音频'}</span>
        {asset.bytes ? <span className="lz-media-size">{formatBytes(asset.bytes)}</span> : null}
        <span className="lz-flex1" />
        <IconButton title="保存音频" onClick={() => void saveAsset(asset.url, asset.name)}>
          <Download size={14} />
        </IconButton>
      </div>
      <audio src={asset.url} controls preload="metadata" />
    </div>
  )
})

/* ------------------------------------------------------------------ */
/* 截图（L4）                                                            */
/* ------------------------------------------------------------------ */

/** 旧版截图块（Pro 不再产生）：旧会话按图片显示 */
export const ScreenshotBlock = memo(function ScreenshotBlock({ block }: { block: Extract<LzBlock, { kind: 'screenshot' }> }) {
  const maxW = block.asset.width ? Math.min(block.asset.width, 760) : undefined
  return (
    <div className="lz-shot" style={maxW ? { maxWidth: maxW } : undefined}>
      <AssetImage asset={block.asset} blockId={block.id} keepRatio onOpen={() => openImageViewer([toViewer(block.asset, '截图')], 0)}>
        <Badge className="lz-corner-badge">旧版截图</Badge>
      </AssetImage>
    </div>
  )
})
