/** 组件节点走哪一路显示（纯函数，WidgetHost 与单测共用） */
import type { WidgetNode } from '../../../engine/core/types'

export type WidgetRoute = 'sandbox' | 'template' | 'rebuilt' | 'raw'

/** 过渡期有荔枝Pro重画版的平台组件（模板没命中或模板数据不够时用） */
export function hasRebuilt(platform: string, widget: string): boolean {
  return (platform === 'chatgpt' && widget === 'genui') || (platform === 'claude' && (widget === 'weather' || widget === 'chart'))
}

/**
 * sandbox：网页给了组件代码（widget 'app'）→ 沙盒原样运行；
 * template：有「平台/组件」模板（hasTemplate 按键或按节点判断，如 Gemini 卡片按 cardType 认出 gemini/weather）→ 平台模板 + 流里的数据；
 * rebuilt：过渡期重画组件；raw：未知组件 → 折叠的原始数据卡。
 */
export function widgetRoute(
  block: Pick<WidgetNode, 'platform' | 'widget'> & { data?: unknown },
  hasTemplate: (key: string, block: Pick<WidgetNode, 'platform' | 'widget'> & { data?: unknown }) => boolean
): WidgetRoute {
  if (block.widget === 'app') return 'sandbox'
  if (hasTemplate(`${block.platform}/${block.widget}`, block)) return 'template'
  if (hasRebuilt(block.platform, block.widget)) return 'rebuilt'
  return 'raw'
}
