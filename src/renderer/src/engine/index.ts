/**
 * 消息显示引擎 · 渲染侧（渲染进程）对外接口：
 *   <EngineMessage>      唯一的回复渲染入口
 *   <EngineUserContent>  用户消息
 *   WidgetHost / registerWidgetTemplate  组件统一入口与平台模板注册（采集模板在 src/engine/templates）
 *   applyDeltas / applyFinal  与主进程同一份的增量应用（engine/core）
 *   EngineGallery        开发用节点画廊
 */
export { EngineMessage, EngineUserContent, type EngineMessageProps } from './EngineMessage'
export { WidgetHost, registerWidgetTemplate, type WidgetTemplateProps } from './WidgetHost'
export { widgetRoute, type WidgetRoute } from './widgetRoute'
export { findTemplate, listTemplates, registerTemplate } from '../../../engine/templates'
export { applyDeltas, applyFinal, appendText } from '../../../engine/core/apply'
export { BlocksGallery as EngineGallery } from './nodes/BlocksGallery'
