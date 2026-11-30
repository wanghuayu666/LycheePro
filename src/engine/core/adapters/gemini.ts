/** Gemini 适配器：StreamGenerate / processSession 长连接帧 → 引擎节点（组件占位 → widget） */
import { GeminiParser, isGeminiGeneration } from '../../../main/inject/parsers/gemini'
import type { PlatformAdapter } from '../decode'

export const geminiAdapter: PlatformAdapter = {
  platform: 'gemini',
  hosts: /(^|\.)gemini\.google\.com$/,
  classify: (method, url) => (isGeminiGeneration(method, url) ? 'new' : null),
  createDecoder: (ctx) => new GeminiParser(ctx)
}
