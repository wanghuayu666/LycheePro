/// <reference lib="dom" />
/**
 * navigator.userAgentData 兜底（FIXPLAN #36 ①）。
 * 正常情况下主进程用 DevTools 协议 userAgentMetadata 让浏览器原生给出含 Google Chrome 的品牌列表，这里什么都不做；
 * 只有原生品牌里没有 Google Chrome（CDP 没生效）时，才在注入最前面改写 NavigatorUAData.prototype 上的原生 getter / 方法
 * （stealth：Proxy 包原生函数，描述符与 toString 不变），品牌按 Chromium 的 GREASE 算法生成，与请求头一致。
 */
import { chromeBrands, hasChromeBrand, type BrandVersion } from '../../../shared/chromeIdentity'
import { stealth } from './stealth'

type UaData = { brands?: BrandVersion[] }

export function ensureUaData(): void {
  const nav = navigator as Navigator & { userAgentData?: UaData }
  const ua = nav.userAgentData
  if (!ua || hasChromeBrand(ua.brands)) return
  const fromUa = /Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]
  const major = ua.brands?.find((b) => b.brand === 'Chromium')?.version || fromUa
  if (!major) return
  const proto = Object.getPrototypeOf(ua) as object | null
  if (!proto) return
  const st = stealth()
  const low = (): BrandVersion[] => chromeBrands(major, false)
  st.hookGetter(proto, 'brands', () => low())
  st.hookMethod(proto, 'toJSON', (orig, self, args) => {
    const v = Reflect.apply(orig, self, args) as Record<string, unknown>
    return v && typeof v === 'object' ? { ...v, brands: low() } : v
  })
  st.hookMethod(proto, 'getHighEntropyValues', (orig, self, args) => {
    const p = Reflect.apply(orig, self, args) as Promise<Record<string, unknown>>
    return p.then((v) => {
      if (!v || typeof v !== 'object') return v
      const out: Record<string, unknown> = { ...v }
      if (Array.isArray(v['brands'])) out['brands'] = low()
      if (Array.isArray(v['fullVersionList'])) {
        const list = v['fullVersionList'] as BrandVersion[]
        const full = list.find((b) => b.brand === 'Chromium')?.version || (typeof v['uaFullVersion'] === 'string' ? (v['uaFullVersion'] as string) : `${major}.0.0.0`)
        out['fullVersionList'] = chromeBrands(full, true)
      }
      return out
    })
  })
}
