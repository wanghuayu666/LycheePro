import { describe, expect, it } from 'vitest'
import { GrokParser, GROK_QUOTA_DETAIL, GROK_QUOTA_TITLE, grokQuotaCard, grokRetryAt, isGrokQuotaError } from '../grok'
import { kinds, md, replay } from './helpers'
import type { LzBlock } from '@shared/types'

const CID = '11111111-2222-3333-4444-555555555555'
const URL_NEW = 'https://grok.com/rest/app-chat/conversations/new'
const line = (o: object): string => JSON.stringify(o) + '\n'
const err = (bs: LzBlock[]): Extract<LzBlock, { kind: 'error' }> | undefined => bs.find((b): b is Extract<LzBlock, { kind: 'error' }> => b.kind === 'error')

describe('Grok 限额（构造样例）', () => {
  it('流里 RESOURCE_EXHAUSTED（code 8）：画成原网页的限额提示卡，并上报限额', () => {
    const p = new GrokParser({ url: URL_NEW, prefix: 'k' })
    const stream = line({ result: { conversation: { conversationId: CID } } }) + line({ error: { code: 8, message: 'Too many requests', details: [] } })
    const r = replay(p, stream, { chunk: 9 })
    expect(kinds(r.blocks)).toEqual(['error'])
    const e = err(r.blocks)!
    expect(e.notice).toBe('quota')
    expect(e.title).toBe(GROK_QUOTA_TITLE)
    expect(e.detail).toBe(GROK_QUOTA_DETAIL)
    expect(e.link?.label).toBe('升级')
    // 原始错误文字保留在 message 里（复制 / 悬停可见）
    expect(e.message).toContain('Too many requests')
    expect(p.info.quota?.text).toBe('Too many requests')
  })

  it('WebSocket 收尾带原因字段（incomplete_details / waitTimeSeconds）：认作限额，带恢复时间', () => {
    const p = new GrokParser({ url: URL_NEW, prefix: 'k' })
    const before = Date.now()
    const stream = line({ error: { message: 'Grok 生成失败（incomplete）', status: 'incomplete', incomplete_details: { reason: 'usage_limit_exceeded' }, waitTimeSeconds: 3600 } })
    const r = replay(p, stream)
    const e = err(r.blocks)!
    expect(e.notice).toBe('quota')
    expect(p.info.quota?.until).toBeGreaterThanOrEqual(before + 3600_000)
    expect(e.until).toBe(p.info.quota?.until)
  })

  it('中文限额文字（免费版限额已达上限）直接认出', () => {
    expect(isGrokQuotaError({ message: '免费版限额已达上限' })).toBe(true)
    expect(isGrokQuotaError({ message: 'You have reached your free limit' })).toBe(true)
    expect(isGrokQuotaError({ code: 429, message: 'x' })).toBe(true)
  })

  it('只有 incomplete、没有任何原因：不算限额（交给页面提示卡判定），仍显示错误', () => {
    const p = new GrokParser({ url: URL_NEW, prefix: 'k' })
    const r = replay(p, line({ error: { message: 'Grok 生成失败（incomplete）' } }))
    expect(p.info.quota).toBeUndefined()
    const e = err(r.blocks)!
    expect(e.notice).toBeUndefined()
    expect(e.message).toBe('Grok 生成失败（incomplete）')
  })

  it('限额时即使流里先有思考 token，也只出提示卡，不把任何文字当正文', () => {
    const p = new GrokParser({ url: URL_NEW, prefix: 'k' })
    const stream = line({ result: { response: { token: '想一想', isThinking: true, responseId: 'r1' } } }) + line({ error: { code: 8, message: 'rate limit' } })
    const r = replay(p, stream)
    expect(kinds(r.blocks)).toEqual(['thinking', 'error'])
    expect(md(r.blocks)).toBe('')
  })

  it('恢复时间：秒数 / 时间戳字段', () => {
    expect(grokRetryAt({ retryAfterSeconds: 60 }, 1000)).toBe(61_000)
    expect(grokRetryAt({ resetAt: 2_000_000_000 }, 1000)).toBe(2_000_000_000_000)
    expect(grokRetryAt({ message: 'x' }, 1000)).toBeUndefined()
  })

  it('提示卡：原始文字就是标准标题时不重复附加', () => {
    expect(grokQuotaCard(GROK_QUOTA_TITLE).message).toBe(`${GROK_QUOTA_TITLE}：${GROK_QUOTA_DETAIL}`)
  })
})
