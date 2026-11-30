import { describe, expect, it } from 'vitest'
import { cleanUserAgent, isCleanUserAgent, tokenizeUa } from './userAgent'

const ELECTRON_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) lizhi/0.1.0 Chrome/140.0.7339.133 Electron/38.1.0 Safari/537.36'

describe('cleanUserAgent', () => {
  it('去掉 Electron 与应用名，精简 Chrome 版本', () => {
    expect(cleanUserAgent(ELECTRON_UA)).toBe(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
    )
  })
  it('中文应用名也能去掉', () => {
    const ua = ELECTRON_UA.replace('lizhi/0.1.0', '荔枝/0.1.0')
    expect(cleanUserAgent(ua)).not.toContain('荔枝')
  })
  it('已干净的 UA 不变', () => {
    const clean = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'
    expect(cleanUserAgent(clean)).toBe(clean)
    expect(isCleanUserAgent(clean)).toBe(true)
    expect(isCleanUserAgent(ELECTRON_UA)).toBe(false)
  })
  it('空 / 异常 UA 按平台生成标准 Chrome UA', () => {
    expect(cleanUserAgent('', '141.0.1.2', 'win32')).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
    )
    expect(cleanUserAgent('Electron/38', 'bad', 'linux')).toMatch(/^Mozilla\/5\.0 \(X11; Linux x86_64\).*Chrome\/\d+\.0\.0\.0 Safari\/537\.36$/)
  })
  it('括号整体为一个 token', () => {
    expect(tokenizeUa('A/1 (x; y z) B/2')).toEqual(['A/1', '(x; y z)', 'B/2'])
  })
})
