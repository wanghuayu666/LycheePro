/**
 * 网页 AI 节点的标签名（主进程与渲染层共用，可单测）。
 *   - 宽度上限：8 个英文字符或 6 个汉字（中英混排按宽度折算：汉字 4 份、其他 3 份，合计不超过 24 份）
 *   - 用户没填标签时，用登录邮箱 @ 前面的部分截到上限；还没登录显示「未登录」
 *   - 系统以前自动起的名字（ChatGPT、ChatGPT 2…）视为没填
 *   - 同平台自动名重名时，后加的截短后加「-2」「-3」区分
 */
import { PLATFORM_LABEL, type AccountInfo, type Platform } from './types'

export const LABEL_UNITS = 24
const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|[\u{1F300}-\u{1FAFF}\u{20000}-\u{3FFFD}]/u

function units(ch: string): number {
  return WIDE.test(ch) ? 4 : 3
}

/** 标签宽度（份数） */
export function labelUnits(s: string): number {
  let n = 0
  for (const ch of Array.from(s)) n += units(ch)
  return n
}

/** 截到宽度上限（按字符，不切半个汉字 / emoji） */
export function clampLabel(s: string, max = LABEL_UNITS): string {
  let n = 0
  let out = ''
  for (const ch of Array.from(s.replace(/\s+/g, ' ').trim())) {
    const u = units(ch)
    if (n + u > max) break
    n += u
    out += ch
  }
  return out.trim()
}

/** 系统自动起的名字（或空）视为没有自定义标签 */
export function isAutoLabel(label: string | undefined, platform: Platform): boolean {
  const l = (label ?? '').trim()
  if (!l) return true
  const p = PLATFORM_LABEL[platform].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${p}( \\d+)?$`, 'i').test(l)
}

/** 用户自定义的标签（没有返回空串） */
export function customLabel(a: Pick<AccountInfo, 'label' | 'platform'>): string {
  return isAutoLabel(a.label, a.platform) ? '' : clampLabel(a.label)
}

function autoBase(identity: string | undefined): string {
  const id = (identity ?? '').trim()
  if (!id) return ''
  const local = id.includes('@') ? id.slice(0, id.indexOf('@')) : id
  return local || id
}

/**
 * 每个账号的显示名（id → 标签名）。all = 全部账号（用来做同平台重名区分）。
 * 自定义标签原样（截到上限）；自动名按创建顺序，先到的保留，后到的「截短-序号」。
 */
export function displayLabels(all: Pick<AccountInfo, 'id' | 'label' | 'platform' | 'identity' | 'createdAt'>[]): Record<string, string> {
  const out: Record<string, string> = {}
  const used = new Map<Platform, Set<string>>()
  const sorted = [...all].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
  // 先放自定义标签，占住名字
  for (const a of sorted) {
    const c = customLabel(a)
    if (!c) continue
    out[a.id] = c
    if (!used.has(a.platform)) used.set(a.platform, new Set())
    used.get(a.platform)!.add(c.toLowerCase())
  }
  for (const a of sorted) {
    if (out[a.id]) continue
    const base = autoBase(a.identity)
    if (!base) {
      out[a.id] = '未登录'
      continue
    }
    const set = used.get(a.platform) ?? new Set<string>()
    used.set(a.platform, set)
    let name = clampLabel(base)
    for (let n = 2; set.has(name.toLowerCase()) && n < 100; n++) {
      const suf = `-${n}`
      name = clampLabel(base, LABEL_UNITS - labelUnits(suf)) + suf
    }
    set.add(name.toLowerCase())
    out[a.id] = name
  }
  return out
}

/** 单个账号的显示名（需要重名区分时请用 displayLabels） */
export function displayLabel(a: Pick<AccountInfo, 'id' | 'label' | 'platform' | 'identity' | 'createdAt'>, all?: Pick<AccountInfo, 'id' | 'label' | 'platform' | 'identity' | 'createdAt'>[]): string {
  return displayLabels(all && all.some((x) => x.id === a.id) ? all : [a])[a.id] ?? '未登录'
}

/** 「平台 · 标签」：回复卡头部、调度说明用 */
export function fullLabel(a: Pick<AccountInfo, 'id' | 'label' | 'platform' | 'identity' | 'createdAt'>, all?: Pick<AccountInfo, 'id' | 'label' | 'platform' | 'identity' | 'createdAt'>[]): string {
  return `${PLATFORM_LABEL[a.platform]} · ${displayLabel(a, all)}`
}
