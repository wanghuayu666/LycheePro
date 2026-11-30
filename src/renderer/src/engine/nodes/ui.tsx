/** 块组件共用的小部件 */
import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { Check, Copy, LoaderCircle } from 'lucide-react'
import { copyText, openExternal } from './lib/platformApi'
import { useFlash } from './lib/hooks'

export function cx(...xs: (string | false | null | undefined)[]): string {
  return xs.filter(Boolean).join(' ')
}

export function IconButton(props: {
  title: string
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void
  children: ReactNode
  active?: boolean
  disabled?: boolean
  label?: string
  className?: string
}) {
  return (
    <button
      type="button"
      className={cx('lz-ibtn', props.active && 'is-active', props.label && 'has-label', props.className)}
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onClick={(e) => {
        e.stopPropagation()
        props.onClick?.(e)
      }}
    >
      {props.children}
      {props.label ? <span>{props.label}</span> : null}
    </button>
  )
}

/** 复制按钮：成功后短暂显示对勾 */
export function CopyButton(props: { getText: () => string | Promise<string>; title?: string; label?: string; doneLabel?: string; className?: string }) {
  const [done, flash] = useFlash()
  return (
    <IconButton
      title={props.title ?? '复制'}
      label={props.label ? (done ? props.doneLabel ?? '已复制' : props.label) : undefined}
      className={props.className}
      onClick={async () => {
        const t = await props.getText()
        if (await copyText(t)) flash()
      }}
    >
      {done ? <Check size={14} /> : <Copy size={14} />}
    </IconButton>
  )
}

/** 带反馈的异步动作按钮 */
export function ActionButton(props: { title: string; label?: string; icon: ReactNode; run: () => Promise<boolean | void> | boolean | void }) {
  const [done, flash] = useFlash()
  return (
    <IconButton
      title={props.title}
      label={props.label}
      onClick={async () => {
        const r = await props.run()
        if (r !== false) flash()
      }}
    >
      {done ? <Check size={14} /> : props.icon}
    </IconButton>
  )
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <LoaderCircle size={size} className="lz-spin" />
}

export function Badge({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cx('lz-badge', className)}>{children}</span>
}

/* ------------------------------------------------------------------ */
/* Shadow DOM 容器：SVG / mermaid                                       */
/* ------------------------------------------------------------------ */

const SHADOW_BASE_CSS = `
:host{display:block;contain:content}
.lz-snap-root{max-width:100%;overflow-x:auto}
img,video{max-width:100%;height:auto}
svg{max-width:100%}
`

/**
 * 在 Shadow DOM 中渲染已净化的 HTML。
 * @param html 必须已经过 sanitizeHtml / sanitizeSvg
 */
export const ShadowHtml = memo(function ShadowHtml(props: { html: string; className?: string; extraCss?: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<ShadowRoot | null>(null)

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return
    if (!rootRef.current) rootRef.current = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    rootRef.current.innerHTML = `<style>${SHADOW_BASE_CSS}${props.extraCss ?? ''}</style><div class="lz-snap-root">${props.html}</div>`
  }, [props.html, props.extraCss])

  // 拦截链接：外部打开，避免在应用窗口内跳转
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onClick = (e: Event) => {
      const target = e.target as Element | null
      const a = target?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a) return
      const href = a.getAttribute('href') || ''
      if (href.startsWith('#')) return
      e.preventDefault()
      if (/^(https?:|mailto:)/i.test(a.href)) openExternal(a.href)
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [])

  return <div ref={hostRef} className={props.className} />
})
