/**
 * 拟人可信输入执行器（FIXPLAN #38）：把 shared/humanize.ts 的计划落成可信事件。
 * 与 Electron 解耦（经 InputDriver 操作页面与剪贴板），可在 vitest 里用假驱动测试。
 *
 *  - 打字：ASCII 逐键走 CDP Input.dispatchKeyEvent（keydown + 文字 + keyup，大写 / 符号带 Shift，事件链与真键盘一致）；
 *    中文等按组 insertText（像输入法上屏）；换行可信 Shift+Enter。无调试协议时全部退回 insertText。
 *  - 粘贴：真人的 Cmd+V —— 把文字放进系统剪贴板，发可信 Meta+V（CDP commands: paste），页面收到可信 paste 事件
 *    （insertFromPaste，换行随文本）；150ms 后把用户原来的剪贴板内容还原。剪贴板里有无法完整还原的内容（文件等）、
 *    无调试协议或配置为 insertText 时，改为一次可信 insertText（多行时行间 Shift+Enter）。
 *  - 鼠标：从上次位置沿贝塞尔轨迹移到落点（多段 mouseMove），停一下再按下，按下 / 抬起间隔 50–150ms。
 *  - 滚轮：先把鼠标移到滚动位置，再发真实 mouseWheel。
 */
import { between, HUMANIZE, keyInfoOf, mouseStartNear, planHumanInput, planMousePath, type HumanizeProfile, type Pt, type Rand } from '../../shared/humanize'
import { cdpKeyEvents, hasNewline, jitter } from './typing'

export interface ClipboardSnapshot {
  /** 剪贴板里所有项的所有类型（MIME） */
  formats: string[]
  /** 各项的内容（不透明，由适配器自己还原） */
  items?: unknown
}

export interface InputDriver {
  insertText(text: string): Promise<void>
  /** Electron webContents.sendInputEvent */
  sendInput(ev: Record<string, unknown>): void
  /** CDP（调试协议可用时） */
  cdp?: (method: string, params: Record<string, unknown>) => Promise<unknown>
  clipboard?: {
    save(): Promise<ClipboardSnapshot>
    writeText(text: string): Promise<void>
    restore(s: ClipboardSnapshot): Promise<void>
  }
  isDestroyed(): boolean
  sleep(ms: number): Promise<void>
}

/** 能完整还原的剪贴板格式 */
const RESTORABLE = /^(text\/plain|text\/html|text\/rtf|text\/uri-list|image\/png|image\/tiff|image\/jpeg|electron application\/bookmark)$/i
/**
 * macOS 原始格式（Electron 以 `electron application/osclipboard;format="…"` 暴露，如 CorePasteboardFlavorType、public.utf8-plain-text）
 * 一般是同一内容的旧式副本，可原样写回；但文件 / Finder 相关的不碰（写回失败会丢掉用户复制的文件）。
 */
const RAW_FORMAT = /^electron application\/osclipboard;format=/i
const FILEISH = /file-?url|filenames|public\.file|finder|promised|NSFilenamesPboardType|com\.apple\.pasteboard\.promised/i

export function clipboardRestorable(formats: string[]): boolean {
  return formats.every((f) => RESTORABLE.test(f) || (RAW_FORMAT.test(f) && !FILEISH.test(f)))
}

/** 不能完整还原的格式（日志用） */
export function unrestorableFormats(formats: string[]): string[] {
  return formats.filter((f) => !(RESTORABLE.test(f) || (RAW_FORMAT.test(f) && !FILEISH.test(f))))
}

export interface TypeResult {
  mode: 'type' | 'paste' | 'insert'
  chars: number
  keys: number
  chunks: number
  newlines: number
  /** 粘贴走的路径 */
  pasteVia?: 'clipboard' | 'insertText'
  /** 没走剪贴板粘贴的原因（日志用） */
  pasteNote?: string
  ms: number
}

const CDP_META = 4
const CDP_SHIFT = 8

