/**
 * 系统剪贴板适配（FIXPLAN #38 真人粘贴用）：保存 / 写入 / 还原。只在发送长消息走 Cmd+V 时由 hub 动态加载。
 * Electron 45 的剪贴板是异步 W3C 风格（read / write ClipboardItem[]），read() 还会列出 macOS 原始格式
 * （`electron application/osclipboard;format="…"`）。保存时把每一项的每种类型都取出来，还原时原样写回（一次 write 原子提交）；
 * 原样写回失败时退回只写标准格式（文字 / HTML / RTF / 图片），并核对文字确实还原。
 */
import { clipboard, ClipboardItem } from 'electron'
import type { ClipboardSnapshot, InputDriver } from './humanInput'

type Payload = Record<string, string | Blob | Electron.ClipboardBookmark>

const STANDARD = /^(text\/plain|text\/html|text\/rtf|text\/uri-list|image\/png|image\/tiff|image\/jpeg)$/i

export const systemClipboard: NonNullable<InputDriver['clipboard']> = {
  async save(): Promise<ClipboardSnapshot> {
    const items = await clipboard.read()
    const formats: string[] = []
    const data: Payload[] = []
    let text: string | undefined
    for (const it of items) {
      const p: Payload = {}
      for (const t of it.types) {
        formats.push(t)
        try {
          p[t] = (await it.getType(t)) as Blob | Electron.ClipboardBookmark
        } catch {
          /* 读不出的类型：记在 formats 里 */
        }
      }
      data.push(p)
    }
    try {
      if (formats.includes('text/plain')) text = await clipboard.readText()
    } catch {
      /* ignore */
    }
    return { formats, items: { data, text } }
  },
  async writeText(text: string): Promise<void> {
    await clipboard.writeText(text)
  },
  async restore(s: ClipboardSnapshot): Promise<void> {
    const saved = (s.items as { data?: Payload[]; text?: string } | undefined) ?? {}
    const items = saved.data ?? []
    if (!s.formats.length || !items.length) {
      clipboard.clear()
      return
    }
    try {
      await clipboard.write(items.map((p) => new ClipboardItem(p)))
    } catch {
      // 原始格式写不回：只写标准格式
      const std = items.map((p) => Object.fromEntries(Object.entries(p).filter(([k]) => STANDARD.test(k)))).filter((p) => Object.keys(p).length)
      if (std.length) await clipboard.write(std.map((p) => new ClipboardItem(p)))
      else clipboard.clear()
    }
    if (saved.text !== undefined) {
      const now = await clipboard.readText().catch(() => undefined)
      if (now !== saved.text) await clipboard.writeText(saved.text)
    }
  }
}
