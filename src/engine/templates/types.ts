/**
 * 平台组件模板：平台自己的组件骨架 + 裁剪后的平台样式，每条消息只带流里的数据，由绑定器填进骨架。
 *
 *   html   骨架（采集自平台页面后手工标注占位，语法见 render.ts：{{路径}}、{{#each}}、{{#if}}）
 *   css    裁剪后的平台样式（tests/templates/harvest.mjs 采集：只含该组件子树命中的规则、用到的变量 / 关键帧 / 字体）
 *   view   数据 + 交互状态 → 骨架要的显示值（纯函数，可单测）；数据不够显示时返回 null（走原始数据卡）
 *   interactions  交互声明：骨架里 data-lz-on="click:动作" data-lz-arg="参数" 触发，按声明改状态（纯函数 applyInteraction）
 */

/** 交互声明：set 把参数写进状态键；clear 清掉；toggle 在两个值之间切 */
export type InteractionDecl =
  | { set: string; as?: 'string' | 'number' }
  | { clear: string }
  | { toggle: string; values: [string, string] }

export type TemplateState = Record<string, string | number | undefined>

/** 模板看到的组件节点（与引擎 WidgetNode 同形，只取用到的字段） */
export interface TemplateBlock {
  platform: string
  widget: string
  data: unknown
  partial?: boolean
}

export interface WidgetTemplate<VM extends object = Record<string, unknown>> {
  /** 「平台/组件」，如 gemini/weather */
  id: string
  /** 这个组件节点归不归本模板 */
  match(block: TemplateBlock): boolean
  html: string
  css: string
  /** 初始交互状态（如当前标签、单位） */
  initialState(data: unknown): TemplateState
  /** 数据 + 状态 + 环境（深色）→ 骨架的显示值；数据不够时返回 null */
  view(data: unknown, state: TemplateState, env: TemplateEnv): VM | null
  interactions: Record<string, InteractionDecl>
}

export interface TemplateEnv {
  dark: boolean
  /** 组件可用宽度（px，渲染侧量出来的；图表等按宽度排版的模板用） */
  width?: number
}