async function keyStroke(d: InputDriver, ch: string): Promise<boolean> {
  const info = keyInfoOf(ch)
  if (!d.cdp || !info) return false
  const mods = info.shift ? CDP_SHIFT : 0
  if (info.shift) await d.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: CDP_SHIFT })
  await d.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers: mods, text: ch, unmodifiedText: ch })
  await d.sleep(jitter(18, 55))
  await d.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: info.key, code: info.code, windowsVirtualKeyCode: info.vk, nativeVirtualKeyCode: info.vk, modifiers: mods })
  if (info.shift) await d.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, nativeVirtualKeyCode: 16, modifiers: 0 })
  return true
}

/** 可信 Enter / Shift+Enter（CDP 优先） */
export async function pressKey(d: InputDriver, key: string, shift: boolean): Promise<void> {
  const ev = d.cdp ? cdpKeyEvents(key, shift) : null
  if (ev && d.cdp) {
    await d.cdp('Input.dispatchKeyEvent', ev.down as unknown as Record<string, unknown>)
    await d.sleep(jitter(40, 110))
    await d.cdp('Input.dispatchKeyEvent', ev.up as unknown as Record<string, unknown>)
    return
  }
  const keyCode = key === 'Enter' ? 'Return' : key
  const modifiers = shift ? ['shift'] : []
  d.sendInput({ type: 'keyDown', keyCode, modifiers })
  if (key === 'Enter') d.sendInput({ type: 'char', keyCode: '\r', modifiers })
  await d.sleep(jitter(40, 110))
  d.sendInput({ type: 'keyUp', keyCode, modifiers })
}

/** 一次插入：单行直接 insertText；多行时行间可信 Shift+Enter（编辑器对 insertText 里的 "\n" 处理不一致，Quill 会当回车发送） */
export async function insertOnce(d: InputDriver, text: string): Promise<{ newlines: number }> {
  if (!hasNewline(text)) {
    await d.insertText(text)
    return { newlines: 0 }
  }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let newlines = 0
  for (let i = 0; i < lines.length; i++) {
    if (d.isDestroyed()) throw new Error('页面已关闭')
    if (i > 0) {
      await pressKey(d, 'Enter', true)
      newlines++
      await d.sleep(jitter(15, 40))
    }
    if (lines[i]) await d.insertText(lines[i]!)
  }
  return { newlines }
}

/** 真人粘贴：剪贴板 + 可信 Meta+V；不能用时返回原因（调用方改一次插入） */
async function pasteViaClipboard(d: InputDriver, text: string): Promise<true | string> {
  if (!d.cdp) return '无调试协议'
  if (!d.clipboard) return '剪贴板模块不可用'
  let snap: ClipboardSnapshot
  try {
    snap = await d.clipboard.save()
  } catch (e) {
    return `读剪贴板失败：${String((e as Error)?.message || e).slice(0, 80)}`
  }
  if (!clipboardRestorable(snap.formats)) return `剪贴板里有无法完整还原的内容（${unrestorableFormats(snap.formats).slice(0, 3).join('、').slice(0, 160)}）`
  let pasted = false
  try {
    await d.clipboard.writeText(text)
    await d.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, nativeVirtualKeyCode: 91, modifiers: CDP_META })
    await d.sleep(jitter(40, 110))
    await d.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: CDP_META, commands: ['paste'] })
    pasted = true
    await d.sleep(jitter(40, 100))
    await d.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: CDP_META })
    await d.sleep(jitter(20, 70))
    await d.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Meta', code: 'MetaLeft', windowsVirtualKeyCode: 91, nativeVirtualKeyCode: 91, modifiers: 0 })
    return true
  } catch (e) {
    // 粘贴键还没发出就失败：交给调用方一次插入；已发出则不能再插一遍（会重复）
    if (!pasted) return `粘贴按键失败：${String((e as Error)?.message || e).slice(0, 80)}`
    throw e
  } finally {
    // 页面在 paste 事件里同步读剪贴板；稍等再还原用户原来的内容
    await d.sleep(150)
    try {
      await d.clipboard.restore(snap)
    } catch {
      /* ignore */
    }
  }
}

export interface TypeOptions {
  /** insert = 不打字不粘贴，一次插入（粘贴没生效时的重试） */
  via?: 'auto' | 'insert'
  pasteVia?: 'clipboard' | 'insertText'
  rand?: Rand
  profile?: HumanizeProfile
}

