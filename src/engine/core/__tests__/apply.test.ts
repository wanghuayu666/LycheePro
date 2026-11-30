import { describe, expect, it } from 'vitest'
import { appendText, applyDeltas, applyFinal, textKeyOf } from '../apply'
import type { EngineNode } from '../types'

describe('引擎增量应用（主进程 / 渲染进程同一份）', () => {
  it('append 作用于主文本字段；节点对象不被修改（替换为新对象）', () => {
    const md: EngineNode = { kind: 'markdown', id: 'a', text: 'he' }
    const blocks: EngineNode[] = [md, { kind: 'diagram', id: 'd', engine: 'mermaid', source: 'graph' }, { kind: 'error', id: 'e', message: '额度' }]
    const r = applyDeltas(blocks, [
      { op: 'append', id: 'a', text: 'llo' },
      { op: 'append', id: 'd', text: ' TD' },
      { op: 'append', id: 'e', text: '用完' }
    ])
    expect(r.blocks).toBe(blocks)
    expect(blocks[0]).toEqual({ kind: 'markdown', id: 'a', text: 'hello' })
    expect(md).toEqual({ kind: 'markdown', id: 'a', text: 'he' })
    expect(blocks[1]).toMatchObject({ source: 'graph TD' })
    expect(blocks[2]).toMatchObject({ message: '额度用完' })
    expect(r.content).toBe(true)
  })

  it('append 到不存在的节点：新建 markdown；没有文本字段的节点忽略追加', () => {
    const blocks: EngineNode[] = []
    applyDeltas(blocks, [{ op: 'append', id: 'n', text: '你好' }])
    expect(blocks).toEqual([{ kind: 'markdown', id: 'n', text: '你好' }])
    const img: EngineNode = { kind: 'image', id: 'i', asset: { url: '', mime: 'image/png' } }
    expect(appendText(img, 'x')).toBe(img)
    expect(textKeyOf('image')).toBeNull()
  })

  it('upsert 保留已下载好的资源（解码端不知道下载结果）', () => {
    const blocks: EngineNode[] = [{ kind: 'image', id: 'i', asset: { url: 'lizhi-asset://a.png', mime: 'image/png', state: 'ready', sourceId: 's1' } }]
    applyDeltas(blocks, [{ op: 'upsert', block: { kind: 'image', id: 'i', alt: '图', asset: { url: '', mime: 'image/png', state: 'pending', sourceId: 's1' } } }])
    expect(blocks[0]).toMatchObject({ alt: '图', asset: { url: 'lizhi-asset://a.png', state: 'ready' } })
  })

  it('meta：模型、原网页地址、首字标记', () => {
    const r = applyDeltas([], [{ op: 'meta', model: 'm', nativeUrl: 'https://x/c/1', firstToken: true }])
    expect(r).toMatchObject({ model: 'm', nativeUrl: 'https://x/c/1', firstToken: true, content: false })
  })

  it('定稿：按最终序列重排，旧节点保序补回，remove 的去掉', () => {
    const blocks: EngineNode[] = [
      { kind: 'markdown', id: 'a', text: 'A' },
      { kind: 'tool', id: 't', name: 'x' },
      { kind: 'markdown', id: 'b', text: 'B' }
    ]
    applyFinal(blocks, [
      { op: 'upsert', block: { kind: 'markdown', id: 'b', text: 'B!' } },
      { op: 'upsert', block: { kind: 'markdown', id: 'a', text: 'A!' } },
      { op: 'remove', id: 't' }
    ])
    expect(blocks.map((b) => b.id)).toEqual(['b', 'a'])
  })
})
