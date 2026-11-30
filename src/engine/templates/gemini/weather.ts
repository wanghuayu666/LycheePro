/**
 * Gemini 天气卡模板（gemini/weather）：骨架 + 样式采集自 gemini.google.com 的 <weather-card>，
 * 数据来自卡片节点（widget 'card'，cardType 'weather'）：
 *   - 有 data.view（流里 protobuf 的显示数据，已本地化）→ 与网页逐项一致；
 *   - 只有 data.payload（JSON：current_conditions / hourly_forecasts / daily_forecasts，°F / mph 字符串）→ 自行换算成 °C、公里/小时，
 *     时间按 zh-CN 显示成「9 下午」，流里没有的值（小时降水量、当日总降雨量）显示「—」。
 * 交互与原卡一致：「温度 / 降水概率 / 风速」三个标签，各自的单位切换（°C/°F、毫米/英寸、公里/小时 / 英里/小时）。
 */
import type { GeminiWeatherView, GeminiWeatherViewItem } from '../../../shared/types'
import type { TemplateEnv, TemplateState, WidgetTemplate } from '../types'
import css from './weather.css?raw'
import html from './weather.html?raw'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/* ------------------------------------------------------------ 换算与本地化（JSON 载荷用） */

/** '43°F' / '6°C' / 43 → 摄氏度数值 */
export function toCelsius(v: unknown): number | undefined {
  const m = /(-?\d+(?:\.\d+)?)\s*°?\s*([CF])?/i.exec(s(v))
  if (!m) return undefined
  const n = Number(m[1])
  return (m[2] ?? 'F').toUpperCase() === 'C' ? n : ((n - 32) * 5) / 9
}
/** '43°F' / '6°C' → 华氏度数值 */
export function toFahrenheit(v: unknown): number | undefined {
  const m = /(-?\d+(?:\.\d+)?)\s*°?\s*([CF])?/i.exec(s(v))
  if (!m) return undefined
  const n = Number(m[1])
  return (m[2] ?? 'F').toUpperCase() === 'F' ? n : (n * 9) / 5 + 32
}
/** '7 mph' / '11 km/h' → [公里/小时, 英里/小时] */
export function windSpeeds(v: unknown): [number, number] | undefined {
  const m = /(\d+(?:\.\d+)?)\s*(mph|mi\/h|km\/h|kph|m\/s)?/i.exec(s(v))
  if (!m) return undefined
  const n = Number(m[1])
  const u = (m[2] ?? 'mph').toLowerCase()
  if (u === 'km/h' || u === 'kph') return [n, n / 1.609344]
  if (u === 'm/s') return [n * 3.6, (n * 3.6) / 1.609344]
  return [n * 1.609344, n]
}
/** 'Mon, Nov 30, 2026, 21:00 (today, in 4 hours)' → '9 下午'（与网页 zh-CN 显示一致：12 小时制数字 + 上午 / 下午） */
export function zhHour(v: unknown): string {
  const m = /(\d{1,2}):(\d{2})/.exec(s(v))
  if (!m) return s(v)
  const h = Number(m[1])
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12} ${h < 12 ? '上午' : '下午'}`
}
const WEEKDAY: Record<string, string> = { monday: '星期一', tuesday: '星期二', wednesday: '星期三', thursday: '星期四', friday: '星期五', saturday: '星期六', sunday: '星期日', mon: '星期一', tue: '星期二', wed: '星期三', thu: '星期四', fri: '星期五', sat: '星期六', sun: '星期日' }
export function zhWeekday(v: unknown): string {
  const m = /^\s*([A-Za-z]+)/.exec(s(v))
  return (m && WEEKDAY[m[1]!.toLowerCase()]) || ''
}
const DIR: Record<string, [string, number]> = {
  north: ['北', 0], northeast: ['东北', 45], east: ['东', 90], southeast: ['东南', 135], south: ['南', 180], southwest: ['西南', 225], west: ['西', 270], northwest: ['西北', 315],
  'north-northeast': ['北东北', 22.5], 'east-northeast': ['东东北', 67.5], 'east-southeast': ['东东南', 112.5], 'south-southeast': ['南东南', 157.5],
  'south-southwest': ['南西南', 202.5], 'west-southwest': ['西西南', 247.5], 'west-northwest': ['西西北', 292.5], 'north-northwest': ['北西北', 337.5]
}
export function windDir(v: unknown): [string, number] | undefined {
  return DIR[s(v).trim().toLowerCase().replace(/\s+/g, '-')]
}
const COND: [RegExp, string, string, string][] = [
  // [匹配, 中文, 白天图标, 夜间图标]（gstatic weather/conditions/v4 图标名）
  [/thunder|storm/, '雷雨', 'strong_tstorms', 'strong_tstorms'],
  [/snow.*rain|rain.*snow|sleet|mix/, '雨夹雪', 'mixed_rain_snow', 'mixed_rain_snow'],
  [/snow/, '雪', 'snow_showers', 'snow_showers'],
  [/heavy rain|downpour/, '大雨', 'heavy_rain', 'heavy_rain'],
  [/drizzle|light rain/, '小雨', 'drizzle', 'drizzle'],
  [/rain|shower/, '雨', 'rain_showers', 'rain_showers'],
  [/fog|mist|haze/, '雾', 'haze_fog_dust_smoke', 'haze_fog_dust_smoke'],
  [/partly|mostly sunny|mostly clear/, '局部多云', 'partly_cloudy', 'partly_cloudy_night'],
  [/overcast|cloud/, '多云', 'cloudy', 'cloudy'],
  [/wind/, '有风', 'windy_breezy', 'windy_breezy'],
  [/sunny/, '晴', 'sunny', 'clear_night'],
  [/clear/, '晴朗', 'sunny', 'clear_night']
]
export function condition(v: unknown, night: boolean): { text: string; icon: string } {
  const t = s(v).toLowerCase()
  for (const [re, zh, day, nt] of COND) if (re.test(t)) return { text: zh, icon: night ? nt : day }
  return { text: s(v), icon: '' }
}
const iconUrl = (name: string, size: 64 | 128, dark: boolean): string => (name ? `https://www.gstatic.com/weather/conditions/v4/png/${name}_${dark ? 'dark' : 'light'}_${size}dp.png` : '')
const round = (n: number | undefined): string => (n === undefined || !Number.isFinite(n) ? '' : String(Math.round(n)))

