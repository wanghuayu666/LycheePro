/** ChatGPT 适配器：SSE / WebSocket delta 编码（JSON patch）→ 引擎节点 */
import { ChatGptParser, isChatGptGeneration } from '../../../main/inject/parsers/chatgpt'
import type { PlatformAdapter } from '../decode'

export const chatgptAdapter: PlatformAdapter = {
  platform: 'chatgpt',
  hosts: /(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/,
  classify: (method, url) => isChatGptGeneration(method, url),
  createDecoder: (ctx) => new ChatGptParser(ctx)
}
