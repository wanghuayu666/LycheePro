/**
 * Markdown 块：react-markdown + GFM（表格 / 任务列表 / 脚注 / 删除线）+ KaTeX 公式。
 * - 公式写法兼容（\( \) \[ \] $ $$），引用角标 → 来源芯片
 * - ```mermaid → 图；```html / ```svg → 可「运行预览」
 * - 流式：按顶层块分段 memo，只重渲染最后一段；末尾闪烁光标；半截表格 / 公式不闪烁
 */
import { createContext, memo, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { INLINE_BADGE_MARK } from '@shared/genui'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import type { Element as HastElement, ElementContent, Root as HastRoot, RootContent } from 'hast'
import type { LzBlock, LzCitation } from '@shared/types'
import 'katex/dist/katex.min.css'
import { Check, Download, Table as TableIcon } from 'lucide-react'
import { findCitation, useBlocksEnv } from './context'
import { CITE_SCHEME, preprocessMath, splitChunks, stabilizeStreaming, transformCitations } from './lib/markdownPre'
import { readTable, tableToCsv, tableToMarkdown } from './lib/table'
import { copyText, downloadText, hostOf, openExternal } from './lib/platformApi'
import { CodeView } from './CodeBlock'
import { MermaidView } from './DiagramBlock'
import { openImageViewer } from './ImageViewer'
import { IconButton, cx } from './ui'

/* ------------------------------------------------------------------ */
/* 插件                                                                 */
/* ------------------------------------------------------------------ */

/** 在最后一个文本容器末尾追加流式光标 */
function rehypeCursor() {
  return (tree: HastRoot) => {
    let node: HastRoot | HastElement = tree
    for (;;) {
      const kids: (RootContent | ElementContent)[] = node.children
      let last: RootContent | ElementContent | undefined
      for (let i = kids.length - 1; i >= 0; i--) {
        const k = kids[i]
        if (k.type === 'text' && !k.value.trim()) continue
        last = k
        break
      }
      if (!last || last.type !== 'element') break
      const tag = last.tagName
      const cls = String((last.properties?.className as string[] | undefined)?.join(' ') ?? '')
      if (tag === 'pre' || tag === 'table' || tag === 'svg' || tag === 'img' || tag === 'hr' || tag === 'br' || cls.includes('katex') || cls.includes('footnotes')) break
      if (!last.children.length) break
      node = last
    }
    const cursor: HastElement = { type: 'element', tagName: 'span', properties: { className: ['lz-cursor'] }, children: [] }
    ;(node.children as ElementContent[]).push(cursor)
  }
}

const REMARK = [[remarkGfm, { singleTilde: false }], remarkMath] as NonNullable<Parameters<typeof Markdown>[0]['remarkPlugins']>
const REHYPE = [[rehypeKatex, { throwOnError: false, strict: false, output: 'htmlAndMathml' }]] as NonNullable<Parameters<typeof Markdown>[0]['rehypePlugins']>
const REHYPE_CURSOR = [...REHYPE, rehypeCursor] as NonNullable<Parameters<typeof Markdown>[0]['rehypePlugins']>

function urlTransform(url: string, key: string, node: Readonly<HastElement>): string | null | undefined {
  if (url.startsWith(CITE_SCHEME) || /^lizhi-asset:/i.test(url)) return url
  if (/^data:image\//i.test(url) && node.tagName === 'img' && key === 'src') return url
  if (/^blob:/i.test(url) && node.tagName === 'img') return url
  return defaultUrlTransform(url)
}

function hastText(n: ElementContent | HastElement): string {
  if (n.type === 'text') return n.value
  if (n.type === 'element') return n.children.map(hastText).join('')
  return ''
}

/* ------------------------------------------------------------------ */
/* 引用芯片                                                             */
/* ------------------------------------------------------------------ */

export function CiteChip({ n }: { n: number }) {
  const env = useBlocksEnv()
  const c = findCitation(env.citations, n)
  const [pop, setPop] = useState<{ x: number; y: number; below: boolean } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const label = String(n)
  const show = (el: HTMLElement) => {
    window.clearTimeout(timer.current)
    const r = el.getBoundingClientRect()
    const below = r.top < 180
    setPop({ x: Math.min(Math.max(8, r.left + r.width / 2 - 150), window.innerWidth - 308), y: below ? r.bottom + 6 : r.top - 6, below })
  }
  const hide = () => {
    timer.current = window.setTimeout(() => setPop(null), 120)
  }
  return (
    <span className="lz-cite-wrap">
      <a
        className={cx('lz-cite', !c && 'is-missing')}
        href={c?.url || '#'}
        onClick={(e) => {
          e.preventDefault()
          if (c?.url) openExternal(c.url)
        }}
        onMouseEnter={(e) => c && show(e.currentTarget)}
        onMouseLeave={hide}
      >
        {label}
      </a>
      {pop && c && (
        <span
          className={cx('lz-cite-pop', pop.below && 'is-below')}
          style={{ left: pop.x, top: pop.y }}
          onMouseEnter={() => window.clearTimeout(timer.current)}
          onMouseLeave={hide}
          onClick={() => openExternal(c.url)}
        >
          <span className="lz-cite-pop-site">
            <Favicon c={c} size={14} />
            {c.source || hostOf(c.url)}
          </span>
          <span className="lz-cite-pop-title">{c.title || c.url}</span>
          {c.snippet && <span className="lz-cite-pop-snippet">{c.snippet}</span>}
        </span>
      )}
    </span>
  )
}

/** 站点图标：有 favicon 用 favicon，否则首字母色块（不额外发网络请求） */
export function Favicon({ c, size = 16 }: { c: LzCitation; size?: number }) {
  const [bad, setBad] = useState(false)
  const host = hostOf(c.url)
  if (c.favicon && !bad) return <img className="lz-favicon" src={c.favicon} width={size} height={size} alt="" onError={() => setBad(true)} />
  let h = 0
  for (const ch of host) h = (h * 31 + ch.charCodeAt(0)) % 360
  return (
    <span className="lz-favicon is-letter" style={{ width: size, height: size, background: `hsl(${h} 55% 52%)`, fontSize: size * 0.62 }}>
      {(c.source || host).slice(0, 1).toUpperCase()}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* 表格                                                                 */
/* ------------------------------------------------------------------ */

function TableWrap({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null)
  const [copied, setCopied] = useState<'md' | 'csv' | null>(null)
  const copy = async (fmt: 'md' | 'csv') => {
    if (!ref.current) return
    const { rows, align } = readTable(ref.current)
    const ok = await copyText(fmt === 'csv' ? tableToCsv(rows) : tableToMarkdown(rows, align))
    if (ok) {
      setCopied(fmt)
      window.setTimeout(() => setCopied(null), 1500)
    }
  }
  return (
    <div className="lz-table">
      <div className="lz-table-tools">
        <IconButton title="复制为 Markdown" label={copied === 'md' ? '已复制' : 'Markdown'} onClick={() => void copy('md')}>
          {copied === 'md' ? <Check size={13} /> : <TableIcon size={13} />}
        </IconButton>
        <IconButton title="复制为 CSV（可直接粘贴到表格软件）" label={copied === 'csv' ? '已复制' : 'CSV'} onClick={() => void copy('csv')}>
          {copied === 'csv' ? <Check size={13} /> : <TableIcon size={13} />}
        </IconButton>
        <IconButton
          title="下载 CSV"
          onClick={() => {
            if (!ref.current) return
            // 加 BOM，Excel 打开中文不乱码
            downloadText('\ufeff' + tableToCsv(readTable(ref.current).rows), 'table.csv', 'text/csv;charset=utf-8')
          }}
        >
          <Download size={13} />
        </IconButton>
      </div>
      <div className="lz-table-scroll">
        <table ref={ref}>{children}</table>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 组件映射                                                             */
/* ------------------------------------------------------------------ */

type PreProps = React.JSX.IntrinsicElements['pre'] & ExtraProps

function MdPre({ node, children }: PreProps) {
  const env = useStreamingFlag()
  const code = node?.children.find((c): c is HastElement => c.type === 'element' && c.tagName === 'code')
  if (!code) return <pre>{children}</pre>
  const cls = ((code.properties?.className as string[] | undefined) ?? []).find((c) => c.startsWith('language-'))
  const lang = cls ? cls.slice('language-'.length) : ''
  const text = hastText(code).replace(/\n$/, '')
  const l = lang.toLowerCase()
  if (l === 'mermaid') return <MermaidView source={text} streaming={env} />
  const runnable = l === 'html' || l === 'htm' ? 'html' : l === 'svg' || (l === 'xml' && /^\s*<svg[\s>]/.test(text)) ? 'svg' : undefined
  return <CodeView code={text} lang={lang} streaming={env} runnable={runnable} />
}

function MdLink({ href, children, node: _node, ...rest }: React.JSX.IntrinsicElements['a'] & ExtraProps) {
  if (href?.startsWith(CITE_SCHEME)) {
    const n = Number(href.slice(CITE_SCHEME.length))
    return <CiteChip n={n} />
  }
  const internal = href?.startsWith('#')
  return (
    <a
      {...rest}
      href={href}
      onClick={(e) => {
        if (!href) return
        e.preventDefault()
        if (internal) {
          const id = decodeURIComponent(href.slice(1))
          const root = (e.currentTarget.closest('.lz-md') as HTMLElement | null) ?? document
          const el = root.querySelector(`[id="${CSS.escape(id)}"]`) ?? document.getElementById(id)
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        } else openExternal(href)
      }}
      title={internal ? undefined : href}
    >
      {children}
    </a>
  )
}

function MdImg({ src, alt, node: _node, title }: React.JSX.IntrinsicElements['img'] & ExtraProps) {
  const [failed, setFailed] = useState(false)
  if (!src || typeof src !== 'string') return null
  if (failed) return <span className="lz-md-img-failed">[图片加载失败{alt ? `：${alt}` : ''}]</span>
  return (
    <img
      className="lz-md-img"
      src={src}
      alt={alt ?? ''}
      title={title}
      loading="lazy"
      onError={() => setFailed(true)}
      onClick={(e) => {
        // 同一段落里的图片一起浏览
        const md = e.currentTarget.closest('.lz-md')
        const imgs = md ? Array.from(md.querySelectorAll<HTMLImageElement>('img.lz-md-img')) : [e.currentTarget]
        const idx = Math.max(0, imgs.indexOf(e.currentTarget))
        openImageViewer(
          imgs.map((im) => ({ url: im.src, alt: im.alt })),
          idx
        )
      }}
    />
  )
}

function MdTable({ children }: React.JSX.IntrinsicElements['table'] & ExtraProps) {
  return <TableWrap>{children}</TableWrap>
}

function MdInlineCode({ children, className }: React.JSX.IntrinsicElements['code'] & ExtraProps) {
  // ChatGPT GenUI 行内徽章（解析器把 <badge> 转成了带标记的行内代码）
  if (typeof children === 'string' && children.startsWith(INLINE_BADGE_MARK)) {
    const rest = children.slice(INLINE_BADGE_MARK.length)
    const i = rest.indexOf(':')
    return <InlineBadge color={rest.slice(0, i)} label={rest.slice(i + 1)} />
  }
  return <code className={className}>{children}</code>
}

const BADGE_COLOR: Record<string, string> = {
  success: 'var(--lz-wg-success)',
  danger: 'var(--lz-wg-danger)',
  error: 'var(--lz-wg-danger)',
  warning: 'var(--lz-wg-warning)',
  info: 'var(--lz-wg-info)',
  discovery: 'var(--lz-wg-discovery)',
  secondary: 'var(--lz-muted)'
}

export function InlineBadge({ color, label }: { color: string; label: string }) {
  const c = BADGE_COLOR[color] ?? (/^#/.test(color) ? color : 'var(--lz-muted)')
  return (
    <span className="lz-genui-badge is-inline" style={{ color: c, background: `color-mix(in srgb, ${c} 12%, transparent)` }}>
      {label}
    </span>
  )
}

const COMPONENTS: Components = {
  pre: MdPre,
  a: MdLink,
  img: MdImg,
  table: MdTable,
  code: MdInlineCode
}

/* ------------------------------------------------------------------ */
/* 流式标记（只有最后一段需要）                                          */
/* ------------------------------------------------------------------ */

const StreamingCtx = createContext(false)
const useStreamingFlag = () => useContext(StreamingCtx)

/* ------------------------------------------------------------------ */
/* 渲染                                                                 */
/* ------------------------------------------------------------------ */

const MarkdownChunk = memo(function MarkdownChunk(props: { text: string; citations: boolean; cursor: boolean }) {
  const prepared = useMemo(() => transformCitations(preprocessMath(props.text), props.citations), [props.text, props.citations])
  return (
    <StreamingCtx.Provider value={props.cursor}>
      <Markdown remarkPlugins={REMARK} rehypePlugins={props.cursor ? REHYPE_CURSOR : REHYPE} components={COMPONENTS} urlTransform={urlTransform}>
        {prepared}
      </Markdown>
    </StreamingCtx.Provider>
  )
})

/** Markdown 视图（可复用：思考内容、artifact 文档等） */
export const MarkdownView = memo(function MarkdownView(props: { text: string; streaming?: boolean; className?: string }) {
  const env = useBlocksEnv()
  const hasCitations = env.citations.length > 0
  const streaming = !!props.streaming
  const chunks = useMemo(() => {
    const t = streaming ? stabilizeStreaming(props.text) : props.text
    return splitChunks(t)
  }, [props.text, streaming])
  return (
    <div className={cx('lz-md', streaming && 'is-streaming', props.className)}>
      {chunks.map((c, i) => (
        <MarkdownChunk key={i} text={c} citations={hasCitations} cursor={streaming && i === chunks.length - 1} />
      ))}
      {streaming && !props.text.trim() && <span className="lz-cursor" />}
    </div>
  )
})

export const MarkdownBlock = memo(function MarkdownBlock({ block, streaming }: { block: Extract<LzBlock, { kind: 'markdown' }>; streaming?: boolean }) {
  return <MarkdownView text={block.text} streaming={streaming} className={block.fidelity === 'snapshot' ? 'is-from-snapshot' : undefined} />
})