/** JSON 载荷 → 与 protobuf 显示数据同形的结构（拿不到的值留空） */
export function viewFromPayload(payload: unknown): GeminiWeatherView | null {
  if (!isObj(payload)) return null
  const cc = isObj(payload['current_conditions']) ? payload['current_conditions'] : {}
  const cur = isObj(cc['current_weather_conditions']) ? cc['current_weather_conditions'] : null
  const hourlyBox = isObj(payload['hourly_forecasts']) ? payload['hourly_forecasts'] : {}
  const dailyBox = isObj(payload['daily_forecasts']) ? payload['daily_forecasts'] : {}
  const hourly = (Array.isArray(hourlyBox['hourly_weather_forecasts']) ? hourlyBox['hourly_weather_forecasts'] : []).filter(isObj)
  const daily = (Array.isArray(dailyBox['daily_weather_forecasts']) ? dailyBox['daily_weather_forecasts'] : []).filter(isObj)
  if (!cur && !hourly.length) return null
  const today = daily[0] ?? {}
  const location = s(cc['forecast_location']) || s(hourlyBox['forecast_location']) || s(dailyBox['forecast_location'])
  const night = s(cur?.['part_of_day']) === 'nighttime'
  const cond = condition(cur?.['condition'], night)
  const wind = isObj(cur?.['wind']) ? (cur!['wind'] as Obj) : {}
  const ws = windSpeeds(wind['speed'])
  const wd = windDir(wind['from_direction'])
  // 网页不显示已经过去的小时（「… ago」）
  const upcoming = hourly.filter((h) => !/\bago\)/.test(s(h['forecast_time'])))
  const pct = (o: Obj): string => {
    const p = isObj(o['precipitation']) ? o['precipitation'] : isObj(o['day_time_precipitation']) ? o['day_time_precipitation'] : null
    return p ? s((p as Obj)['chance']) : ''
  }
  const tempItems: GeminiWeatherViewItem[] = upcoming.map((h) => {
    const c = condition(h['condition'], s(h['part_of_day']) === 'nighttime')
    const ic = c.icon ? { light: iconUrl(c.icon, 64, false), dark: iconUrl(c.icon, 64, true) } : undefined
    return { time: zhHour(h['forecast_time']), ...(ic ? { icon: ic } : {}), value: [`${round(toCelsius(h['temperature']))}°`, `${round(toFahrenheit(h['temperature']))}°`], precip: pct(h) }
  })
  const precipItems: GeminiWeatherViewItem[] = upcoming.map((h) => ({ time: zhHour(h['forecast_time']), precip: pct(h) }))
  const windItems: GeminiWeatherViewItem[] = upcoming.map((h) => {
    const w = isObj(h['wind']) ? (h['wind'] as Obj) : {}
    const sp = windSpeeds(w['speed'])
    const d = windDir(w['from_direction'])
    return { time: zhHour(h['forecast_time']), ...(sp ? { value: [`${round(sp[0])} km/h`, `${round(sp[1])} mi/h`] as [string, string] } : {}), ...(d ? { dir: d[0], deg: d[1] } : {}) }
  })
  return {
    location,
    day: zhWeekday(today['forecast_day']) || zhWeekday(cc['current_conditions_update_time']),
    current: [
      { tab: 1, value: [round(toCelsius(cur?.['temperature'])), round(toFahrenheit(cur?.['temperature']))], text: cond.text, ...(cond.icon ? { icon: { light: iconUrl(cond.icon, 128, false), dark: iconUrl(cond.icon, 128, true) } } : {}) },
      { tab: 2, value: ['', ''], text: '' },
      { tab: 3, value: ws ? [round(ws[0]), round(ws[1])] : ['', ''], text: wd?.[0] ?? '' }
    ],
    summary: {
      high: [round(toCelsius(today['high_temperature'])), round(toFahrenheit(today['high_temperature']))],
      low: [round(toCelsius(today['low_temperature'])), round(toFahrenheit(today['low_temperature']))],
      ...(pct(today) ? { precip: pct(today) } : {})
    },
    tabs: [
      { id: 1, label: '温度', items: tempItems },
      { id: 2, label: '降水概率', items: precipItems },
      { id: 3, label: '风速', items: windItems }
    ],
    units: {
      temp: [
        { id: 1, label: '°C', aria: '摄氏度' },
        { id: 2, label: '°F', aria: '华氏度' }
      ],
      precip: [
        { id: 1, label: '毫米', aria: '毫米' },
        { id: 2, label: '英寸', aria: '英寸' }
      ],
      wind: [
        { id: 1, label: '公里/小时', aria: '公里/小时' },
        { id: 2, label: '英里/小时', aria: '英里/小时' }
      ]
    },
    labels: ['当日总降雨量', '风向', '高点', '低点', '降水', '°'],
    aria: ['天气详情', '温度单位', '降水量单位', '风速单位'],
    ...(s(cc['source_title']) ? { sourceTitle: s(cc['source_title']) } : {}),
    ...(/^https?:\/\//.test(s(cc['source_url'])) ? { sourceUrl: s(cc['source_url']) } : {})
  }
}

