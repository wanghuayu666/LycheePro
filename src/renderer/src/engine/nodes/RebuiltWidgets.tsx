/**
 * 过渡期的重画组件：按平台流里给的原始数据重建（不是把组件读成纯文字），由 engine/WidgetHost 统一调度。
 *   - ChatGPT GenUI：<box>/<row>/<grid>/<badge>/<title>/<text>/<icon>/<divider>/<Chart> … → 同结构的卡片
 *   - Claude weather_fetch → 天气卡；chart_display_v0 → 可交互图表
 * 不认识的组件：显示原始数据（不丢内容），不会变成一段乱序文字。
 */
import { memo, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Code, Moon, Sun, icons, type LucideIcon } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { parseGenui, type GenuiNode, type GenuiProps } from '@shared/genui'
import { EChartView } from './ChartBlock'
import { CodeView } from './CodeBlock'
import { MarkdownView } from './MarkdownBlock'
import { cx, IconButton, Spinner } from './ui'

type WidgetBlockT = Extract<LzBlock, { kind: 'widget' }>
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined)

/** 过渡期：荔枝Pro按流里的原始数据重画的组件（ChatGPT GenUI、Claude 天气 / 图表）；入口见 engine/WidgetHost */
export const RebuiltWidget = memo(function RebuiltWidget({ block }: { block: WidgetBlockT }) {
  const d = isObj(block.data) ? block.data : {}
  if (block.platform === 'chatgpt' && block.widget === 'genui') {
    if (block.partial) return <WidgetSkeleton />
    return <GenuiBlock source={str(d['source'])} />
  }
  if (block.platform === 'claude' && block.widget === 'weather') return <ClaudeWeather data={d} partial={!!block.partial} />
  if (block.platform === 'claude' && block.widget === 'chart') return block.partial ? <WidgetSkeleton /> : <ClaudeChart input={isObj(d['input']) ? d['input'] : {}} />
  return <RawWidget block={block} />
})

export function WidgetSkeleton() {
  return (
    <div className="lz-wg-skeleton">
      <Spinner /> 正在生成组件…
    </div>
  )
}

/** 未知组件：折叠的原始数据卡（不丢内容；点开看平台给的原始数据） */
export function RawWidget({ block }: { block: WidgetBlockT }) {
  const [open, setOpen] = useState(false)
  const json = useMemo(() => (open ? JSON.stringify(block.data, null, 2) : ''), [open, block.data])
  return (
    <div className="lz-wg-card">
      <button type="button" className="lz-wg-raw-head" aria-expanded={open} title="平台组件的原始数据（荔枝Pro暂未提供该组件的显示方式）" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {block.platform} · {block.widget} · 原始数据
      </button>
      {open && <CodeView code={json} lang="json" bare />}
    </div>
  )
}

/* ============================================================ ChatGPT GenUI */

const SPACE = 4 // ChatGPT 的 gap / padding 以 4px 为单位

const TEXT_SIZE: Record<string, number> = { '2xs': 11, xs: 12, sm: 14, md: 16, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36, '5xl': 48 }
const TITLE_SIZE: Record<string, number> = { xs: 14, sm: 16, md: 18, lg: 20, xl: 22, '2xl': 28, '3xl': 34, '4xl': 40, '5xl': 48 }
const ICON_SIZE: Record<string, number> = { '2xs': 12, xs: 14, sm: 16, md: 20, lg: 24, xl: 28, '2xl': 32, '3xl': 40, '4xl': 48 }
const RADIUS: Record<string, number> = { none: 0, xs: 4, sm: 6, md: 8, lg: 12, xl: 16, '2xl': 20, '3xl': 24, full: 9999 }
const WEIGHT: Record<string, number> = { normal: 400, regular: 400, medium: 500, semibold: 600, bold: 700 }
const ALIGN: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', stretch: 'stretch', baseline: 'baseline' }
const JUSTIFY: Record<string, string> = { start: 'flex-start', center: 'center', end: 'flex-end', between: 'space-between', around: 'space-around', evenly: 'space-evenly' }