/** 拟人输入一段文字 */
export async function humanType(d: InputDriver, text: string, o: TypeOptions = {}): Promise<TypeResult> {
  const t0 = Date.now()
  const chars = Array.from(text).length
  if (o.via === 'insert') {
    const r = await insertOnce(d, text)
    return { mode: 'insert', chars, keys: 0, chunks: 1, newlines: r.newlines, ms: Date.now() - t0 }
  }
  const plan = planHumanInput(text, o.rand, o.profile ?? HUMANIZE)
  if (plan.mode !== 'type') {
    const step = plan.steps[0]
    const body = step && step.kind === 'paste' ? step.text : text
    let note: string | undefined
    if (plan.mode === 'paste') {
      if (o.pasteVia === 'insertText') note = '配置为一次插入'
      else {
        const r = await pasteViaClipboard(d, body)
        if (r === true) return { mode: 'paste', chars, keys: 0, chunks: 1, newlines: 0, pasteVia: 'clipboard', ms: Date.now() - t0 }
        note = r
      }
    } else note = `超过 ${(o.profile ?? HUMANIZE).pasteMaxChars} 字`
    const r = await insertOnce(d, body)
    return { mode: plan.mode, chars, keys: 0, chunks: 1, newlines: r.newlines, pasteVia: 'insertText', pasteNote: note, ms: Date.now() - t0 }
  }
  let keys = 0
  let chunks = 0
  let newlines = 0
  for (let i = 0; i < plan.steps.length; i++) {
    if (d.isDestroyed()) throw new Error('页面已关闭')
    const st = plan.steps[i]!
    if (st.kind === 'newline') {
      await pressKey(d, 'Enter', true)
      newlines++
    } else if (st.kind === 'key') {
      if (await keyStroke(d, st.ch)) keys++
      else {
        await d.insertText(st.ch)
        chunks++
      }
    } else if (st.kind === 'text') {
      await d.insertText(st.text)
      chunks++
    }
    const g = plan.delays[i]
    if (g) await d.sleep(g)
  }
  return { mode: 'type', chars, keys, chunks, newlines, ms: Date.now() - t0 }
}

/* ------------------------------------------------------------------ 鼠标 */

export interface ClickResult {
  points: number
  moveMs: number
  holdMs: number
}

/** 鼠标沿轨迹移到 to（from 为上次位置，没有时在目标附近选起点） */
export async function moveMouse(d: InputDriver, from: Pt | undefined, to: Pt, viewport?: { w: number; h: number }, rand: Rand = Math.random): Promise<{ points: number; ms: number }> {
  const start = from ?? mouseStartNear(to, rand, viewport)
  const path = planMousePath(start, to, rand)
  let ms = 0
  for (const p of path) {
    await d.sleep(p.dt)
    ms += p.dt
    d.sendInput({ type: 'mouseMove', x: p.x, y: p.y })
  }
  return { points: path.length, ms }
}

export async function humanClick(d: InputDriver, from: Pt | undefined, to: Pt, viewport?: { w: number; h: number }, rand: Rand = Math.random, p: HumanizeProfile = HUMANIZE): Promise<ClickResult> {
  const mv = await moveMouse(d, from, to, viewport, rand)
  await d.sleep(between([25, 80], rand))
  d.sendInput({ type: 'mouseDown', x: to.x, y: to.y, button: 'left', clickCount: 1 })
  const hold = between(p.clickHold, rand)
  await d.sleep(hold)
  d.sendInput({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 })
  return { points: mv.points, moveMs: mv.ms, holdMs: hold }
}

/** 真实滚轮（正数向下）；鼠标不在滚动位置时先移过去 */
export async function humanWheel(d: InputDriver, from: Pt | undefined, at: Pt, dy: number, rand: Rand = Math.random): Promise<void> {
  if (!from || Math.hypot(from.x - at.x, from.y - at.y) > 4) await moveMouse(d, from, at, undefined, rand)
  if (d.cdp) {
    await d.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: dy, pointerType: 'mouse' })
    return
  }
  // Electron sendInputEvent 的 deltaY 与 DOM 相反（正数向上）
  d.sendInput({ type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -dy })
}
