/**
 * <MessageBlocks>：按顺序渲染一条助手消息的所有节点（引擎内部用；对外入口是 engine/EngineMessage）。
 * 性能：每个块独立 memo（块对象引用不变就不重渲染）；流式标记只给最后一个块。
 */
import { memo, useMemo, type ReactNode } from 'react'
import type { LzAsset, LzBlock, Platform } from '@shared/types'
import { BlocksProvider, collectCitations, type BlocksHostCallbacks } from './context'
import { MarkdownBlock } from './MarkdownBlock'
import { CodeBlock } from './CodeBlock'
import { ThinkingBlock } from './ThinkingBlock'
import { AudioBlock, FileBlock, FileCard, GalleryBlock, ImageBlock, ScreenshotBlock, VideoBlock } from './MediaBlocks'
import { openImageViewer } from './ImageViewer'
import { ChartBlock } from './ChartBlock'
import { DiagramBlock } from './DiagramBlock'
import { ArtifactBlock } from './ArtifactBlock'
import { CitationsBlock, SearchBlock } from './SourcesBlock'
import { ToolBlock } from './ToolBlock'
import { WidgetHost } from '../WidgetHost'
import { TaskBlockSlot } from './TaskBlockSlot'
import { ErrorBlock } from './ErrorBlock'
import { cx } from './ui'
import './theme.css'
import './blocks.css'

export interface MessageBlocksProps extends BlocksHostCallbacks {
  blocks: LzBlock[]
  platform: Platform | undefined
  streaming: boolean
  /** 是否画灰色圆角回复卡（UI 自己画卡片时传 false） */
  card?: boolean
  className?: string
}

/** 单个块分发 */
export const BlockView = memo(function BlockView({ block, streaming }: { block: LzBlock; streaming: boolean }) {
  switch (block.kind) {
    case 'markdown':
      return <MarkdownBlock block={block} streaming={streaming} />
    case 'thinking':
      return <ThinkingBlock block={block} streaming={streaming} />
    case 'code':
      return <CodeBlock block={block} streaming={streaming} />
    case 'image':
      return <ImageBlock block={block} />
    case 'gallery':
      return <GalleryBlock block={block} />
    case 'file':
      return <FileBlock block={block} />
    case 'video':
      return <VideoBlock block={block} />
    case 'audio':
      return <AudioBlock block={block} />
    case 'chart':
      return <ChartBlock block={block} streaming={streaming} />
    case 'diagram':
      return <DiagramBlock block={block} streaming={streaming} />
    case 'artifact':
      return <ArtifactBlock block={block} streaming={streaming} />
    case 'search':
      return <SearchBlock block={block} streaming={streaming} />
    case 'citations':
      return <CitationsBlock block={block} />
    case 'tool':
      return <ToolBlock block={block} streaming={streaming} />
    case 'widget':
      return <WidgetHost block={block} streaming={streaming} />
    case 'snapshot':
      return <div className="lz-legacy">旧版组件快照（Pro 不再显示）</div>
    case 'screenshot':
      return <ScreenshotBlock block={block} />
    case 'task':
      return <TaskBlockSlot taskId={block.taskId} />
    case 'error':
      return <ErrorBlock block={block} />
    default: {
      const unknown = block as { kind?: string }
      return <div className="lz-error">不支持的内容类型：{String(unknown.kind)}</div>
    }
  }
})

/** 引用来源列表：内容不变时保持同一引用，避免所有角标重渲染 */
function useStableCitations(blocks: LzBlock[]) {
  const list = collectCitations(blocks)
  const key = list.map((c) => `${c.index ?? ''}|${c.url}|${c.title}`).join('\n')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => list, [key])
}

export const MessageBlocks = memo(function MessageBlocks(props: MessageBlocksProps) {
  const { blocks, platform, streaming, card = true } = props
  const citations = useStableCitations(blocks)
  let body: ReactNode
  if (!blocks.length && streaming) {
    body = (
      <div className="lz-typing" aria-label="正在回复">
        <i />
        <i />
        <i />
      </div>
    )
  } else {
    body = blocks.map((b, i) => <BlockView key={b.id} block={b} streaming={streaming && i === blocks.length - 1} />)
  }
  return (
    <div className={cx('lz-skin lz-blocks', card && 'has-card', props.className)} data-skin="lizhi">
      <BlocksProvider
        platform={platform}
        citations={citations}
        renderTask={props.renderTask}
        onRetryAsset={props.onRetryAsset}
      >
        {body}
      </BlocksProvider>
    </div>
  )
})

/* ------------------------------------------------------------------ */
/* 用户消息内容                                                          */
/* ------------------------------------------------------------------ */

export const UserContent = memo(function UserContent(props: { text: string; attachments?: LzAsset[]; className?: string }) {
  const atts = props.attachments ?? []
  const images = atts.filter((a) => a.mime.startsWith('image/'))
  const files = atts.filter((a) => !a.mime.startsWith('image/'))
  return (
    <div className={cx('lz-skin lz-user', props.className)} data-skin="lizhi">
      {images.length > 0 && <UserImages images={images} />}
      {files.length > 0 && (
        <div className="lz-user-files">
          {files.map((f, i) => (
            <FileCardLite key={`${f.url}-${i}`} asset={f} />
          ))}
        </div>
      )}
      {props.text && <div className="lz-user-text">{props.text}</div>}
    </div>
  )
})

function UserImages({ images }: { images: LzAsset[] }) {
  return (
    <div className={cx('lz-user-images', images.length === 1 && 'is-single')}>
      {images.map((a, i) => (
        <button
          key={`${a.url}-${i}`}
          type="button"
          className="lz-user-thumb"
          title={a.name || '图片'}
          onClick={() => openImageViewer(images.map((x) => ({ url: x.url, mime: x.mime, name: x.name })), i)}
        >
          {a.state === 'pending' ? <span className="lz-skeleton" /> : <img src={a.url} alt={a.name || ''} loading="lazy" />}
        </button>
      ))}
    </div>
  )
}

function FileCardLite({ asset }: { asset: LzAsset }) {
  return <FileCard asset={asset} compact />
}
