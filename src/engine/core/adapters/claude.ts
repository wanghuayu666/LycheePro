/** Claude 适配器：SSE content_block_* 事件 → 引擎节点 */
import { ClaudeParser, isClaudeGeneration } from '../../../main/inject/parsers/claude'
import type { PlatformAdapter } from '../decode'

export const claudeAdapter: PlatformAdapter = {
  platform: 'claude',
  hosts: /(^|\.)claude\.ai$/,
  classify: (method, url) => (isClaudeGeneration(method, url) ? 'new' : null),
  createDecoder: (ctx) => new ClaudeParser(ctx)
}
