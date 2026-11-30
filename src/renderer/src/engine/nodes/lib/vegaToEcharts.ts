/**
 * 轻量 vega-lite → echarts 转换：覆盖最常见的单视图图表
 * （bar / line / area / point / arc，x/y/color/theta 编码，内联 data.values）。
 * 不支持的 spec 返回 null，由调用方退回沙箱 vega-embed。
 */

type Row = Record<string, unknown>
interface Enc {
  field?: string
  type?: string
  title?: string
  aggregate?: string
  stack?: unknown
}

const markType = (m: unknown): string => (typeof m === 'string' ? m : m && typeof m === 'object' ? String((m as { type?: string }).type ?? '') : '')

function aggregate(rows: Row[], field: string | undefined, agg: string | undefined): number {
  const nums = rows.map((r) => (field ? Number(r[field]) : 1)).filter((n) => Number.isFinite(n))
  switch (agg) {
    case 'count':
      return rows.length
    case 'mean':
    case 'average':
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0
    case 'max':
      return nums.length ? Math.max(...nums) : 0
    case 'min':
      return nums.length ? Math.min(...nums) : 0
    default:
      return nums.reduce((a, b) => a + b, 0)
  }
}

export function vegaLiteToEcharts(specIn: unknown): Record<string, unknown> | null {
  let spec = specIn
  if (typeof spec === 'string') {
    try {
      spec = JSON.parse(spec)
    } catch {
      return null
    }
  }
  if (!spec || typeof spec !== 'object') return null
  const s = spec as Record<string, unknown>
  if (s.layer || s.facet || s.hconcat || s.vconcat || s.concat || s.repeat || s.transform) return null
  const data = s.data as { values?: Row[] } | undefined
  const values = data?.values
  if (!Array.isArray(values)) return null
  const mark = markType(s.mark)
  const enc = (s.encoding ?? {}) as Record<string, Enc | undefined>
  const title = typeof s.title === 'string' ? s.title : (s.title as { text?: string } | undefined)?.text

  if (mark === 'arc') {
    const theta = enc.theta
    const color = enc.color
    if (!color?.field) return null
    const groups = new Map<string, Row[]>()
    for (const r of values) {
      const k = String(r[color.field] ?? '')
      groups.set(k, [...(groups.get(k) ?? []), r])
    }
    return {
      title: title ? { text: title, left: 'center' } : undefined,
      tooltip: { trigger: 'item' },
      legend: { bottom: 0 },
      series: [
        {
          type: 'pie',
          radius: (s.mark as { innerRadius?: number })?.innerRadius ? ['40%', '70%'] : '65%',
          data: [...groups.entries()].map(([name, rows]) => ({ name, value: aggregate(rows, theta?.field, theta?.aggregate) }))
        }
      ]
    }
  }

  const typeMap: Record<string, string> = { bar: 'bar', line: 'line', area: 'line', point: 'scatter', circle: 'scatter', square: 'scatter', tick: 'scatter' }
  const etype = typeMap[mark]
  if (!etype) return null
  const x = enc.x
  const y = enc.y
  if (!x?.field && !x?.aggregate) return null
  if (!y?.field && !y?.aggregate) return null
  const horizontal = mark === 'bar' && y?.type !== 'quantitative' && x?.type === 'quantitative'
  const cat = horizontal ? y! : x!
  const val = horizontal ? x! : y!
  const catIsValue = cat.type === 'quantitative' && etype === 'scatter'
  const colorField = enc.color?.field
  const cats: string[] = []
  for (const r of values) {
    const k = String(r[cat.field ?? ''] ?? '')
    if (!cats.includes(k)) cats.push(k)
  }
  if (cat.type === 'temporal') cats.sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
  const seriesKeys: string[] = []
  if (colorField) for (const r of values) {
    const k = String(r[colorField] ?? '')
    if (!seriesKeys.includes(k)) seriesKeys.push(k)
  }
  const keys = colorField ? seriesKeys : ['']
  const stacked = mark === 'bar' && colorField && (val.stack === undefined || val.stack === true || val.stack === 'zero')
  const series = keys.map((key) => {
    const rows = colorField ? values.filter((r) => String(r[colorField] ?? '') === key) : values
    const data = catIsValue
      ? rows.map((r) => [Number(r[cat.field ?? '']), Number(r[val.field ?? ''])])
      : cats.map((c) => {
          const rs = rows.filter((r) => String(r[cat.field ?? ''] ?? '') === c)
          return rs.length ? aggregate(rs, val.field, val.aggregate) : null
        })
    return {
      name: key || val.title || val.field || '',
      type: etype,
      data,
      ...(mark === 'area' ? { areaStyle: {} } : {}),
      ...(stacked ? { stack: 'total' } : {}),
      ...(etype === 'line' ? { smooth: false, showSymbol: values.length <= 40 } : {})
    }
  })
  const catAxis = { type: catIsValue ? 'value' : 'category', data: catIsValue ? undefined : cats, name: cat.title }
  const valAxis = { type: 'value', name: val.title ?? val.field }
  return {
    title: title ? { text: title, left: 'center' } : undefined,
    tooltip: { trigger: etype === 'scatter' ? 'item' : 'axis' },
    legend: colorField ? { bottom: 0 } : undefined,
    grid: { left: 48, right: 24, top: title ? 48 : 24, bottom: colorField ? 48 : 32, containLabel: true },
    xAxis: horizontal ? valAxis : catAxis,
    yAxis: horizontal ? catAxis : valAxis,
    series
  }
}
