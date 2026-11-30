/**
 * 干净 Chrome UA：去掉 Electron/x、应用名/x 等非浏览器标记（纯逻辑，可单测）。
 */

const DEFAULT_CHROME_VERSION = '140.0.0.0'

/** 标准 Chrome UA 中允许出现的产品标记 */
const ALLOWED_PRODUCTS = new Set(['mozilla', 'applewebkit', 'chrome', 'safari', 'version', 'mobile'])

function osSegment(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'Windows NT 10.0; Win64; x64'
  if (platform === 'darwin') return 'Macintosh; Intel Mac OS X 10_15_7'
  return 'X11; Linux x86_64'
}

/** 把 UA 切成 token，括号整体算一个 token */
export function tokenizeUa(ua: string): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  for (const ch of ua) {
    if (ch === '(') depth++
    if (ch === ')') depth = Math.max(0, depth - 1)
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur)
      cur = ''
    } else cur += ch
  }
  if (cur) out.push(cur)
  return out
}

/**
 * 清洗 UA：只保留标准浏览器 token（Mozilla/AppleWebKit/Chrome/Safari 及括号注释），
 * 去掉 Electron/x、荔枝/x 之类的应用标记。缺 Chrome 版本时按当前平台生成标准 Chrome UA。
 */
export function cleanUserAgent(
  rawUa: string,
  chromeVersion: string | undefined = process.versions?.chrome,
  platform: NodeJS.Platform = process.platform
): string {
  const tokens = tokenizeUa(rawUa || '').filter((t) => {
    if (t.startsWith('(')) return true
    const slash = t.indexOf('/')
    const product = (slash >= 0 ? t.slice(0, slash) : t).toLowerCase()
    return ALLOWED_PRODUCTS.has(product)
  })
  // 与真实 Chrome 的 UA 精简策略一致：只暴露主版本号（Chrome/140.0.0.0）
  const cleaned = tokens
    .join(' ')
    .trim()
    .replace(/Chrome\/(\d+)(?:\.\d+)+/, 'Chrome/$1.0.0.0')
  if (/^Mozilla\/5\.0 /.test(cleaned) && /Chrome\/[\d.]+/.test(cleaned) && /Safari\/[\d.]+/.test(cleaned)) return cleaned
  const major = chromeVersion && /^\d+(\.\d+)*$/.test(chromeVersion) ? chromeVersion.split('.')[0] : DEFAULT_CHROME_VERSION.split('.')[0]
  return `Mozilla/5.0 (${osSegment(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

/** UA 是否已经干净（无 Electron / 非标准产品标记） */
export function isCleanUserAgent(ua: string): boolean {
  return cleanUserAgent(ua) === ua.trim() && !/Electron\//i.test(ua)
}
