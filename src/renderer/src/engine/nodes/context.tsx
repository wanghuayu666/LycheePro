/**
 * 块渲染环境：平台、深浅色、引用来源、宿主回调（任务卡 / 资源重试）。
 * MessageBlocks 会自动提供；单独复用某个块组件时可用 <BlocksProvider> 包一层，缺省也能工作。
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { LzAsset, LzBlock, LzCitation, Platform } from '@shared/types'
import { useIsDark } from './lib/hooks'

export interface BlocksHostCallbacks {
  /** 任务卡渲染（UI 模块注入） */
  renderTask?: (taskId: string) => ReactNode
  /** 资源下载失败时重试（capture 模块可注入；缺省时仅重新加载） */
  onRetryAsset?: (asset: LzAsset, blockId: string) => void
}

export interface BlocksEnv extends BlocksHostCallbacks {
  platform?: Platform
  dark: boolean
  citations: LzCitation[]
}

const Ctx = createContext<BlocksEnv>({ dark: false, citations: [] })

export function useBlocksEnv(): BlocksEnv {
  return useContext(Ctx)
}

export function BlocksProvider(
  props: BlocksHostCallbacks & { platform?: Platform; citations?: LzCitation[]; children?: ReactNode }
) {
  const dark = useIsDark()
  const { platform, citations, renderTask, onRetryAsset } = props
  const value = useMemo<BlocksEnv>(
    () => ({ platform, dark, citations: citations ?? EMPTY, renderTask, onRetryAsset }),
    [platform, dark, citations, renderTask, onRetryAsset]
  )
  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>
}

const EMPTY: LzCitation[] = []

/** 从块列表收集引用来源（search / citations），按 index 或出现顺序编号 */
export function collectCitations(blocks: LzBlock[]): LzCitation[] {
  const out: LzCitation[] = []
  const seen = new Set<string>()
  for (const b of blocks) {
    const items = b.kind === 'search' ? b.results : b.kind === 'citations' ? b.items : null
    if (!items) continue
    for (const c of items) {
      const key = `${c.index ?? ''}|${c.url}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push(c)
    }
  }
  return out
}

/** 根据角标编号找到来源：优先匹配 index，其次按顺序 */
export function findCitation(list: LzCitation[], n: number): LzCitation | undefined {
  return list.find((c) => c.index === n) ?? (list.some((c) => c.index !== undefined) ? undefined : list[n - 1])
}
