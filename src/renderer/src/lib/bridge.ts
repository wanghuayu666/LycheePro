import type { LizhiApi } from '@shared/api'

/** window.lizhi；在普通浏览器里预览时为 null */
export function lz(): LizhiApi | null {
  return typeof window !== 'undefined' && window.lizhi ? window.lizhi : null
}

/** 必须有桌面端时使用 */
export function lzx(): LizhiApi {
  const api = lz()
  if (!api) throw new Error('需要在荔枝Pro桌面端中使用')
  return api
}
