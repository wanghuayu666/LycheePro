/**
 * Gemini 天气卡的「显示数据」解码（protobuf → GeminiWeatherView）。
 *
 * 2026-11-30 实测：processSession 回传帧里，卡片消息 M 的结构是
 *   M.1  = { 1: 'http://googleusercontent.com/card_content/<n>', 4: '<天气 JSON（模型看的文字版）>' }
 *   M.10 = { 1: 数值摘要, 2: 数值摘要, 4: 显示数据 V }
 * V 是网页天气卡直接拿来显示的数据（已按界面语言本地化，摄氏 / 华氏、毫米 / 英寸、公里 / 英里都给好了，
 * 小时预报的降水概率、降水量、风向角度也在里面），字段：
 *   1 地点  2 星期
 *   3（×3，每个标签一条）当前值：1 {1 公制, 2 英制}  2 状况文字 / 风向  3 图标 {1 {1 浅色, 2 深色}}  4 标签号  5 '高点'  6 '低点'  7 附注
 *   4 摘要：1 高 {c,f}  2 低 {c,f}  3 体感 {c,f}  4 降水概率
 *   5（×3）标签：1 标签号  2（重复）小时项  3 标签名  4 {1,2,3} 无障碍说明
 *      小时项：1 时间（如「9 下午」）  2 图标 {1 {1 浅色, 2 深色}}  3 {1 {1 公制, 2 英制}  2 降水概率  3 风向  4 风向角度}
 *   6 来源名  7 来源地址
 *   10 单位：1 温度 / 2 降水 / 3 风速，各自重复 1 {1 编号, 2 名称, 3 无障碍名}
 *   11 文案：1 当日总降雨量  2 风向  3 高点  4 低点  5 降水  6 °
 *   12 无障碍：1 天气详情  2 温度单位  3 降水量单位  4 风速单位
 * 字段号来自实测，不认识的结构返回 null（卡片照常用 JSON 载荷显示）。
 */
import type { GeminiWeatherView, GeminiWeatherViewItem } from '@shared/types'
import { pbParse, type PbField } from './geminiCards'

const UTF8 = new TextDecoder('utf-8')
const CARD_URL_EXACT_RE = /^\s*https?:\/\/googleusercontent\.com\/card_content\/(\d+)\s*$/

const sub = (fs: PbField[] | null, f: number): Uint8Array | undefined => {
  const hit = fs?.find((x) => x.f === f && x.v instanceof Uint8Array)
  return hit ? (hit.v as Uint8Array) : undefined
}
const subs = (fs: PbField[] | null, f: number): Uint8Array[] => (fs ?? []).filter((x) => x.f === f && x.v instanceof Uint8Array).map((x) => x.v as Uint8Array)
const int = (fs: PbField[] | null, f: number): number | undefined => {
  const hit = fs?.find((x) => x.f === f && typeof x.v === 'number')
  return hit ? (hit.v as number) : undefined
}
const str = (fs: PbField[] | null, f: number): string => {
  const b = sub(fs, f)
  return b ? UTF8.decode(b) : ''
}
const parse = (b: Uint8Array | undefined): PbField[] | null => (b ? pbParse(b) : null)

/** {1 公制, 2 英制} */
function pair(b: Uint8Array | undefined): [string, string] | undefined {
  const fs = parse(b)
  if (!fs) return undefined
  const a = str(fs, 1)
  const c = str(fs, 2)
  return a || c ? [a, c] : undefined
}

/** 图标 {1 {1 浅色, 2 深色}} */
function icon(b: Uint8Array | undefined): { light: string; dark: string } | undefined {
  const inner = parse(sub(parse(b), 1))
  if (!inner) return undefined
  const light = str(inner, 1)
  const dark = str(inner, 2)
  return /gstatic|^\/\/|^https?:/.test(light) ? { light, dark: dark || light } : undefined
}

function item(b: Uint8Array): GeminiWeatherViewItem | null {
  const fs = parse(b)
  if (!fs) return null
  const time = str(fs, 1)
  if (!time) return null
  const v = parse(sub(fs, 3))
  const it: GeminiWeatherViewItem = { time }
  const ic = icon(sub(fs, 2))
  if (ic) it.icon = ic
  const val = pair(sub(v, 1))
  if (val) it.value = val
  const pct = str(v, 2)
  if (pct) it.precip = pct
  const dir = str(v, 3)
  if (dir) it.dir = dir
  const deg = int(v, 4)
  if (deg !== undefined) it.deg = deg
  return it
}

