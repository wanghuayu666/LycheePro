/**
 * 品牌 logo（网页 AI 平台 / 执行 Agent / 荔枝Pro自身）。
 * 平台 SVG 来自 LobeHub Icons（@lobehub/icons-static-svg，MIT），见 assets/brand/README.md。
 */
import { SquareTerminal } from 'lucide-react'
import type { AgentConfig } from '@shared/types'
// 荔枝Pro Logo：白里带粉的渐变圆角底 + 荔枝Pro（48px 及以上带 LYCHEE 字样（欢迎页、关于页），更小只有荔枝Pro）
import lizhiLogo from '@/assets/brand/lizhi-logo.png'
import lizhiLogoSmall from '@/assets/brand/lizhi-logo-small.png'
import claudeLogo from '@/assets/brand/claude-color.svg'
import deepseekLogo from '@/assets/brand/deepseek-color.svg'
import geminiLogo from '@/assets/brand/gemini-color.svg'
import grokLogo from '@/assets/brand/grok.svg'
import hermesLogo from '@/assets/brand/hermesagent.svg'
import openaiLogo from '@/assets/brand/openai.svg'
import { cn } from '@/lib/cn'

export type BrandId = 'app' | 'chatgpt' | 'claude' | 'gemini' | 'grok' | 'deepseek' | 'hermes' | 'cli'

const LOGO_SRC: Partial<Record<BrandId, string>> = {
  chatgpt: openaiLogo,
  claude: claudeLogo,
  gemini: geminiLogo,
  grok: grokLogo,
  deepseek: deepseekLogo,
  hermes: hermesLogo
}

/** 执行 Agent → 品牌：Hermes API → Hermes；ACP（DeepSeek Harness）→ DeepSeek；其它 ACP → 终端 */
export function brandForAgent(a: Pick<AgentConfig, 'driver' | 'name' | 'command'> | undefined): BrandId {
  if (!a) return 'cli'
  if (a.driver === 'hermes-api') return 'hermes'
  const hint = `${a.name} ${a.command ?? ''}`.toLowerCase()
  return hint.includes('deepseek') || /(^|[\s/])dsh(\s|$)/.test(hint) ? 'deepseek' : 'cli'
}

export function BrandLogo({ brand, px = 28, className, title }: { brand: BrandId; px?: number; className?: string; title?: string }) {
  const a11y = title ? { role: 'img' as const, 'aria-label': title, title } : { 'aria-hidden': true as const }
  if (brand === 'app') {
    return (
      <span
        {...a11y}
        className={cn('inline-grid shrink-0 place-items-center overflow-hidden rounded-[22.5%]', className)}
        style={{ width: px, height: px }}
      >
        <img src={px < 48 ? lizhiLogoSmall : lizhiLogo} alt="" draggable={false} className="size-full select-none" />
      </span>
    )
  }
  const src = LOGO_SRC[brand]
  const inner = Math.round(px * (src ? 0.62 : 0.56))
  return (
    <span
      {...a11y}
      className={cn(
        'inline-grid shrink-0 place-items-center rounded-full ring-1 select-none',
        src ? 'bg-white text-[#0d0d0d] ring-black/10' : 'bg-sunken text-ink-secondary ring-line',
        className
      )}
      style={{ width: px, height: px }}
    >
      {src ? (
        <img src={src} alt="" draggable={false} style={{ width: inner, height: inner }} />
      ) : (
        <SquareTerminal style={{ width: inner, height: inner }} strokeWidth={1.9} />
      )}
    </span>
  )
}
