/**
 * 与宿主（preload 暴露的 window.lizhi）以及浏览器能力打交道的小工具。
 * window.lizhi 不存在时（如浏览器里调试画廊页）自动降级。
 */
import type { LizhiApi } from '@shared/api'

type AppApiExt = LizhiApi['app'] & {
  /** 可选扩展：把一段 HTML 写入临时文件并用系统浏览器打开（shell 模块实现后自动启用） */
  openHtml?: (html: string, name?: string) => Promise<void>
}

export function lizhiApi(): (Omit<LizhiApi, 'app'> & { app: AppApiExt }) | undefined {
  return (window as unknown as { lizhi?: Omit<LizhiApi, 'app'> & { app: AppApiExt } }).lizhi
}

/** 外部打开链接 */
export function openExternal(url: string): void {
  const api = lizhiApi()
  if (api) void api.app.openExternal(url).catch(() => undefined)
  else window.open(url, '_blank', 'noopener')
}

/** 用浏览器打开一段完整 HTML */
export async function openHtmlInBrowser(html: string, name = 'artifact.html'): Promise<void> {
  const api = lizhiApi()
  if (api?.app.openHtml) {
    await api.app.openHtml(html, name)
    return
  }
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  window.open(url, '_blank')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** 触发浏览器下载（Blob） */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function downloadText(text: string, filename: string, mime = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([text], { type: mime }), filename)
}

/**
 * 保存资源：lizhi-asset:// 交给主进程（另存为对话框），其它 URL 走浏览器下载。
 * 返回保存后的路径（主进程返回）或 null。
 */
export async function saveAsset(url: string, filename?: string): Promise<string | null> {
  const api = lizhiApi()
  if (api && url.startsWith('lizhi-asset:')) return api.app.saveAsset(url)
  try {
    const res = await fetch(url)
    const blob = await res.blob()
    downloadBlob(blob, filename || guessName(url, blob.type))
  } catch {
    const a = document.createElement('a')
    a.href = url
    a.download = filename || ''
    a.click()
  }
  return null
}

/** 打开资源：lizhi-asset:// 先让主进程落盘再在访达中显示；网页链接外部打开 */
export async function openAsset(url: string): Promise<void> {
  const api = lizhiApi()
  if (/^https?:/i.test(url)) {
    openExternal(url)
    return
  }
  if (api && url.startsWith('lizhi-asset:')) {
    // 约定：openExternal 遇到 lizhi-asset:// 时由主进程映射为本地缓存文件并用默认程序打开
    await api.app.openExternal(url)
    return
  }
  window.open(url, '_blank')
}

export function guessName(url: string, mime?: string): string {
  try {
    const u = new URL(url)
    const last = decodeURIComponent(u.pathname.split('/').pop() || '')
    if (last && /\.\w{1,6}$/.test(last)) return last
  } catch {
    /* data: 等 */
  }
  const ext = mimeToExt(mime || (url.startsWith('data:') ? url.slice(5, url.indexOf(';')) : ''))
  return `lizhi-${Date.now()}${ext ? '.' + ext : ''}`
}

export function mimeToExt(mime: string): string {
  const m = mime.toLowerCase()
  const map: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/webm': 'weba', 'audio/mp4': 'm4a',
    'application/pdf': 'pdf', 'application/zip': 'zip', 'text/plain': 'txt', 'text/csv': 'csv', 'text/html': 'html', 'application/json': 'json',
    'text/markdown': 'md'
  }
  return map[m] || m.split('/')[1]?.replace(/[^a-z0-9]/g, '').slice(0, 5) || ''
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  }
}

/** 复制图片到剪贴板（统一转成 PNG） */
export async function copyImage(url: string): Promise<boolean> {
  try {
    const res = await fetch(url)
    let blob = await res.blob()
    if (blob.type !== 'image/png') {
      const img = await loadImage(url)
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth || 1024
      canvas.height = img.naturalHeight || 1024
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
      blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob 失败'))), 'image/png'))
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = url
  })
}

export function formatBytes(n?: number): string {
  if (n === undefined || n === null || !Number.isFinite(n)) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** 站点名（用于来源卡片） */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