/** 解显示数据 V；结构对不上返回 null */
export function decodeWeatherView(b: Uint8Array): GeminiWeatherView | null {
  const fs = pbParse(b)
  if (!fs) return null
  const tabsRaw = subs(fs, 5)
  const location = str(fs, 1)
  if (!location || tabsRaw.length === 0) return null
  const tabs: GeminiWeatherView['tabs'] = []
  for (const t of tabsRaw) {
    const tf = parse(t)
    const id = int(tf, 1)
    const label = str(tf, 3)
    if (id === undefined || !label) return null
    const items: GeminiWeatherViewItem[] = []
    for (const x of subs(tf, 2)) {
      const it = item(x)
      if (it) items.push(it)
    }
    tabs.push({ id, label, items })
  }
  const current: GeminiWeatherView['current'] = []
  for (const c of subs(fs, 3)) {
    const cf = parse(c)
    const tab = int(cf, 4)
    if (tab === undefined) continue
    const e: GeminiWeatherView['current'][number] = { tab, value: pair(sub(cf, 1)) ?? ['', ''], text: str(cf, 2) }
    const ic = icon(sub(cf, 3))
    if (ic) e.icon = ic
    const note = str(cf, 7)
    if (note) e.note = note
    current.push(e)
  }
  const sm = parse(sub(fs, 4))
  const summary: GeminiWeatherView['summary'] = {}
  const hi = pair(sub(sm, 1))
  const lo = pair(sub(sm, 2))
  const fl = pair(sub(sm, 3))
  if (hi) summary.high = hi
  if (lo) summary.low = lo
  if (fl) summary.feels = fl
  const pp = str(sm, 4)
  if (pp) summary.precip = pp
  const units: GeminiWeatherView['units'] = {}
  const uf = parse(sub(fs, 10))
  for (const [k, name] of [[1, 'temp'], [2, 'precip'], [3, 'wind']] as const) {
    const opts = subs(parse(sub(uf, k)), 1).map((o) => {
      const of = parse(o)
      return { id: int(of, 1) ?? 0, label: str(of, 2), aria: str(of, 3) }
    })
    if (opts.length) units[name] = opts
  }
  const lf = parse(sub(fs, 11))
  const af = parse(sub(fs, 12))
  const view: GeminiWeatherView = {
    location,
    day: str(fs, 2),
    current,
    summary,
    tabs,
    units,
    labels: [1, 2, 3, 4, 5, 6].map((k) => str(lf, k)),
    aria: [1, 2, 3, 4].map((k) => str(af, k))
  }
  const st = str(fs, 6)
  const su = str(fs, 7)
  if (st) view.sourceTitle = st
  if (/^https?:\/\//.test(su)) view.sourceUrl = su
  return view
}

/** 消息里直接子消息的 1 号字段是卡片地址 → 卡片序号 */
function cardIndexOf(fs: PbField[]): number | undefined {
  for (const fd of fs) {
    if (!(fd.v instanceof Uint8Array) || fd.f === 10) continue
    const inner = pbParse(fd.v)
    const u = inner?.find((x) => x.f === 1 && x.v instanceof Uint8Array && x.v.length < 80)
    if (!u) continue
    const m = CARD_URL_EXACT_RE.exec(UTF8.decode(u.v as Uint8Array))
    if (m) return Number(m[1])
  }
  return undefined
}

const MAX_DEPTH = 24

/**
 * 在回复的 protobuf 树里找天气显示数据：某个消息同时有「子消息.1 = 卡片地址」和「子消息.10.4 = 显示数据」时配成一对。
 * 返回 序号 → 显示数据。
 */
export function findPbWeatherViews(resp: Uint8Array): Map<number, GeminiWeatherView> {
  const out = new Map<number, GeminiWeatherView>()
  const walk = (b: Uint8Array, depth: number): void => {
    const fs = pbParse(b)
    if (!fs) return
    const ten = sub(fs, 10)
    if (ten) {
      const v4 = sub(parse(ten), 4)
      const idx = v4 ? cardIndexOf(fs) : undefined
      if (v4 && idx !== undefined && !out.has(idx)) {
        const view = decodeWeatherView(v4)
        if (view) {
          out.set(idx, view)
          return
        }
      }
    }
    if (depth >= MAX_DEPTH) return
    for (const fd of fs) if (fd.v instanceof Uint8Array && fd.v.length > 64) walk(fd.v, depth + 1)
  }
  walk(resp, 0)
  return out
}
