/**
 * Chrome 身份（品牌列表 / Client Hints 字符串）的纯函数，主进程与页面注入脚本共用。
 *
 * 品牌 GREASE 按 Chromium 源码（components/embedder_support/user_agent_utils.cc）的算法生成：
 *   以主版本号为种子，GREASE 品牌名 = "Not" + c[seed % 11] + "A" + c[(seed+1) % 11] + "Brand"，
 *   版本 = ["8","99","24"][seed % 3]，三个品牌的顺序取 6 种排列中的第 seed % 6 种。
 * 这样与同版本真实 Google Chrome 发出的 Sec-CH-UA 逐字一致（例：Chrome 120 →
 * "Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"；Chrome 114 → "Not.A/Brand";v="8" …）。
 */

export interface BrandVersion {
  brand: string
  version: string
}

const GREASE_CHARS = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'] as const
const GREASE_VERSIONS = ['8', '99', '24'] as const
const ORDERS: readonly (readonly [number, number, number])[] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0]
]

/** 版本字符串取主版本号（非法时返回 null） */
export function chromeMajor(version: string | undefined | null): number | null {
  const m = /^(\d+)(?:\.\d+)*$/.exec(String(version ?? '').trim())
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/** GREASE 品牌（名 + 主版本） */
export function greaseBrand(major: number): BrandVersion {
  const n = GREASE_CHARS.length
  return {
    brand: `Not${GREASE_CHARS[major % n]}A${GREASE_CHARS[(major + 1) % n]}Brand`,
    version: GREASE_VERSIONS[major % GREASE_VERSIONS.length]
  }
}

/**
 * 与真实 Google Chrome 一致的品牌列表。
 * full=false：低熵（主版本，navigator.userAgentData.brands / Sec-CH-UA）；
 * full=true：完整版本（getHighEntropyValues fullVersionList / Sec-CH-UA-Full-Version-List）。
 */
export function chromeBrands(fullVersion: string, full = false): BrandVersion[] {
  const major = chromeMajor(fullVersion) ?? 0
  const g = greaseBrand(major)
  const ver = full ? fullVersion : String(major)
  const grease: BrandVersion = { brand: g.brand, version: full ? `${g.version}.0.0.0` : g.version }
  const chromium: BrandVersion = { brand: 'Chromium', version: ver }
  const chrome: BrandVersion = { brand: 'Google Chrome', version: ver }
  const order = ORDERS[major % ORDERS.length]
  const out: BrandVersion[] = new Array(3)
  out[order[0]] = grease
  out[order[1]] = chromium
  out[order[2]] = chrome
  return out
}

/** 结构化头的品牌列表："A";v="1", "B";v="2" */
export function brandHeader(list: BrandVersion[]): string {
  return list.map((b) => `"${b.brand.replace(/["\\]/g, '')}";v="${b.version}"`).join(', ')
}

/** 品牌列表里是否有 Google Chrome（用于判断原生 userAgentData 是否已经一致） */
export function hasChromeBrand(list: ReadonlyArray<{ brand?: unknown }> | null | undefined): boolean {
  return Array.isArray(list) && list.some((b) => b && b.brand === 'Google Chrome')
}
