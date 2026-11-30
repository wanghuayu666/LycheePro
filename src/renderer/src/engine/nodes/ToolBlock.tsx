/** 工具调用卡：名称、状态、输入、输出、产物图片；可折叠 */
import { memo, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleX, Wrench } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { CodeView } from './CodeBlock'
import { ImageGrid, FileCard } from './MediaBlocks'
import { Spinner, cx } from './ui'

/** 输入是 JSON 时美化 */
/** 状态 → 文案（未知状态按已完成显示，兼容旧数据） */
function stateText(status: string): string {
  if (status === 'running') return '运行中'
  if (status === 'error') return '失败'
  if (status === 'incomplete') return '未完成'
  return '已完成'
}

function pretty(s?: string): { text: string; lang: string } | null {
  if (!s) return null
  const t = s.trim()
  if (/^[{[]/.test(t)) {
    try {
      return { text: JSON.stringify(JSON.parse(t), null, 2), lang: 'json' }
    } catch {
      /* 非 JSON */
    }
  }
  return { text: s, lang: 'text' }
}

export const ToolBlock = memo(function ToolBlock({ block }: { block: Extract<LzBlock, { kind: 'tool' }>; streaming?: boolean }) {
  const status = block.status ?? 'done'
  const [open, setOpen] = useState(false)
  const input = useMemo(() => pretty(block.input), [block.input])
  const output = useMemo(() => pretty(block.output), [block.output])
  const images = (block.assets ?? []).filter((a) => a.mime.startsWith('image/'))
  const files = (block.assets ?? []).filter((a) => !a.mime.startsWith('image/'))
  return (
    <div className={cx('lz-tool', `is-${status}`, open && 'is-open')}>
      <button type="button" className="lz-tool-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        {/* 未完成：灰色虚线圈，不转圈（颜色沿用现有灰色 token） */}
        <span className="lz-tool-status" style={status === 'incomplete' ? { color: 'var(--lz-muted)' } : undefined}>
          {status === 'running' ? <Spinner size={14} /> : status === 'error' ? <CircleX size={15} /> : status === 'incomplete' ? <CircleDashed size={15} /> : <CircleCheck size={15} />}
        </span>
        <Wrench size={13} className="lz-tool-icon" />
        <span className={cx('lz-tool-name', status === 'running' && 'lz-shimmer')}>{block.name}</span>
        <span className="lz-tool-state" title={status === 'incomplete' || status === 'error' ? block.output || undefined : undefined}>
          {stateText(status)}
        </span>
        <span className="lz-flex1" />
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <div className="lz-tool-body">
          {input && (
            <div className="lz-tool-sec">
              <div className="lz-tool-sec-title">输入</div>
              <CodeView code={input.text} lang={input.lang} bare />
            </div>
          )}
          {output && (
            <div className="lz-tool-sec">
              <div className="lz-tool-sec-title">输出</div>
              <CodeView code={output.text} lang={output.lang} bare />
            </div>
          )}
          {!input && !output && !images.length && !files.length && <div className="lz-tool-empty">没有可显示的内容</div>}
        </div>
      )}
      {images.length > 0 && (
        <div className="lz-tool-assets">
          <ImageGrid images={images} blockId={block.id} />
        </div>
      )}
      {files.length > 0 && (
        <div className="lz-tool-assets">
          {files.map((f, i) => (
            <FileCard key={i} asset={f} compact />
          ))}
        </div>
      )}
    </div>
  )
})
