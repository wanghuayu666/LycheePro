/** 代码块：shiki 高亮（懒加载语言、主题随皮肤）、语言标签、文件名、复制、下载、折叠、HTML/SVG 运行预览 */
import { memo, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Code, Download, Play } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { codeTheme } from './lib/theme'
import { useBlocksEnv } from './context'
import { highlight } from './lib/engines'
import { useThrottled } from './lib/hooks'
import { downloadText } from './lib/platformApi'
import { CopyButton, IconButton, cx } from './ui'
import { ArtifactFrame } from './ArtifactBlock'

const COLLAPSE_LINES = 28

const LANG_LABEL: Record<string, string> = {
  js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript', tsx: 'TSX', jsx: 'JSX', py: 'Python', python: 'Python',
  sh: 'Shell', bash: 'Bash', zsh: 'Zsh', shell: 'Shell', html: 'HTML', css: 'CSS', json: 'JSON', yaml: 'YAML', yml: 'YAML', sql: 'SQL', go: 'Go',
  rust: 'Rust', rs: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', c: 'C', cpp: 'C++', 'c++': 'C++', csharp: 'C#', cs: 'C#', php: 'PHP',
  ruby: 'Ruby', rb: 'Ruby', markdown: 'Markdown', md: 'Markdown', xml: 'XML', svg: 'SVG', vue: 'Vue', mermaid: 'Mermaid', latex: 'LaTeX', tex: 'LaTeX',
  diff: 'Diff', dockerfile: 'Dockerfile', toml: 'TOML', ini: 'INI', r: 'R', lua: 'Lua', dart: 'Dart', scala: 'Scala', powershell: 'PowerShell'
}

const LANG_EXT: Record<string, string> = {
  javascript: 'js', typescript: 'ts', python: 'py', bash: 'sh', shell: 'sh', zsh: 'sh', markdown: 'md', yaml: 'yml', rust: 'rs', ruby: 'rb',
  csharp: 'cs', 'c++': 'cpp', kotlin: 'kt', text: 'txt', plaintext: 'txt', powershell: 'ps1', latex: 'tex', mermaid: 'mmd', golang: 'go'
}

export function langLabel(lang: string): string {
  const l = (lang || '').toLowerCase()
  return LANG_LABEL[l] ?? (lang || '纯文本')
}

export function langExt(lang: string): string {
  const l = (lang || 'txt').toLowerCase()
  return LANG_EXT[l] ?? (/^[a-z0-9]{1,6}$/.test(l) ? l : 'txt')
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export interface CodeViewProps {
  code: string
  lang: string
  filename?: string
  streaming?: boolean
  /** 显示「运行预览」：html / svg */
  runnable?: 'html' | 'svg'
  /** 不显示头部（artifact 源码视图里用） */
  bare?: boolean
  /** 默认折叠长代码 */
  collapsible?: boolean
  className?: string
}

/** 代码视图（markdown 中的代码块、code 块、artifact 源码共用） */
export const CodeView = memo(function CodeView(props: CodeViewProps) {
  const { code, lang, streaming = false } = props
  const env = useBlocksEnv()
  const theme = codeTheme(env.dark)
  const throttled = useThrottled(code, 120, streaming)
  const [hl, setHl] = useState<{ code: string; html: string; theme: string; lang: string } | null>(null)
  const [preview, setPreview] = useState(false)
  const lineCount = useMemo(() => code.split('\n').length, [code])
  const longCode = (props.collapsible ?? true) && lineCount > COLLAPSE_LINES
  const [expanded, setExpanded] = useState(false)
  const [folded, setFolded] = useState(false)

  useEffect(() => {
    let alive = true
    const src = throttled.replace(/\n$/, '')
    highlight(src, lang, theme)
      .then((html) => {
        if (alive) setHl({ code: src, html, theme, lang })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [throttled, lang, theme])

  // 已高亮部分 + 尚未高亮的尾巴（纯文本）拼接，流式时零延迟
  const body = useMemo(() => {
    const src = code.replace(/\n$/, '')
    if (!hl || hl.lang !== lang) return null
    if (hl.code === src) return hl.html
    if (src.startsWith(hl.code)) {
      const rest = escapeHtml(src.slice(hl.code.length))
      const idx = hl.html.lastIndexOf('</code></pre>')
      if (idx > 0) return hl.html.slice(0, idx) + `<span class="lz-code-tail">${rest}</span>` + hl.html.slice(idx)
    }
    return hl.html
  }, [hl, code, lang])

  const label = props.filename || langLabel(lang)
  const collapsed = longCode && !expanded && !streaming

  return (
    <div className={cx('lz-code', props.bare && 'is-bare', props.className)} data-lang={lang}>
      {!props.bare && (
        <div className="lz-code-head">
          <span className="lz-code-lang" title={props.filename ? langLabel(lang) : undefined}>
            {props.filename ? <Code size={13} /> : null}
            {label}
          </span>
          <span className="lz-code-actions">
            {props.runnable && !streaming && (
              <IconButton title={preview ? '查看源码' : '运行预览'} label={preview ? '源码' : '运行预览'} active={preview} onClick={() => setPreview((v) => !v)}>
                {preview ? <Code size={14} /> : <Play size={14} />}
              </IconButton>
            )}
            {lineCount > 6 && (
              <IconButton title={folded ? '展开代码' : '收起代码'} onClick={() => setFolded((v) => !v)}>
                {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </IconButton>
            )}
            <IconButton title="下载" onClick={() => downloadText(code, props.filename || `code.${langExt(lang)}`)}>
              <Download size={14} />
            </IconButton>
            <CopyButton getText={() => code} label="复制" />
          </span>
        </div>
      )}
      {folded ? (
        <div className="lz-code-folded" onClick={() => setFolded(false)}>
          已收起 {lineCount} 行
        </div>
      ) : preview && props.runnable ? (
        <ArtifactFrame type={props.runnable} source={code} title={label} />
      ) : (
        <div className={cx('lz-code-body', collapsed && 'is-collapsed')}>
          {body ? (
            <div className="lz-code-hl" dangerouslySetInnerHTML={{ __html: body }} />
          ) : (
            <pre className="lz-code-plain">
              <code>{code.replace(/\n$/, '')}</code>
            </pre>
          )}
          {collapsed && (
            <button type="button" className="lz-code-expand" onClick={() => setExpanded(true)}>
              展开全部 {lineCount} 行
            </button>
          )}
          {longCode && expanded && !streaming && (
            <button type="button" className="lz-code-expand is-less" onClick={() => setExpanded(false)}>
              收起
            </button>
          )}
        </div>
      )}
    </div>
  )
})

/** code 块 */
export const CodeBlock = memo(function CodeBlock({ block, streaming }: { block: Extract<LzBlock, { kind: 'code' }>; streaming?: boolean }) {
  const l = block.lang.toLowerCase()
  const runnable = l === 'html' || l === 'htm' ? 'html' : l === 'svg' ? 'svg' : undefined
  return <CodeView code={block.code} lang={block.lang} filename={block.filename} streaming={streaming} runnable={runnable} />
})
