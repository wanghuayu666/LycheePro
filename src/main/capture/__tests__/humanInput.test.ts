import { describe, expect, it } from 'vitest'
import { clipboardRestorable, humanClick, humanType, humanWheel, type ClipboardSnapshot, type InputDriver } from '../humanInput'

type Ev = { k: string; v: unknown }

function fake(opts: { cdp?: boolean; clipFormats?: string[] } = {}) {
  const log: Ev[] = []
  let clip = 'USER-CLIP'
  const d: InputDriver = {
    insertText: async (t) => void log.push({ k: 'insert', v: t }),
    sendInput: (ev) => void log.push({ k: 'input', v: ev }),
    isDestroyed: () => false,
    sleep: async (ms) => void log.push({ k: 'sleep', v: ms })
  }
  if (opts.cdp !== false) d.cdp = async (method, params) => void log.push({ k: method, v: params })
  d.clipboard = {
    save: async (): Promise<ClipboardSnapshot> => {
      log.push({ k: 'clip.save', v: clip })
      return { formats: opts.clipFormats ?? ['text/plain'], items: clip }
    },
    writeText: async (t) => {
      clip = t
      log.push({ k: 'clip.write', v: t.length })
    },
    restore: async (s) => {
      clip = s.items as string
      log.push({ k: 'clip.restore', v: clip })
    }
  }
  return { d, log, clip: () => clip }
}

const keyEvents = (log: Ev[]) => log.filter((e) => e.k === 'Input.dispatchKeyEvent').map((e) => e.v as Record<string, unknown>)

describe('拟人输入执行', () => {
  it('短英文：每个字符一次可信 keyDown（带文字）+ keyUp，大写带 Shift', async () => {
    const { d, log } = fake()
    const r = await humanType(d, 'Hi', { rand: () => 0.5 })
    expect(r.mode).toBe('type')
    expect(r.keys).toBe(2)
    const ks = keyEvents(log)
    expect(ks.map((k) => `${k['type']}:${k['key']}`)).toEqual(['rawKeyDown:Shift', 'keyDown:H', 'keyUp:H', 'keyUp:Shift', 'keyDown:i', 'keyUp:i'])
    expect(ks[1]).toMatchObject({ text: 'H', code: 'KeyH', modifiers: 8 })
    expect(log.some((e) => e.k === 'insert')).toBe(false)
  })

  it('无调试协议：退回 insertText', async () => {
    const { d, log } = fake({ cdp: false })
    const r = await humanType(d, 'ok', { rand: () => 0.5 })
    expect(r.keys).toBe(0)
    expect(log.filter((e) => e.k === 'insert').map((e) => e.v).join('')).toBe('ok')
  })

  it('长消息：剪贴板 + 可信 Meta+V（paste 命令），用后还原用户剪贴板', async () => {
    const f = fake()
    const text = '天气说明。'.repeat(100)
    const r = await humanType(f.d, text)
    expect(r.mode).toBe('paste')
    expect(r.pasteVia).toBe('clipboard')
    const ks = keyEvents(f.log)
    expect(ks.map((k) => `${k['type']}:${k['key']}`)).toEqual(['rawKeyDown:Meta', 'rawKeyDown:v', 'keyUp:v', 'keyUp:Meta'])
    expect(ks[1]).toMatchObject({ modifiers: 4, commands: ['paste'] })
    expect(f.clip()).toBe('USER-CLIP')
    const order = f.log.map((e) => e.k)
    expect(order.indexOf('clip.write')).toBeLessThan(order.indexOf('Input.dispatchKeyEvent'))
    expect(order.lastIndexOf('clip.restore')).toBeGreaterThan(order.lastIndexOf('Input.dispatchKeyEvent'))
    expect(f.log.some((e) => e.k === 'insert')).toBe(false)
  })

  it('剪贴板里有无法完整还原的内容（文件等）：不动剪贴板，一次插入', async () => {
    const f = fake({ clipFormats: ['text/plain', 'public.file-url'] })
    const r = await humanType(f.d, '长'.repeat(300))
    expect(r.pasteVia).toBe('insertText')
    expect(f.log.some((e) => e.k === 'clip.write')).toBe(false)
    expect(f.log.filter((e) => e.k === 'insert')).toHaveLength(1)
  })

  it('配置为 insertText：长消息多行一次插入，行间 Shift+Enter', async () => {
    const f = fake()
    const r = await humanType(f.d, 'a'.repeat(250) + '\n' + 'b'.repeat(10), { pasteVia: 'insertText' })
    expect(r.newlines).toBe(1)
    expect(f.log.filter((e) => e.k === 'insert').map((e) => (e.v as string).length)).toEqual([250, 10])
    expect(keyEvents(f.log).some((k) => k['key'] === 'Enter' && k['modifiers'] === 8)).toBe(true)
  })

  it('via=insert：不打字不粘贴', async () => {
    const f = fake()
    const r = await humanType(f.d, 'hello', { via: 'insert' })
    expect(r.mode).toBe('insert')
    expect(f.log.filter((e) => e.k === 'insert').map((e) => e.v)).toEqual(['hello'])
  })

  it('可还原格式判断', () => {
    expect(clipboardRestorable([])).toBe(true)
    expect(clipboardRestorable(['text/plain', 'text/html', 'image/png'])).toBe(true)
    expect(clipboardRestorable(['text/plain', 'application/x-custom'])).toBe(false)
    // macOS 原始格式（同一内容的旧式副本）可写回；文件相关的不碰（Mac 上实测的格式）
    expect(clipboardRestorable(['text/plain', 'electron application/osclipboard;format="CorePasteboardFlavorType 0x75743136"', 'electron application/osclipboard;format="NSStringPboardType"'])).toBe(true)
    expect(clipboardRestorable(['electron application/osclipboard;format="public.file-url"'])).toBe(false)
    expect(clipboardRestorable(['electron application/osclipboard;format="NSFilenamesPboardType"'])).toBe(false)
  })
})

describe('鼠标', () => {
  it('点击：多段 mouseMove 落到目标，再按下 / 抬起，间隔 50–150ms', async () => {
    const { d, log } = fake()
    const r = await humanClick(d, { x: 100, y: 100 }, { x: 600, y: 800 })
    const evs = log.filter((e) => e.k === 'input').map((e) => e.v as Record<string, unknown>)
    const moves = evs.filter((e) => e['type'] === 'mouseMove')
    expect(moves.length).toBe(r.points)
    expect(moves.length).toBeGreaterThanOrEqual(6)
    expect(moves.at(-1)).toMatchObject({ x: 600, y: 800 })
    expect(evs.at(-2)).toMatchObject({ type: 'mouseDown', x: 600, y: 800, button: 'left' })
    expect(evs.at(-1)).toMatchObject({ type: 'mouseUp', x: 600, y: 800 })
    expect(r.holdMs).toBeGreaterThanOrEqual(50)
    expect(r.holdMs).toBeLessThanOrEqual(150)
  })

  it('滚轮：先移到位置，再发真实 mouseWheel（CDP，正数向下）', async () => {
    const { d, log } = fake()
    await humanWheel(d, { x: 10, y: 10 }, { x: 500, y: 400 }, 120)
    expect(log.filter((e) => e.k === 'input').length).toBeGreaterThan(0)
    const w = log.find((e) => e.k === 'Input.dispatchMouseEvent')!.v as Record<string, unknown>
    expect(w).toMatchObject({ type: 'mouseWheel', x: 500, y: 400, deltaY: 120 })
  })
})
