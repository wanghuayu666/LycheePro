import type { LzBlock, LzDelta } from '@shared/types'
import { applyDeltas } from '../../../capture/apply'
import type { StreamParser } from '../common'

/** 把整段流切成随机大小的块喂给解析器，同时用 applyDeltas 回放增量，返回回放结果与全部增量 */
export function replay(parser: StreamParser, text: string, opts: { chunk?: number; seed?: number } = {}): { blocks: LzBlock[]; deltas: LzDelta[] } {
  let seed = opts.seed ?? 7
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const blocks: LzBlock[] = []
  const all: LzDelta[] = []
  let i = 0
  while (i < text.length) {
    const n = opts.chunk ?? 1 + Math.floor(rnd() * 300)
    parser.feed(text.slice(i, i + n))
    i += n
    const d = parser.sink.drain()
    all.push(...d)
    applyDeltas(blocks, d)
  }
  parser.end()
  const d = parser.sink.drain()
  all.push(...d)
  applyDeltas(blocks, d)
  return { blocks, deltas: all }
}

export const kinds = (bs: LzBlock[]): string[] => bs.map((b) => b.kind)
export const md = (bs: LzBlock[]): string =>
  bs
    .filter((b): b is Extract<LzBlock, { kind: 'markdown' }> => b.kind === 'markdown')
    .map((b) => b.text)
    .join('\n')
