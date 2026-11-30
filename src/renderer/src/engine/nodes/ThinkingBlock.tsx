/** 思考过程：折叠条「已思考 Ns · N 字」，展开后 markdown 渲染；流式时显示动画 */
import { memo, useEffect, useRef, useState } from 'react'
import { Brain, ChevronDown, ChevronRight } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { thinkingLabel } from './lib/theme'
import { MarkdownView } from './MarkdownBlock'
import { cx } from './ui'

/** 统计字数：中日韩字符按字计，其它按词计 */
export function countChars(text: string): number {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length
  const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length
  return cjk + words
}

export const ThinkingBlock = memo(function ThinkingBlock({ block, streaming }: { block: Extract<LzBlock, { kind: 'thinking' }>; streaming?: boolean }) {
  const [open, setOpen] = useState(false)
  const live = !!streaming
  // 流式时本地计时（主进程给出 seconds 时以其为准）
  const startRef = useRef<number>(Date.now())
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!live) return
    const t = window.setInterval(() => setElapsed((Date.now() - startRef.current) / 1000), 1000)
    return () => window.clearInterval(t)
  }, [live])
  const seconds = block.seconds ?? (elapsed > 0 ? elapsed : undefined)
  const chars = countChars(block.text)
  const label = thinkingLabel({ seconds, chars, streaming: live })
  const bodyRef = useRef<HTMLDivElement>(null)
  // 流式展开时自动滚到底部
  useEffect(() => {
    if (live && open && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight
  }, [block.text, live, open])
  return (
    <div className={cx('lz-thinking', open && 'is-open', live && 'is-live')}>
      <button type="button" className="lz-thinking-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Brain size={15} className="lz-thinking-icon" />
        <span className={cx('lz-thinking-label', live && 'lz-shimmer')}>{label}</span>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>
      {open && (
        <div ref={bodyRef} className={cx('lz-thinking-body', live && 'is-live')}>
          <MarkdownView text={block.text} streaming={live} />
        </div>
      )}
      {!open && live && block.text && (
        <div className="lz-thinking-peek" onClick={() => setOpen(true)}>
          {block.text.slice(-160).split('\n').filter(Boolean).pop()}
        </div>
      )}
    </div>
  )
})