/** ChatGPT 语义色 → CSS 颜色（跟随深浅主题） */
function color(v: unknown): string | undefined {
  const s = str(v)
  if (!s) return undefined
  if (/^#|^rgb|^hsl/.test(s)) return s
  const map: Record<string, string> = {
    default: 'var(--lz-text)',
    primary: 'var(--lz-text)',
    secondary: 'var(--lz-muted)',
    tertiary: 'var(--lz-faint)',
    subtle: 'var(--lz-border)',
    surface: 'var(--lz-surface)',
    'surface-secondary': 'var(--lz-surface-2)',
    'surface-tertiary': 'var(--lz-hover)',
    muted: 'var(--lz-muted)',
    success: 'var(--lz-wg-success)',
    danger: 'var(--lz-wg-danger)',
    error: 'var(--lz-wg-danger)',
    warning: 'var(--lz-wg-warning)',
    caution: 'var(--lz-wg-warning)',
    info: 'var(--lz-wg-info)',
    discovery: 'var(--lz-wg-discovery)'
  }
  return map[s] ?? s
}

function space(v: unknown): number | undefined {
  const n = num(v)
  return n === undefined ? undefined : n * SPACE
}

function boxStyle(p: GenuiProps, dir: 'row' | 'column'): CSSProperties {
  const st: CSSProperties = { display: 'flex', flexDirection: dir, minWidth: 0 }
  const gap = space(p['gap'])
  st.gap = gap ?? (dir === 'row' ? 8 : 4)
  const pad = space(p['padding'])
  if (pad !== undefined) st.padding = pad
  if (p['border']) st.border = `1px solid ${p['border'] === true ? 'var(--lz-border)' : color(p['border']) ?? 'var(--lz-border)'}`
  const r = str(p['radius'])
  if (r) st.borderRadius = RADIUS[r] ?? num(r) ?? 12
  const bg = color(p['background'] ?? p['bg'])
  if (bg) st.background = bg
  if (p['align']) st.alignItems = ALIGN[str(p['align'])] ?? str(p['align'])
  if (p['justify']) st.justifyContent = JUSTIFY[str(p['justify'])] ?? str(p['justify'])
  if (p['wrap']) st.flexWrap = 'wrap'
  const flex = str(p['flex'])
  if (flex) st.flex = flex
  return st
}

function GenuiBlock({ source }: { source: string }) {
  const nodes = useMemo(() => parseGenui(source), [source])
  return <div className="lz-genui">{renderNodes(nodes, 'k')}</div>
}

function renderNodes(nodes: GenuiNode[], key: string, inline = false): ReactNode[] {
  return nodes.map((n, i) => renderNode(n, `${key}-${i}`, inline))
}

/** 只含纯文字（无块级 Markdown）时按行内渲染，避免多出段落间距 */
function InlineMd({ text }: { text: string }) {
  if (/\n|^\s*([#>|-]|\d+\.)|\*\*|`|\[/.test(text)) return <MarkdownView text={text} className="lz-genui-md" />
  return <>{text}</>
}

function renderNode(n: GenuiNode, key: string, inline: boolean): ReactNode {
  if (n.t === 'md') return inline ? <InlineMd key={key} text={n.text} /> : <MarkdownView key={key} text={n.text} className="lz-genui-md" />
  const p = n.props
  switch (n.tag) {
    case 'box':
    case 'col':
    case 'stack':
      return (
        <div key={key} className={cx('lz-genui-box', p['border'] ? 'has-border' : false)} style={boxStyle(p, 'column')}>
          {renderNodes(n.children, key)}
        </div>
      )
    case 'row':
      return (
        <div key={key} className="lz-genui-row" style={{ ...boxStyle(p, 'row'), alignItems: ALIGN[str(p['align'])] ?? 'center' }}>
          {renderNodes(n.children, key)}
        </div>
      )
    case 'grid': {
      const cols = num(p['columns']) ?? 2
      return (
        <div key={key} className="lz-genui-grid" style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: space(p['gap']) ?? 12 }}>
          {renderNodes(n.children, key)}
        </div>
      )
    }
    case 'grid-item':
      return (
        <div key={key} className="lz-genui-cell" style={boxStyle(p, 'column')}>
          {renderNodes(n.children, key)}
        </div>
      )
    case 'title': {
      const size = TITLE_SIZE[str(p['size'])] ?? 20
      return (
        <div
          key={key}
          className="lz-genui-title"
          style={{ fontSize: size, lineHeight: 1.2, fontWeight: WEIGHT[str(p['weight'])] ?? 600, color: color(p['color']), fontVariantNumeric: p['tabularNums'] ? 'tabular-nums' : undefined }}
        >
          {renderNodes(n.children, key, true)}
        </div>
      )
    }
    case 'text': {
      const size = TEXT_SIZE[str(p['size'])]
      return (
        <div
          key={key}
          className="lz-genui-text"
          style={{ fontSize: size, color: color(p['color']), fontWeight: WEIGHT[str(p['weight'])], textAlign: (str(p['align']) || undefined) as CSSProperties['textAlign'], fontVariantNumeric: p['tabularNums'] ? 'tabular-nums' : undefined }}
        >
          {renderNodes(n.children, key, true)}
        </div>
      )
    }
    case 'badge': {
      const c = color(p['color'] ?? 'secondary') ?? 'var(--lz-muted)'
      return (
        <span key={key} className="lz-genui-badge" style={{ color: c, background: `color-mix(in srgb, ${c} 12%, transparent)` }}>
          {renderNodes(n.children, key, true)}
        </span>
      )
    }
    case 'icon':
      return <GenuiIcon key={key} name={str(p['name'])} size={ICON_SIZE[str(p['size'])] ?? num(p['size']) ?? 20} color={color(p['color'])} />
    case 'divider':
      return <hr key={key} className="lz-genui-divider" style={{ borderColor: color(p['color']) }} />
    case 'spacer':
      return <div key={key} style={{ flex: 1, minHeight: space(p['size']) ?? 8 }} />
    case 'list': {
      const ordered = str(p['marker']) === 'number'
      const items = n.children.filter((c) => c.t === 'el' && c.tag === 'list-item')
      const Tag = ordered ? 'ol' : 'ul'
      return (
        <Tag key={key} className="lz-genui-list">
          {items.map((c, i) => (
            <li key={i}>{c.t === 'el' ? renderNodes(c.children, `${key}-${i}`, true) : null}</li>
          ))}
        </Tag>
      )
    }
    case 'table':
      return <GenuiTable key={key} node={n} />
    case 'progress': {
      const v = Math.max(0, Math.min(1, (num(p['value']) ?? 0) / (num(p['max']) ?? 100)))
      return (
        <div key={key} className="lz-genui-progress">
          <i style={{ width: `${v * 100}%`, background: color(p['color']) ?? 'var(--lz-wg-info)' }} />
        </div>
      )
    }
    case 'Chart':
      return <GenuiChart key={key} content={p['content']} />
    default:
      return (
        <div key={key} style={boxStyle(p, 'column')}>
          {renderNodes(n.children, key)}
        </div>
      )
  }
}

function GenuiTable({ node }: { node: Extract<GenuiNode, { t: 'el' }> }) {
  const rows = node.children.filter((c): c is Extract<GenuiNode, { t: 'el' }> => c.t === 'el' && c.tag === 'table-row')
  return (
    <div className="lz-genui-table">
      <table>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.children
                .filter((c): c is Extract<GenuiNode, { t: 'el' }> => c.t === 'el' && c.tag === 'table-cell')
                .map((c, j) => {
                  const Tag = c.props['header'] ? 'th' : 'td'
                  return (
                    <Tag key={j} style={{ textAlign: (str(c.props['align']) === 'end' ? 'right' : str(c.props['align']) || undefined) as CSSProperties['textAlign'] }}>
                      {renderNodes(c.children, `t${i}-${j}`, true)}
                    </Tag>
                  )
                })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function pascal(name: string): string {
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((s) => s[0]!.toUpperCase() + s.slice(1))
    .join('')
}

function GenuiIcon({ name, size, color: c }: { name: string; size: number; color?: string }) {
  const Icon = (icons as Record<string, LucideIcon>)[pascal(name)] ?? (icons as Record<string, LucideIcon>)[pascal(name.replace(/-(fill|filled|outline)$/, ''))]
  if (!Icon) return <span style={{ width: size, height: size, display: 'inline-block' }} />
  return <Icon size={size} color={c ?? 'currentColor'} strokeWidth={1.8} style={{ flex: 'none' }} />
}

/* ------------------------------------------------------------ ChatGPT 图表 */

const CHATGPT_PALETTE = ['#0285ff', '#00a240', '#f59e0b', '#e02e2a', '#924ff7', '#00b2a9', '#ff6a00', '#5a6377']

function fmt(v: unknown, s: Obj): string {
  const n = num(v)
  const body = n === undefined ? str(v) : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return `${str(s['valuePrefix'])}${body}${str(s['valueSuffix'])}`
}

export function chatgptChartOption(content: unknown): { option: Obj; title: string; description: string } | null {
  const c = typeof content === 'string' ? safeJson(content) : content
  if (!isObj(c)) return null
  const meta = isObj(c['meta']) ? c['meta'] : {}
  const type = str(c['chartType']) || 'bar'
  const xKey = str(c['xKey'])
  const data = Array.isArray(c['data']) ? (c['data'] as unknown[]).filter(isObj) : []
  const series = Array.isArray(c['series']) ? (c['series'] as unknown[]).filter(isObj) : []
  const title = str(meta['title'])
  const description = str(meta['description'])
  const cats = data.map((d) => str(d[xKey]))
  if (type === 'pie' || type === 'donut') {
    const s = series[0] ?? {}
    return {
      title,
      description,
      option: {
        color: CHATGPT_PALETTE,
        tooltip: { trigger: 'item', valueFormatter: (v: unknown) => fmt(v, s) },
        legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8 },
        series: [{ type: 'pie', radius: type === 'donut' ? ['45%', '70%'] : '68%', data: data.map((d) => ({ name: str(d[xKey]), value: num(d[str(s['dataKey'])]) ?? 0 })), label: { show: false } }]
      }
    }
  }
  const stacked = !!c['stacked']
  const horizontal = str(c['layout']) === 'horizontal' || type === 'horizontalBar'
  const eType = type === 'line' || type === 'area' ? 'line' : type === 'scatter' ? 'scatter' : 'bar'
  const catAxis = { type: 'category', data: cats, axisTick: { show: false }, axisLine: { lineStyle: { color: 'rgba(128,128,128,.35)' } }, axisLabel: { color: '#8f8f8f' } }
  const valAxis = {
    type: 'value',
    ...(num(c['yAxisMin']) !== undefined ? { min: num(c['yAxisMin']) } : {}),
    ...(num(c['yAxisMax']) !== undefined ? { max: num(c['yAxisMax']) } : {}),
    splitLine: { lineStyle: { color: 'rgba(128,128,128,.18)', type: 'dashed' } },
    axisLabel: { color: '#8f8f8f', formatter: (v: number) => fmt(v, series[0] ?? {}) }
  }
  return {
    title,
    description,
    option: {
      color: series.map((s, i) => str(s['color']) || CHATGPT_PALETTE[i % CHATGPT_PALETTE.length]!),
      grid: { left: 8, right: 16, top: series.length > 1 ? 36 : 16, bottom: 8, containLabel: true },
      tooltip: { trigger: 'axis', axisPointer: { type: eType === 'bar' ? 'shadow' : 'line' } },
      ...(series.length > 1 ? { legend: { top: 0, icon: 'circle', itemWidth: 8, itemHeight: 8 } } : {}),
      xAxis: horizontal ? valAxis : catAxis,
      yAxis: horizontal ? catAxis : valAxis,
      series: series.map((s) => ({
        type: eType,
        name: str(s['label']) || str(s['dataKey']),
        data: data.map((d) => num(d[str(s['dataKey'])]) ?? null),
        ...(stacked ? { stack: 'all' } : {}),
        ...(eType === 'bar' ? { barMaxWidth: 40, itemStyle: { borderRadius: horizontal ? [0, 6, 6, 0] : [6, 6, 0, 0] } } : {}),
        ...(eType === 'line' ? { smooth: true, symbolSize: 6, ...(type === 'area' ? { areaStyle: { opacity: 0.15 } } : {}) } : {}),
        tooltip: { valueFormatter: (v: unknown) => fmt(v, s) }
      }))
    }
  }
}

function GenuiChart({ content }: { content: unknown }) {
  const r = useMemo(() => chatgptChartOption(content), [content])
  const [showData, setShowData] = useState(false)
  if (!r) return <div className="lz-chart-error">图表数据无法解析</div>
  return (
    <div className="lz-wg-chart is-chatgpt">
      {(r.title || r.description) && (
        <div className="lz-wg-chart-head">
          <div className="lz-flex1">
            {r.title && <div className="lz-wg-chart-title">{r.title}</div>}
            {r.description && <div className="lz-wg-chart-desc">{r.description}</div>}
          </div>
          <IconButton title={showData ? '查看图表' : '查看数据'} active={showData} onClick={() => setShowData((v) => !v)}>
            <Code size={14} />
          </IconButton>
        </div>
      )}
      {showData ? <CodeView code={JSON.stringify(content, null, 2)} lang="json" bare /> : <EChartView option={r.option} height={300} />}
    </div>
  )
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

/* ============================================================ Claude 天气卡 */

const DAY_ZH: Record<string, string> = { Sunday: '周日', Monday: '周一', Tuesday: '周二', Wednesday: '周三', Thursday: '周四', Friday: '周五', Saturday: '周六' }

function weatherIcon(cond: string, isDay: boolean): LucideIcon {
  const c = cond.toLowerCase()
  if (/thunder|storm/.test(c)) return CloudLightning
  if (/snow|sleet|ice/.test(c)) return CloudSnow
  if (/drizzle/.test(c)) return CloudDrizzle
  if (/rain|shower/.test(c)) return CloudRain
  if (/fog|mist|haze/.test(c)) return CloudFog
  if (/partly|few|scattered/.test(c)) return isDay ? CloudSun : CloudMoon
  if (/cloud|overcast/.test(c)) return Cloud
  return isDay ? Sun : Moon
}

function ClaudeWeather({ data, partial }: { data: Obj; partial: boolean }) {
  const input = isObj(data['input']) ? data['input'] : {}
  const out = isObj(data['output']) ? data['output'] : null
  const srcUnit = str(out?.['unit']).toLowerCase().startsWith('c') ? 'C' : 'F'
  const [unit, setUnit] = useState<'C' | 'F'>(srcUnit)
  const conv = (v: unknown): string => {
    const n = num(v)
    if (n === undefined) return '–'
    const x = unit === srcUnit ? n : unit === 'C' ? ((n - 32) * 5) / 9 : (n * 9) / 5 + 32
    return `${Math.round(x)}°`
  }
  const name = str(input['location_name']) || [str(out?.['location']), str(out?.['country'])].filter(Boolean).join(', ')
  if (!out) {
    return (
      <div className="lz-wg-card lz-cw">
        <div className="lz-cw-loc">{name || '天气'}</div>
        <div className="lz-wg-skeleton">{partial || !data['error'] ? <Spinner /> : null} {data['error'] ? '天气获取失败' : '正在获取天气…'}</div>
      </div>
    )
  }
  const cur = isObj(out['current']) ? out['current'] : {}
  const isDay = cur['is_day'] !== false
  const CurIcon = weatherIcon(str(cur['condition']) || str(cur['condition_text']), isDay)
  const daily = Array.isArray(out['daily']) ? (out['daily'] as unknown[]).filter(isObj) : []
  return (
    <div className="lz-wg-card lz-cw">
      <div className="lz-cw-top">
        <div className="lz-flex1">
          <div className="lz-cw-loc">{name}</div>
          <div className="lz-cw-now">
            <CurIcon size={34} strokeWidth={1.6} className="lz-cw-icon" />
            <span className="lz-cw-temp">{conv(cur['temperature'])}</span>
          </div>
          <div className="lz-cw-cond">{str(cur['condition_text']) || str(cur['condition'])}</div>
        </div>
        <button type="button" className="lz-cw-unit" title="切换温度单位" onClick={() => setUnit((u) => (u === 'C' ? 'F' : 'C'))}>
          °{unit}
        </button>
      </div>
      {daily.length > 0 && (
        <div className="lz-cw-days">
          {daily.map((d, i) => {
            const DIcon = weatherIcon(str(d['condition']) || ((num(d['precipitation_chance']) ?? 0) >= 50 ? 'rain' : ''), true)
            const dow = str(d['day_of_week'])
            return (
              <div key={i} className="lz-cw-day" title={str(d['date'])}>
                <div className="lz-cw-dow">{i === 0 ? '今天' : DAY_ZH[dow] ?? dow.slice(0, 3)}</div>
                <DIcon size={18} strokeWidth={1.7} className="lz-cw-icon" />
                <div className="lz-cw-hi">{conv(d['high'])}</div>
                <div className="lz-cw-lo">{conv(d['low'])}</div>
                {(num(d['precipitation_chance']) ?? 0) > 0 && <div className="lz-cw-pop">{num(d['precipitation_chance'])}%</div>}
              </div>
            )
          })}
        </div>
      )}
      <div className="lz-cw-src">Weather data from Google</div>
    </div>
  )
}

/* ============================================================ Claude 图表 */

const CLAUDE_PALETTE = ['#c96442', '#5a8fd6', '#7d9e5b', '#d4a248', '#9a6fc4', '#4fa6a0', '#d06a8c', '#8a8578']

export function claudeChartOption(input: Obj): { option: Obj; title: string } {
  const style = str(input['style']) || 'bar'
  const x = isObj(input['x_axis']) ? input['x_axis'] : {}
  const y = isObj(input['y_axis']) ? input['y_axis'] : {}
  const cats = Array.isArray(x['data']) ? (x['data'] as unknown[]).map(str) : []
  const series = Array.isArray(input['series']) ? (input['series'] as unknown[]).filter(isObj) : []
  const title = str(input['title'])
  if (style === 'pie' || style === 'donut') {
    const s = series[0] ?? {}
    const vals = Array.isArray(s['values']) ? (s['values'] as unknown[]) : []
    return {
      title,
      option: {
        color: CLAUDE_PALETTE,
        tooltip: { trigger: 'item' },
        legend: { bottom: 0, icon: 'circle', itemWidth: 8, itemHeight: 8 },
        series: [{ type: 'pie', radius: style === 'donut' ? ['45%', '70%'] : '68%', data: vals.map((v, i) => ({ name: cats[i] ?? String(i + 1), value: num(v) ?? 0 })), label: { show: false } }]
      }
    }
  }
  const eType = style === 'line' || style === 'area' ? 'line' : style === 'scatter' ? 'scatter' : 'bar'
  const axisLabel = { color: '#8a8578' }
  return {
    title,
    option: {
      color: series.map((s, i) => str(s['color']) || CLAUDE_PALETTE[i % CLAUDE_PALETTE.length]!),
      grid: { left: 8, right: 16, top: str(y['title']) ? 40 : 24, bottom: series.length > 1 ? 36 : 8, containLabel: true },
      tooltip: { trigger: 'axis', axisPointer: { type: eType === 'bar' ? 'shadow' : 'line' } },
      ...(series.length > 1 ? { legend: { bottom: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10 } } : {}),
      xAxis: { type: 'category', data: cats, name: str(x['title']), nameLocation: 'middle', nameGap: 28, axisTick: { show: false }, axisLine: { lineStyle: { color: 'rgba(128,128,128,.35)' } }, axisLabel },
      yAxis: { type: 'value', name: str(y['title']), nameTextStyle: { color: '#8a8578', align: 'left' }, splitLine: { lineStyle: { color: 'rgba(128,128,128,.16)' } }, axisLabel },
      series: series.map((s) => ({
        type: eType,
        name: str(s['name']),
        data: (Array.isArray(s['values']) ? (s['values'] as unknown[]) : []).map((v) => num(v) ?? null),
        ...(eType === 'bar' ? { barMaxWidth: 28, itemStyle: { borderRadius: [3, 3, 0, 0] } } : {}),
        ...(eType === 'line' ? { smooth: false, symbolSize: 6, ...(style === 'area' ? { areaStyle: { opacity: 0.15 } } : {}) } : {})
      }))
    }
  }
}

function ClaudeChart({ input }: { input: Obj }) {
  const r = useMemo(() => claudeChartOption(input), [input])
  const [showData, setShowData] = useState(false)
  return (
    <div className="lz-wg-card lz-wg-chart is-claude">
      <div className="lz-wg-chart-head">
        <div className="lz-wg-chart-title lz-flex1">{r.title || '图表'}</div>
        <IconButton title={showData ? '查看图表' : '查看数据'} active={showData} onClick={() => setShowData((v) => !v)}>
          <Code size={14} />
        </IconButton>
      </div>
      {showData ? <CodeView code={JSON.stringify(input, null, 2)} lang="json" bare /> : <EChartView option={r.option} height={280} />}
    </div>
  )
}
