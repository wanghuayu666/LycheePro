/**
 * 模板交互（纯函数部分）：骨架里 data-lz-on="事件:动作;事件:动作" data-lz-arg="参数"，
 * 渲染侧把事件交给 parseOn 找动作，再用 applyInteraction 按模板的声明改状态。平台脚本一行都不跑。
 */
import type { InteractionDecl, TemplateState } from './types'

/** 解析 data-lz-on：'click:tab;pointerover:hover' → { click: 'tab', pointerover: 'hover' } */
export function parseOn(attr: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (attr ?? '').split(';')) {
    const [ev, act] = part.split(':').map((s) => s.trim())
    if (ev && act) out[ev] = act
  }
  return out
}

/** 骨架里用到的全部事件类型（渲染侧据此挂委托监听） */
export function eventsOf(html: string): string[] {
  const set = new Set<string>()
  for (const m of html.matchAll(/data-lz-on="([^"]*)"/g)) for (const ev of Object.keys(parseOn(m[1]))) set.add(ev)
  return [...set]
}

/** 按声明改状态；状态没变时返回原对象（渲染侧据此跳过重绘） */
export function applyInteraction(state: TemplateState, decl: InteractionDecl | undefined, arg: string | null | undefined): TemplateState {
  if (!decl) return state
  if ('set' in decl) {
    const v = decl.as === 'number' ? Number(arg) : (arg ?? '')
    if (decl.as === 'number' && !Number.isFinite(v as number)) return state
    return state[decl.set] === v ? state : { ...state, [decl.set]: v }
  }
  if ('clear' in decl) {
    if (state[decl.clear] === undefined) return state
    const next = { ...state }
    delete next[decl.clear]
    return next
  }
  const [a, b] = decl.values
  return { ...state, [decl.toggle]: state[decl.toggle] === a ? b : a }
}

/** 非冒泡事件（进入 / 离开）只认事件目标自己身上的声明，冒泡事件按祖先链找最近的声明 */
export const NON_BUBBLING = new Set(['pointerenter', 'pointerleave', 'mouseenter', 'mouseleave', 'focus', 'blur'])
