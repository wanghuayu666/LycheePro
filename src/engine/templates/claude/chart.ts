/**
 * Claude 图表模板（claude/chart）：骨架 + 样式采集自 claude.ai 的 chart_display_v0 图表卡（ChartContainer），
 * 数据是流里 tool_use 的 input JSON（style / title / x_axis{data,title} / y_axis{title} / series[{name,values}]）。
 * 几何按网页实测复算：高 240、上 8 下 24 留白、y 轴上界 = 最大值 × 1.05、刻度 1-2-5 取整（约 5 格）、
 * 每类一个分带、柱宽 20 间隔 2、顶角半径 4；悬停整带高亮（带宽 = 柱组 + 两侧 12）并弹出数值浮层；
 * 右上「图表 / 表格」切换与网页一致。交互在荔枝侧运行（模板声明 + 状态），不跑平台脚本。
 * 支持 bar / column / line / area；其它样式（饼图等）返回 null，交给原来的重画组件。
 */
import type { TemplateEnv, TemplateState, WidgetTemplate } from '../types'
import css from './chart.css?raw'
import html from './chart.html?raw'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const s = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined)

/** d3 同款刻度步长（1 / 2 / 5 × 10^n） */
export function tickStep(start: number, stop: number, count: number): number {
  const step0 = Math.abs(stop - start) / Math.max(0, count)
  let step1 = Math.pow(10, Math.floor(Math.log10(step0)))
  const error = step0 / step1
  if (error >= Math.sqrt(50)) step1 *= 10
  else if (error >= Math.sqrt(10)) step1 *= 5
  else if (error >= Math.sqrt(2)) step1 *= 2
  return stop < start ? -step1 : step1
}
export function ticks(lo: number, hi: number, count = 5): number[] {
  if (!(hi > lo)) return [lo]
  const step = tickStep(lo, hi, count)
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step)
  return out
}
/** 千分位（网页刻度写成 1,000） */
const fmt = (v: number): string => (Number.isInteger(v) ? v.toLocaleString('en-US') : String(Math.round(v * 100) / 100))

const COLORS = ['var(--cds-chart-categorical-1)', 'var(--cds-chart-categorical-2)', 'var(--cds-chart-categorical-3)', 'var(--cds-chart-categorical-4)', 'var(--cds-chart-categorical-5)', 'var(--cds-chart-categorical-6)']

export interface ClaudeChartVM {
  mode: string
  title: string
  subtitle: string
  modes: { id: string; label: string; glyph: string; active: boolean; tabindex: string }[]
  thumbX: number
  isTable: boolean
  width: number
  height: number
  left: number
  top: number
  plotW: number
  plotH: number
  plotW1: number
  plotH1: number
  labelY: number
  chartKind: string
  ticks: { y: number; label: string }[]
  cats: { x: number; label: string }[]
  bars: { d: string; color: string }[]
  lines: { d: string; color: string; dots: { x: number; y: number; r: number; color: string }[] }[]
  zones: { x: number; w: number }[]
  hover: { x: number; w: number } | null
  tip: { x: number; y: number; label: string; rows: { color: string; value: string; name: string }[] } | null
  series: { name: string; color: string }[]
  categoryTitle: string
  rows: { label: string; values: string[] }[]
}

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4

