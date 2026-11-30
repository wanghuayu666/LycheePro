/** 荔枝Pro统一外观下的主题选择（代码高亮 / mermaid）与思考条标题 */
import type { CodeTheme, MermaidTheme } from './engines'

export function codeTheme(dark: boolean): CodeTheme {
  return dark ? 'github-dark' : 'github-light'
}

export function mermaidTheme(dark: boolean): MermaidTheme {
  return dark ? 'dark' : 'default'
}

/** 思考条标题：「思考中 Ns · N 字」/「已思考 Ns · N 字」 */
export function thinkingLabel(o: { seconds?: number; chars: number; streaming: boolean }): string {
  const sec = o.seconds !== undefined && o.seconds > 0 ? Math.max(1, Math.round(o.seconds)) : undefined
  if (o.streaming) return `思考中${sec ? ` ${sec}s` : ''} · ${o.chars} 字`
  return `已思考${sec ? ` ${sec}s` : ''} · ${o.chars} 字`
}
