/** 图表：echarts（自适应宽度、深浅主题）；vega-lite 先尝试转换为 echarts，转换不了再进沙箱跑 vega-embed */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BarChart3, Code, Download } from 'lucide-react'
import type { LzBlock } from '@shared/types'
import { useBlocksEnv } from './context'
import { getEcharts } from './lib/engines'
import { useInView } from './lib/hooks'
import { downloadBlob } from './lib/platformApi'
import { sanitizeHtml } from './lib/sanitize'
import { vegaLiteToEcharts } from './lib/vegaToEcharts'
import { CopyButton, IconButton, Spinner } from './ui'
import { CodeView } from './CodeBlock'
import { ArtifactFrame } from './ArtifactBlock'

type EChartsInstance = ReturnType<typeof import('echarts').init>

/** 深度净化 option 中的字符串（tooltip formatter 等会以 HTML 插入） */
function cleanOption(v: unknown, depth = 0): unknown {
  if (depth > 40) return v
  if (typeof v === 'string') return v.includes('<') ? sanitizeHtml(v) : v
  if (Array.isArray(v)) return v.map((x) => cleanOption(x, depth + 1))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = cleanOption(x, depth + 1)
    return out
  }
  return v
}

function parseSpec(spec: unknown): unknown {
  if (typeof spec !== 'string') return spec
  try {
    return JSON.parse(spec)
  } catch {
    return null
  }
}

function chartHeight(opt: Record<string, unknown> | null): number {
  const h = opt && (opt as { height?: unknown }).height
  if (typeof h === 'number' && h > 120 && h < 1200) return h
  return 360
}

/** echarts 视图 */
export const EChartView = memo(function EChartView(props: { option: Record<string, unknown>; height?: number; onInstance?: (c: EChartsInstance | null) => void }) {
  const { dark } = useBlocksEnv()
  const [viewRef, inView] = useInView<HTMLDivElement>()
  const elRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<EChartsInstance | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const option = useMemo(() => cleanOption(props.option) as Record<string, unknown>, [props.option])
  const { onInstance } = props

  // 初始化 / 主题切换时重建
  useEffect(() => {
    if (!inView) return
    let disposed = false
    let ro: ResizeObserver | null = null
    getEcharts()
      .then((echarts) => {
        if (disposed || !elRef.current) return
        const chart = echarts.init(elRef.current, dark ? 'dark' : undefined, { renderer: 'canvas' })
        chartRef.current = chart
        onInstance?.(chart)
        setReady(true)
        ro = new ResizeObserver(() => chart.resize())
        ro.observe(elRef.current)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
    return () => {
      disposed = true
      ro?.disconnect()
      chartRef.current?.dispose()
      chartRef.current = null
      onInstance?.(null)
      setReady(false)
    }
  }, [inView, dark, onInstance])

  useEffect(() => {
    const chart = chartRef.current
    if (!chart || !ready) return
    try {
      chart.setOption({ backgroundColor: 'transparent', animationDuration: 600, ...option }, { notMerge: true })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [option, ready])

  const height = props.height ?? chartHeight(option)
  return (
    <div ref={viewRef} className="lz-echart-wrap">
      <div ref={elRef} className="lz-echart" style={{ height }} />
      {!ready && !error && (
        <div className="lz-echart-loading">
          <Spinner /> 正在加载图表…
        </div>
      )}
      {error && <div className="lz-chart-error">图表渲染失败：{error}</div>}
    </div>
  )
})

export const ChartBlock = memo(function ChartBlock({ block }: { block: Extract<LzBlock, { kind: 'chart' }>; streaming?: boolean }) {
  const [showSource, setShowSource] = useState(false)
  const chartRef = useRef<EChartsInstance | null>(null)
  const spec = useMemo(() => parseSpec(block.spec), [block.spec])
  const echartsOption = useMemo<Record<string, unknown> | null>(() => {
    if (!spec || typeof spec !== 'object') return null
    if (block.engine === 'echarts') return spec as Record<string, unknown>
    return vegaLiteToEcharts(spec)
  }, [spec, block.engine])
  const json = useMemo(() => JSON.stringify(spec ?? block.spec, null, 2), [spec, block.spec])
  const title = block.title
  const onInstance = useCallback((c: EChartsInstance | null) => {
    chartRef.current = c
  }, [])

  const downloadPng = () => {
    const c = chartRef.current
    if (!c) return
    const url = c.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' })
    void fetch(url)
      .then((r) => r.blob())
      .then((b) => downloadBlob(b, `${block.title || 'chart'}.png`))
  }

  return (
    <div className="lz-chart">
      <div className="lz-chart-head">
        <BarChart3 size={15} />
        <span className="lz-chart-title">{title || (block.engine === 'echarts' ? '图表' : 'Vega-Lite 图表')}</span>
        <span className="lz-flex1" />
        <IconButton title={showSource ? '查看图表' : '查看数据'} active={showSource} onClick={() => setShowSource((v) => !v)}>
          <Code size={14} />
        </IconButton>
        {echartsOption && (
          <IconButton title="下载 PNG" onClick={downloadPng}>
            <Download size={14} />
          </IconButton>
        )}
        <CopyButton getText={() => json} title="复制配置" />
      </div>
      {showSource ? (
        <CodeView code={json} lang="json" bare />
      ) : spec === null ? (
        <div className="lz-chart-error">图表配置不是有效的 JSON</div>
      ) : echartsOption ? (
        <EChartView option={echartsOption} onInstance={onInstance} />
      ) : (
        <ArtifactFrame type="vega-lite" source={json} allowNetwork title={block.title} initialHeight={360} />
      )}
    </div>
  )
})