/* ------------------------------------------------------------ 显示值 */

/** 网页在降水 / 风速标签下用的固定图标（页面代码里写死，不在数据里） */
const PRECIP_ICON = (dark: boolean): string => `https://www.gstatic.com/weather/conditions2023/2023.1/2x/drizzle_${dark ? 'dark' : 'light'}_color_64dp.png`
const WIND_ICON = (dark: boolean): string => `https://www.gstatic.com/weather/conditions2023/2023.1/2x/windy_breezy_${dark ? 'dark' : 'light'}_color_64dp.png`
const ARROW = (dark: boolean): string => `https://www.gstatic.com/bard_answercards/wind_direction/svg/arrow_${dark ? 'dark' : 'light'}.svg`
/** 降水概率图标：按 10% 一档（Range_0 … Range_100） */
export const precipIcon = (pct: string): string => {
  const n = Number(/(\d+)/.exec(pct)?.[1])
  return Number.isFinite(n) ? `https://www.gstatic.com/bard_answercards/chance_of_precipitation/png/48px/Range_${Math.min(100, Math.round(n / 10) * 10)}.png` : ''
}
/** 网页图标地址是 //www.gstatic.com/…（协议相对），荔枝里补成 https */
const abs = (u: string | undefined): string => (!u ? '' : u.startsWith('//') ? `https:${u}` : u)

export interface GeminiWeatherVM {
  day: string
  location: string
  tabsAria: string
  tabs: { id: number; label: string; active: boolean }[]
  cur: { icon: string; value: string; cls: string; text: string; unitsAria: string; unitAct: string; units: { id: number; label: string; aria: string; cls: string; active: boolean }[] }
  summary: string[]
  items: { time: string; isTemp: boolean; isPrecip: boolean; isWind: boolean; icon?: string; value: string; precip?: string; precipIcon?: string; dir?: string; arrow?: string; arrowStyle?: string }[]
  source: { title: string; url: string }
}

const dash = (v: string | undefined): string => (v && v.trim() ? v : '—')

