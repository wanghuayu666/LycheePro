/**
 * 消息显示引擎 · 核心（主进程 / 渲染进程 / 页面注入脚本共用，无 DOM、无 Node 依赖）。
 * 对外 API：统一消息结构类型 + 增量应用。解码侧（平台适配器注册表）在 ./decode（只有页面注入脚本需要，渲染进程不打包它）。
 */
export type { AppWidget, EngineAsset, EngineCitation, EngineDelta, EngineFidelity, EngineMessage, EngineNode, EngineNodeKind, EngineRawRef, Platform, WidgetNode } from './types'
export { appendText, applyDeltas, applyFinal, assetOf, mergeNode, textKeyOf, type ApplyResult } from './apply'
