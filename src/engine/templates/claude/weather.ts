/**
 * Claude 天气卡模板（claude/weather）：骨架 + 样式采集自 claude.ai 的 weather_fetch 结果卡，
 * 数据是流里 tool_result 的 JSON（data.output：location / unit / current{temperature,condition_text,is_day} / daily[]），
 * 地名优先用 tool_use 输入的 location_name（与网页一致）。
 * 与网页一致的部分：温度按数据单位取整（网页不做单位切换）、星期用英文缩写、底部每日最高温曲线（路径与标注位置按网页算法复算）、
 * 宽度不足 28rem 时只显示 7 天。
 * 网页顶部天空是页面脚本在 canvas 上画的动画（星空 / 云 / 雨），平台脚本不在荔枝里跑：这里按白天 / 夜间与天气状况
 * 用 CSS 渐变近似（夜间晴天的配色取自网页实测，其它状况为近似色）。
 */
import type { TemplateEnv, TemplateState, WidgetTemplate } from '../types'
import css from './weather.css?raw'
import html from './weather.html?raw'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined)

/** 底部曲线：网页的折线是阶梯 + 贝塞尔过渡；y 按取整后的最高温线性映射到 0…34（最高 0、最低 34） */
export function stripGeometry(highs: number[]): { ys: number[]; area: string; line: string; pts: number[] } {
  const n = highs.length
  const max = Math.max(...highs)
  const min = Math.min(...highs)
  const ys = highs.map((v) => (max === min ? 17 : ((max - v) / (max - min)) * 34))
  const f = (x: number): string => String(Math.round(x * 1e4) / 1e4)
  let d = `M${-n} ${f(ys[0]!)}H0.5`
  for (let i = 1; i < n; i++) d += `C${i} ${f(ys[i - 1]!)} ${i} ${f(ys[i]!)} ${i + 0.5} ${f(ys[i]!)}`
  const line = `${d}H${2 * n}`
  const area = `${line}V38H${-n}Z`
  // 标注上边距：不低于自己的点，也不压到与相邻点连线的中点（+4px）
  const pts = ys.map((y, i) => {
    let p = y
    for (const j of [i - 1, i + 1]) if (j >= 0 && j < n) p = Math.min(p, (y + ys[j]!) / 2 + 4)
    return p
  })
  return { ys, area, line, pts }
}

/** 天空近似色：[背景渐变, 次要文字色, 底栏变量] */
function skyOf(cond: string, isDay: boolean): { sky: string; muted: string; strip: string } {
  const c = cond.toLowerCase()
  const rainy = /rain|drizzle|shower|storm|thunder|snow|sleet/.test(c)
  const cloudy = /cloud|overcast|fog|mist|haze/.test(c)
  if (!isDay) {
    // 夜间（实测：晴夜，canvas 深色星空 + 底栏 #05080f）
    const stars = [
      [8, 20], [17, 52], [24, 33], [31, 71], [39, 18], [46, 61], [53, 40], [61, 12], [67, 77], [74, 29], [81, 55], [88, 22], [93, 68], [12, 83], [57, 86], [35, 47]
    ]
      .map(([x, y], i) => `radial-gradient(${i % 4 === 0 ? 1.6 : 1}px ${i % 4 === 0 ? 1.6 : 1}px at ${x}% ${y}%, rgba(255,255,255,${i % 3 === 0 ? 0.9 : 0.55}), transparent)`)
      .join(', ')
    const base = cloudy || rainy ? 'linear-gradient(180deg, #111723 0%, #0b0f18 100%)' : 'linear-gradient(180deg, #070b14 0%, #05080f 100%)'
    return { sky: `background: ${cloudy || rainy ? '' : `${stars}, `}${base};`, muted: 'rgb(214, 220, 232)', strip: '--weather-strip-bg: #05080f; --weather-strip-border: rgba(100,150,200,0.15); --weather-strip-text: rgb(240,243,248); --weather-strip-muted: rgb(176,182,196);' }
  }
  if (rainy) return { sky: 'background: linear-gradient(180deg, #5d6b7c 0%, #46525f 100%);', muted: 'rgb(222, 228, 236)', strip: '--weather-strip-bg: #3b4652; --weather-strip-border: rgba(255,255,255,0.12); --weather-strip-text: rgb(244,246,249); --weather-strip-muted: rgb(200,207,216);' }
  if (cloudy) return { sky: 'background: linear-gradient(180deg, #8fa3b8 0%, #6f8399 100%);', muted: 'rgb(236, 241, 246)', strip: '--weather-strip-bg: #5d7085; --weather-strip-border: rgba(255,255,255,0.15); --weather-strip-text: rgb(248,250,252); --weather-strip-muted: rgb(214,222,231);' }
  return { sky: 'background: linear-gradient(180deg, #3b8fd9 0%, #6cb3ee 100%);', muted: 'rgb(232, 242, 252)', strip: '--weather-strip-bg: #2f78bd; --weather-strip-border: rgba(255,255,255,0.18); --weather-strip-text: rgb(250,252,255); --weather-strip-muted: rgb(214,232,248);' }
}