export function geminiWeatherView(data: unknown, state: TemplateState, env: TemplateEnv): GeminiWeatherVM | null {
  if (!isObj(data)) return null
  const view = (isObj(data['view']) ? (data['view'] as unknown as GeminiWeatherView) : null) ?? viewFromPayload(data['payload'])
  if (!view || !view.tabs.length) return null
  const tabId = typeof state['tab'] === 'number' ? state['tab'] : view.tabs[0]!.id
  const tab = view.tabs.find((t) => t.id === tabId) ?? view.tabs[0]!
  const unitKey = tab.id === 1 ? 'temp' : tab.id === 2 ? 'precip' : 'wind'
  const unitOpts = view.units[unitKey] ?? []
  const unitId = typeof state[`unit${tab.id}`] === 'number' ? (state[`unit${tab.id}`] as number) : (unitOpts[0]?.id ?? 1)
  const imperial = unitOpts.length > 1 && unitId === unitOpts[1]!.id
  const pick = (p: [string, string] | undefined): string => (p ? (imperial ? p[1] : p[0]) : '')
  const cur = view.current.find((c) => c.tab === tab.id)
  const L = view.labels
  const curText = tab.id === 1 ? (cur?.text ?? '') : tab.id === 2 ? L[0] || '当日总降雨量' : `${L[1] || '风向'} ${cur?.text ?? ''}`.trim()
  const curIcon = tab.id === 1 ? abs(env.dark ? cur?.icon?.dark : cur?.icon?.light) : tab.id === 2 ? PRECIP_ICON(env.dark) : WIND_ICON(env.dark)
  // 摘要（高点 / 低点 / 降水）里的温度始终跟随温度标签的单位
  const sm = view.summary
  const t1 = view.units.temp ?? []
  const tu = typeof state['unit1'] === 'number' ? state['unit1'] : t1[0]?.id
  const tImp = t1.length > 1 && tu === t1[1]!.id
  const summary: string[] = []
  if (sm.high) summary.push(`${L[2] || '高点'}: ${dash(tImp ? sm.high[1] : sm.high[0])}`)
  if (sm.low) summary.push(`${L[3] || '低点'}: ${dash(tImp ? sm.low[1] : sm.low[0])}`)
  if (sm.precip) summary.push(`${L[4] || '降水'}: ${sm.precip}`)
  const items: GeminiWeatherVM['items'] = tab.items.map((it) => {
    const base = { time: it.time, isTemp: tab.id === 1, isPrecip: tab.id === 2, isWind: tab.id === 3, value: dash(pick(it.value)) }
    if (tab.id === 1) return { ...base, icon: abs(env.dark ? it.icon?.dark : it.icon?.light), precip: dash(it.precip) }
    if (tab.id === 2) return { ...base, precip: dash(it.precip), precipIcon: it.precip ? precipIcon(it.precip) : '' }
    return { ...base, dir: dash(it.dir), arrow: ARROW(env.dark), arrowStyle: it.deg === undefined ? '' : `transform: rotate(${it.deg}deg) scale(-1, -1);` }
  })
  return {
    day: view.day,
    location: view.location,
    tabsAria: view.aria[0] || '天气详情',
    tabs: view.tabs.map((t) => ({ id: t.id, label: t.label, active: t.id === tab.id })),
    cur: {
      icon: curIcon,
      value: dash(pick(cur?.value)),
      cls: tab.id === 1 ? 'current-temp' : tab.id === 2 ? 'current-precip' : 'current-wind',
      text: curText,
      unitsAria: view.aria[tab.id] || '',
      unitAct: `unit${tab.id}`,
      units: unitOpts.map((u, i) => ({ ...u, cls: tab.id === 1 ? (i === 0 ? 'celsius' : 'fahrenheit') : '', active: u.id === unitId }))
    },
    summary,
    items,
    source: { title: view.sourceTitle ?? '', url: view.sourceUrl ?? '' }
  }
}

export const geminiWeather: WidgetTemplate<GeminiWeatherVM> = {
  id: 'gemini/weather',
  match: (b) => b.platform === 'gemini' && b.widget === 'card' && isObj(b.data) && b.data['cardType'] === 'weather',
  html,
  // 采集报告里「只靠页面祖先成立」的 Markdown 段落规则在网页上并不作用于天气卡（实测 p 保留 1em 上边距），不补
  css,
  initialState: () => ({}),
  view: geminiWeatherView,
  interactions: {
    tab: { set: 'tab', as: 'number' },
    unit1: { set: 'unit1', as: 'number' },
    unit2: { set: 'unit2', as: 'number' },
    unit3: { set: 'unit3', as: 'number' }
  }
}