export function claudeChartView(data: unknown, state: TemplateState, env: TemplateEnv): ClaudeChartVM | null {
  if (!isObj(data)) return null
  const input = isObj(data['input']) ? data['input'] : isObj(data['output']) ? data['output'] : null
  if (!input) return null
  const style = s(input['style']).toLowerCase() || 'bar'
  if (!/^(bar|column|line|area)$/.test(style)) return null
  const xa = isObj(input['x_axis']) ? input['x_axis'] : {}
  const ya = isObj(input['y_axis']) ? input['y_axis'] : {}
  const labels = (Array.isArray(xa['data']) ? xa['data'] : []).map(s)
  const series = (Array.isArray(input['series']) ? input['series'] : []).filter(isObj).map((sr, i) => ({
    name: s(sr['name']) || `Series ${i + 1}`,
    color: COLORS[i % COLORS.length]!,
    values: (Array.isArray(sr['values']) ? sr['values'] : Array.isArray(sr['data']) ? sr['data'] : []).map((v) => num(v))
  }))
  if (!labels.length || !series.length) return null
  const all = series.flatMap((sr) => sr.values.filter((v): v is number => v !== undefined))
  if (!all.length) return null
  const vmax = Math.max(0, ...all)
  const vmin = Math.min(0, ...all)
  const hi = vmax * 1.05 || 1
  const lo = vmin < 0 ? vmin * 1.05 : 0
  const height = 240
  const top = 8
  const plotH = height - top - 24
  const tks = ticks(lo, hi, 5)
  const tickLabels = tks.map(fmt)
  // 左边距 = 最长刻度文字宽（12px 等宽数字约 6.5px / 字）+ 8 + 2
  const left = Math.ceil(Math.max(...tickLabels.map((t) => t.length)) * 6.5) + 10
  // 卡片内边距 16 × 2（网页卡宽 736 → 图宽 704）
  const width = Math.max(240, Math.round((env.width ?? 736) - 32))
  const plotW = width - left
  const y = (v: number): number => plotH - ((v - lo) / (hi - lo)) * plotH
  const n = labels.length
  const band = plotW / n
  const cx = (i: number): number => (i + 0.5) * band
  const k = series.length
  const barW = Math.max(4, Math.min(20, (band * 0.8 - (k - 1) * 2) / k))
  const groupW = k * barW + (k - 1) * 2
  const isBar = style === 'bar' || style === 'column'
  const bars: ClaudeChartVM['bars'] = []
  const lines: ClaudeChartVM['lines'] = []
  if (isBar) {
    series.forEach((sr, j) => {
      sr.values.forEach((v, i) => {
        if (v === undefined || i >= n) return
        const x = cx(i) - groupW / 2 + j * (barW + 2)
        const yt = Math.min(y(v), y(0))
        const h = Math.abs(y(0) - y(v))
        const rad = Math.min(4, h, barW / 2)
        bars.push({ d: `M${r4(x)},${r4(yt + rad)}a${rad},${rad} 0 0 1 ${rad},${-rad}h${r4(barW - 2 * rad)}a${rad},${rad} 0 0 1 ${rad},${rad}v${r4(h - rad)}h${r4(-barW)}Z`, color: sr.color })
      })
    })
  } else {
    series.forEach((sr) => {
      const pts = sr.values.map((v, i) => (v === undefined || i >= n ? null : [r4(cx(i)), r4(y(v))] as const)).filter((p): p is readonly [number, number] => !!p)
      lines.push({ d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(''), color: sr.color, dots: pts.map((p) => ({ x: p[0], y: p[1], r: 3, color: sr.color })) })
    })
  }
  const hoverW = (isBar ? groupW : 0) + 24
  const hi_ = typeof state['hover'] === 'number' && state['hover'] >= 0 && state['hover'] < n ? state['hover'] : -1
  const isTable = state['mode'] === 'table'
  const tipY = hi_ >= 0 ? Math.max(0, Math.min(...series.map((sr) => (sr.values[hi_] === undefined ? plotH : y(sr.values[hi_]!))))) : 0
  return {
    mode: env.dark ? 'dark' : 'light',
    title: s(input['title']),
    subtitle: s(ya['title']),
    modes: [
      { id: 'chart', label: 'Chart', glyph: '\ue030', active: !isTable, tabindex: isTable ? '-1' : '0' },
      { id: 'table', label: 'Table', glyph: '\ue0e6', active: isTable, tabindex: isTable ? '0' : '-1' }
    ],
    thumbX: isTable ? 27 : 1,
    isTable,
    width,
    height,
    left,
    top,
    plotW: r4(plotW),
    plotH,
    plotW1: r4(plotW + 2),
    plotH1: plotH + 2,
    labelY: plotH + 20,
    chartKind: isBar ? 'BarChart' : 'LineChart',
    ticks: tks.map((t, i) => ({ y: r4(y(t)), label: tickLabels[i]! })),
    cats: labels.map((l, i) => ({ x: r4(cx(i)), label: l })),
    bars,
    lines,
    zones: labels.map((_, i) => ({ x: r4(i * band), w: r4(band) })),
    hover: hi_ >= 0 && !isTable ? { x: r4(cx(hi_) - hoverW / 2), w: r4(hoverW) } : null,
    tip:
      hi_ >= 0 && !isTable
        ? {
            // 浮层贴在高亮带右侧，超出右边界时换到左侧
            x: r4(left + cx(hi_) + hoverW / 2 + 8 > width - 140 ? left + cx(hi_) - hoverW / 2 - 148 : left + cx(hi_) + hoverW / 2 + 8),
            y: r4(top + tipY),
            label: labels[hi_]!,
            rows: series.map((sr) => ({ color: sr.color, value: sr.values[hi_] === undefined ? '—' : fmt(sr.values[hi_]!), name: sr.name }))
          }
        : null,
    series: series.map((sr) => ({ name: sr.name, color: sr.color })),
    categoryTitle: s(xa['title']) || 'Category',
    rows: labels.map((l, i) => ({ label: l, values: series.map((sr) => (sr.values[i] === undefined ? '' : fmt(sr.values[i]!))) }))
  }
}

export const claudeChart: WidgetTemplate<ClaudeChartVM> = {
  id: 'claude/chart',
  match: (b) => b.platform === 'claude' && b.widget === 'chart',
  html,
  css,
  initialState: () => ({ mode: 'chart' }),
  view: claudeChartView,
  interactions: {
    mode: { set: 'mode' },
    hover: { set: 'hover', as: 'number' },
    unhover: { clear: 'hover' }
  }
}
