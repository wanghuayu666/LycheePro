/**
 * WidgetHost：组件节点（kind 'widget'）的唯一显示入口。按 widgetRoute 分四路：
 *   sandbox  —— 网页给了组件代码（widget 'app'，如 Gemini mini-app）：沙盒 iframe 原样运行（AppFrameBlock）
 *   template —— 平台模板 + 流里的数据：
 *                 · 采集的平台模板（engine/templates：骨架 + 裁剪后的平台样式，Shadow DOM 显示，见 TemplateWidget），
 *                   如 gemini/weather、claude/weather、claude/chart；
 *                 · 或用 registerWidgetTemplate 注册的 React 视图（键「平台/组件」）
 *   rebuilt  —— 过渡期：荔枝Pro按流里数据重画的组件（ChatGPT GenUI；Claude 天气 / 图表在模板数据不够时）
 *   raw      —— 未知组件：折叠的原始数据卡
 */
import { memo, type ComponentType } from 'react'
import type { WidgetNode } from '../../../engine/core/types'
import { findTemplate } from '../../../engine/templates'
import { AppFrameBlock } from './nodes/AppFrameBlock'
import { RawWidget, RebuiltWidget } from './nodes/RebuiltWidgets'
import { TemplateWidget } from './TemplateWidget'
import { widgetRoute } from './widgetRoute'

export interface WidgetTemplateProps {
  block: WidgetNode
  streaming: boolean
}

/** React 视图模板注册表：键为「平台/组件」。优先于采集模板（便于个别组件用荔枝Pro代码接管） */
const views = new Map<string, ComponentType<WidgetTemplateProps>>()

export function registerWidgetTemplate(key: string, view: ComponentType<WidgetTemplateProps>): void {
  views.set(key, view)
}

export const WidgetHost = memo(function WidgetHost({ block, streaming = false }: { block: WidgetNode; streaming?: boolean }) {
  switch (widgetRoute(block, (k) => views.has(k) || !!findTemplate(block))) {
    case 'sandbox':
      return <AppFrameBlock block={block} streaming={streaming} />
    case 'template': {
      const View = views.get(`${block.platform}/${block.widget}`)
      if (View) return <View block={block} streaming={streaming} />
      return <TemplateWidget tpl={findTemplate(block)!} block={block} streaming={streaming} />
    }
    case 'rebuilt':
      return <RebuiltWidget block={block} />
    default:
      return <RawWidget block={block} />
  }
})
