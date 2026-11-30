/** DeepSeek 适配器：SSE JSON patch（p/o/v）→ 引擎节点 */
import { DeepSeekParser, isDeepSeekGeneration } from '../../../main/inject/parsers/deepseek'
import type { PlatformAdapter } from '../decode'

export const deepseekAdapter: PlatformAdapter = {
  platform: 'deepseek',
  hosts: /(^|\.)chat\.deepseek\.com$/,
  classify: (method, url) => isDeepSeekGeneration(method, url),
  createDecoder: (ctx) => new DeepSeekParser(ctx)
}