const DOW: Record<string, string> = { monday: 'Mon', tuesday: 'Tue', wednesday: 'Wed', thursday: 'Thu', friday: 'Fri', saturday: 'Sat', sunday: 'Sun' }

export interface ClaudeWeatherVM {
  mode: string
  sky: string
  muted: string
  location: string
  temp: string
  condition: string
  footer: string
  hasDays: boolean
  stripVars: string
  grids: { cls: string; n: number; gid: string; area: string; line: string; days: { col: number; dow: string; date: string; precip: string; high: string; pt: string; pb: string }[] }[]
}


export function claudeWeatherView(data: unknown, _state: TemplateState, env: TemplateEnv): ClaudeWeatherVM | null {
  if (!isObj(data)) return null
  const input = isObj(data['input']) ? data['input'] : {}
  const out = isObj(data['output']) ? data['output'] : null
  if (!out) return null
  const cur = isObj(out['current']) ? out['current'] : {}
  const t = num(cur['temperature'])
  const isDay = cur['is_day'] !== false
  const cond = s(cur['condition_text']) || s(cur['condition'])
  const sk = skyOf(`${s(cur['condition'])} ${cond}`, isDay)
  const daily = (Array.isArray(out['daily']) ? out['daily'] : []).filter(isObj).filter((d) => num(d['high']) !== undefined)
  const grid = (count: number, cls: string): ClaudeWeatherVM['grids'][number] => {
    const ds = daily.slice(0, count)
    const highs = ds.map((d) => Math.round(num(d['high'])!))
    const g = stripGeometry(highs)
    return {
      cls,
      n: ds.length,
      gid: `lzw-${count}`,
      area: g.area,
      line: g.line,
      days: ds.map((d, i) => {
        const pc = num(d['precipitation_chance']) ?? 0
        return {
          col: i + 1,
          dow: DOW[s(d['day_of_week']).toLowerCase()] ?? s(d['day_of_week']).slice(0, 3),
          date: s(d['date']),
          precip: pc > 0 ? `${Math.round(pc)}%` : '',
          high: `${highs[i]}°`,
          pt: String(Math.round(g.pts[i]! * 1e4) / 1e4),
          pb: String(Math.round((50 - g.pts[i]!) * 1e4) / 1e4)
        }
      })
    }
  }
  const grids = daily.length ? [grid(8, '@max-md:hidden'), grid(7, 'hidden @max-md:block')] : []
  return {
    mode: env.dark ? 'dark' : 'light',
    sky: sk.sky,
    muted: sk.muted,
    location: s(input['location_name']) || [s(out['location']), s(out['country'])].filter(Boolean).join(', '),
    temp: t === undefined ? '' : `${Math.round(t)}°`,
    condition: cond,
    footer: 'Weather data from Google',
    hasDays: grids.length > 0,
    stripVars: sk.strip,
    grids
  }
}

export const claudeWeather: WidgetTemplate<ClaudeWeatherVM> = {
  id: 'claude/weather',
  match: (b) => b.platform === 'claude' && b.widget === 'weather',
  html,
  css,
  initialState: () => ({}),
  view: claudeWeatherView,
  interactions: {}
}
