/** Grok 适配器：NDJSON / WebSocket response.chunk → 引擎节点 */
import { GrokParser, isGrokGeneration } from '../../../main/inject/parsers/grok'
import type { PlatformAdapter } from '../decode'

export const grokAdapter: PlatformAdapter = {
  platform: 'grok',
  hosts: /(^|\.)grok\.com$/,
  classify: (method, url) => (isGrokGeneration(method, url) ? 'new' : null),
  createDecoder: (ctx) => new GrokParser(ctx)
}
