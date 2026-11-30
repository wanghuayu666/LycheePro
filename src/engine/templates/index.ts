/**
 * 平台组件模板（渲染进程用）：注册表 + 绑定器 + 内置模板。
 *   gemini/weather  Gemini 天气卡（标签 / 单位切换）
 *   claude/weather  Claude 天气卡
 *   claude/chart    Claude 图表（悬停数值、图表 / 表格切换）
 * 新增模板：tests/templates/harvest.mjs 采集样式与骨架快照 → 照快照写 <组件>.html 占位 → 写 view() → 在这里注册。
 */
import { claudeChart } from './claude/chart'
import { claudeWeather } from './claude/weather'
import { geminiWeather } from './gemini/weather'
import { registerTemplate } from './registry'

registerTemplate(geminiWeather)
registerTemplate(claudeWeather)
registerTemplate(claudeChart)

export { findTemplate, listTemplates, registerTemplate } from './registry'
export { compileTemplate, escapeHtml, renderTemplate } from './render'
export { applyInteraction, eventsOf, NON_BUBBLING, parseOn } from './interactions'
export { splitCss } from './css'
export type { InteractionDecl, TemplateBlock, TemplateEnv, TemplateState, WidgetTemplate } from './types'
