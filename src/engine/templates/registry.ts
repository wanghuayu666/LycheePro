/**
 * 模板注册表：按「平台/组件类型」找模板。组件类型以模板自己的 match 为准
 * （如 Gemini 的卡片节点 widget 都叫 card，天气卡靠 data.cardType === 'weather' 认出来，对应 gemini/weather）。
 */
import type { TemplateBlock, WidgetTemplate } from './types'

const templates: WidgetTemplate<object>[] = []

/** 注册模板；同 id 再注册会替换（开发期热替换用） */
export function registerTemplate<VM extends object>(tpl: WidgetTemplate<VM>): void {
  const i = templates.findIndex((t) => t.id === tpl.id)
  if (i >= 0) templates[i] = tpl as unknown as WidgetTemplate<object>
  else templates.push(tpl as unknown as WidgetTemplate<object>)
}

/** 组件节点命中的模板（没有返回 undefined） */
export function findTemplate(block: TemplateBlock): WidgetTemplate<object> | undefined {
  if (block.widget === 'app') return undefined
  return templates.find((t) => t.id.startsWith(`${block.platform}/`) && t.match(block))
}

export function listTemplates(): string[] {
  return templates.map((t) => t.id)
}
