/**
 * 沙盒组件（widget app）渲染用的纯函数：文档预处理、iframe 高度消息识别、中性外壳。
 */

/** 文档没有 <base> 时补上原 iframe 的地址，相对路径按原网页组件的位置解析 */
export function prepareAppHtml(html: string, frameUrl?: string): string {
  if (!frameUrl || !/^https:\/\//i.test(frameUrl) || /<base[\s>]/i.test(html)) return html
  const tag = `<base href="${frameUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`)
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${tag}</head>`)
  return `${tag}${html}`
}

const toPx = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*(px)?\s*$/.test(v)) return parseFloat(v)
  return null
}

/**
 * 组件自己发给父页面的高度消息（各家格式不同，尽量识别）：
 *   { height } / { type: 'resize' | 'height' | …, value | height } / { payload | data | args: { height } }
 * 不是高度消息返回 null。
 */
export function frameHeightFromMessage(data: unknown): number | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const d = data as Record<string, unknown>
  if ('__lzSandbox' in d) return null
  const direct = toPx(d['height'])
  if (direct !== null) return direct
  const type = typeof d['type'] === 'string' ? d['type'] : typeof d['event'] === 'string' ? d['event'] : ''
  if (/resize|height/i.test(type)) {
    const v = toPx(d['value']) ?? toPx(d['size'])
    if (v !== null) return v
  }
  for (const k of ['payload', 'data', 'args', 'detail']) {
    const x = d[k]
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      const h = toPx((x as Record<string, unknown>)['height'])
      if (h !== null) return h
    }
  }
  return null
}

export const APP_MIN_H = 48
export const APP_MAX_H = 2400
export function clampAppHeight(h: number): number {
  return Math.round(Math.min(APP_MAX_H, Math.max(APP_MIN_H, h)))
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 拿不到原网页外壳时的中性卡片（标题行 + 组件位置） */
export function neutralShellHtml(title: string): string {
  return `<div class="lz-app-card">${title ? `<div class="lz-app-head"><span class="lz-app-title">${esc(title)}</span></div>` : ''}<div class="lz-app-body"><slot name="lz-app"></slot></div></div>`
}

export const NEUTRAL_SHELL_CSS = `
:host { display: block; max-width: 100%; }
.lz-app-card { border: 1px solid var(--lz-border); border-radius: 16px; background: var(--lz-surface); overflow: hidden; }
.lz-app-head { display: flex; align-items: center; min-height: 44px; padding: 0 16px; border-bottom: 1px solid var(--lz-border); }
.lz-app-title { font-size: 14px; font-weight: 500; color: var(--lz-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lz-app-body { position: relative; }
::slotted(*) { display: block; width: 100%; }
`
