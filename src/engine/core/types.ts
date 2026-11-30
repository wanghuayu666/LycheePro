/**
 * 消息显示引擎 · 统一消息结构（引擎对外的类型面）。
 *
 * 只有一套：引擎节点 EngineNode 就是荔枝全应用使用的消息块（存盘、IPC、渲染都是它），
 * 定义目前放在 src/shared/types.ts（LzBlock 等是同一类型的旧名字，不是第二套结构）。
 * 公式、表格保留在 markdown 节点的平台原文里（各平台 Markdown 方言原样），不拆成独立节点。
 */
import type { AppWidgetData, Fidelity, LzAsset, LzBlock, LzCitation, LzDelta, LzMessage, Platform, RawRef } from '../../shared/types'

/** 引擎节点：markdown（段落 / 公式 / 表格）、thinking、code、image、gallery、file、video、audio、chart、diagram、artifact、search、citations、tool、widget、error、task；snapshot / screenshot 仅旧数据 */
export type EngineNode = LzBlock
export type EngineNodeKind = EngineNode['kind']
export type EngineAsset = LzAsset
export type EngineCitation = LzCitation
export type EngineDelta = LzDelta
export type EngineFidelity = Fidelity
/** 组件节点 */
export type WidgetNode = Extract<EngineNode, { kind: 'widget' }>
/** 沙盒组件（widget = 'app'）的数据 */
export type AppWidget = AppWidgetData
/** 平台原始结构的可选引用（平台 + 原始字段路径 / 类型），只作追溯，不存原始数据 */
export type EngineRawRef = RawRef

/** 引擎消息：渲染一条回复所需的最小字段（LzMessage 满足它） */
export type EngineMessage = Pick<LzMessage, 'id' | 'status' | 'blocks'> & Partial<Pick<LzMessage, 'platform' | 'model' | 'nativeUrl' | 'error'>>

export type { Platform }
