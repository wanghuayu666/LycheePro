/** 联网搜索结果 / 引用来源：横向卡片列表，点击外部打开 */
import { memo, useState } from 'react'
import { ChevronDown, ChevronRight, Globe, Search } from 'lucide-react'
import type { LzBlock, LzCitation } from '@shared/types'
import { hostOf, openExternal } from './lib/platformApi'
import { Favicon } from './MarkdownBlock'
import { cx } from './ui'

export function SourceCards({ items }: { items: LzCitation[] }) {
  return (
    <div className="lz-sources-row">
      {items.map((c, i) => (
        <button key={`${c.url}-${i}`} type="button" className="lz-source" title={c.snippet || c.title} onClick={() => openExternal(c.url)}>
          <span className="lz-source-title">{c.title || c.url}</span>
          <span className="lz-source-site">
            <Favicon c={c} size={14} />
            <span className="lz-source-host">{c.source || hostOf(c.url)}</span>
            <span className="lz-source-idx">{c.index ?? i + 1}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

export const SearchBlock = memo(function SearchBlock({ block, streaming }: { block: Extract<LzBlock, { kind: 'search' }>; streaming?: boolean }) {
  const [open, setOpen] = useState(true)
  const n = block.results.length
  return (
    <div className={cx('lz-sources', 'is-search')}>
      <button type="button" className="lz-sources-head" onClick={() => setOpen((v) => !v)}>
        <Search size={14} />
        <span className={cx(streaming && !n && 'lz-shimmer')}>
          {streaming && !n ? '正在搜索' : `已搜索 ${n} 个网页`}
          {block.query ? <span className="lz-sources-query">「{block.query}」</span> : null}
        </span>
        {n > 0 && (open ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
      </button>
      {open && n > 0 && <SourceCards items={block.results} />}
    </div>
  )
})

export const CitationsBlock = memo(function CitationsBlock({ block }: { block: Extract<LzBlock, { kind: 'citations' }> }) {
  if (!block.items.length) return null
  return (
    <div className="lz-sources is-citations">
      <div className="lz-sources-head is-static">
        <Globe size={14} />
        <span>来源 · {block.items.length}</span>
      </div>
      <SourceCards items={block.items} />
    </div>
  )
})
