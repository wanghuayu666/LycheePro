import { describe, expect, it } from 'vitest'
import { tableToCsv, tableToMarkdown } from '../lib/table'
import { vegaLiteToEcharts } from '../lib/vegaToEcharts'

describe('表格导出', () => {
  const rows = [['名称', '说明'], ['a,b', '他说"好"'], ['x|y', '换\n行']]
  it('CSV 转义', () => {
    expect(tableToCsv(rows)).toBe('名称,说明\n"a,b","他说""好"""\nx|y,"换\n行"')
  })
  it('Markdown 转义与对齐', () => {
    expect(tableToMarkdown(rows, ['left', 'right'])).toBe('| 名称 | 说明 |\n| :--- | ---: |\n| a,b | 他说"好" |\n| x\\|y | 换<br>行 |')
  })
})

describe('vega-lite → echarts', () => {
  it('分组折线', () => {
    const opt = vegaLiteToEcharts({
      data: { values: [{ m: '1', s: 'A', v: 1 }, { m: '2', s: 'A', v: 2 }, { m: '1', s: 'B', v: 3 }] },
      mark: 'line',
      encoding: { x: { field: 'm', type: 'ordinal' }, y: { field: 'v', type: 'quantitative' }, color: { field: 's' } }
    }) as { series: { name: string; data: (number | null)[] }[]; xAxis: { data: string[] } }
    expect(opt.xAxis.data).toEqual(['1', '2'])
    expect(opt.series.map((s) => s.name)).toEqual(['A', 'B'])
    expect(opt.series[1].data).toEqual([3, null])
  })
  it('饼图（arc）', () => {
    const opt = vegaLiteToEcharts({ data: { values: [{ k: 'a', n: 2 }, { k: 'b', n: 3 }] }, mark: { type: 'arc' }, encoding: { theta: { field: 'n' }, color: { field: 'k' } } }) as {
      series: { type: string; data: { name: string; value: number }[] }[]
    }
    expect(opt.series[0].type).toBe('pie')
    expect(opt.series[0].data).toEqual([{ name: 'a', value: 2 }, { name: 'b', value: 3 }])
  })
  it('不支持的 spec 返回 null', () => {
    expect(vegaLiteToEcharts({ data: { url: 'x.csv' }, mark: 'bar' })).toBeNull()
    expect(vegaLiteToEcharts({ layer: [], data: { values: [] } })).toBeNull()
  })
})
