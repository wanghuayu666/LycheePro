/// <reference lib="dom" />
/**
 * 发送自动化：在原生输入框填字、贴附件、点发送、停止、新会话、打开指定会话、开关深度思考/联网/生图。
 * 页面侧只操作原生 UI，不自己调用私有发送接口（登录态 / 反爬 / PoW 都由页面自己处理）。
 */
import { sameThread } from '../../../shared/thread'
import { PLATFORM_HOME } from '@shared/types'
import { hostInput, log, sleep } from './bridge'
import { findButtonByText, findFirst, findLive, findSend, findVisible, qsa, type Site, textOf, visible } from './sites'

export interface SendFile {
  name: string
  mime: string
  dataUrl: string
}

const isEditable = (el: Element): el is HTMLElement => (el as HTMLElement).isContentEditable

function inputText(el: HTMLElement): string {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value
  return (el.innerText || el.textContent || '').replace(/\u200b/g, '')
}

export function findInput(site: Site): HTMLElement | null {
  return findFirst(site.input)
}

function normalize(s: string): string {
  return s.replace(/\s+/g, '')
}

/** 填入是否成功：去空白后长度达到期望的 90%（编辑器可能会规整换行） */
function filled(el: HTMLElement, text: string): boolean {
  const got = normalize(inputText(el))
  const want = normalize(text)
  if (!want) return true
  return got.length >= Math.floor(want.length * 0.9) && got.includes(want.slice(0, Math.min(20, want.length)))
}

function selectAll(el: HTMLElement): void {
  el.focus()
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    el.select()
    return
  }
  const sel = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(el)
  sel?.removeAllRanges()
  sel?.addRange(range)
}

function clearInput(el: HTMLElement): void {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    setNativeValue(el, '')
    return
  }
  selectAll(el)
  document.execCommand('delete', false)
}

function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, v: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  if (setter) setter.call(el, v)
  else el.value = v
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

/** 填字：textarea 原生 setter；富文本 paste 事件 → execCommand insertText → 主进程可信输入 → 直接改 DOM */
export async function fillText(site: Site, text: string): Promise<boolean> {
  const el = findInput(site)
  if (!el) return false
  el.scrollIntoView({ block: 'center' })
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    el.focus()
    setNativeValue(el, text)
    await sleep(30)
    if (filled(el, text)) return true
    selectAll(el)
    if (await hostInput({ action: 'insert_text', text })) {
      await sleep(80)
      if (filled(el, text)) return true
    }
    return filled(el, text)
  }
  if (!isEditable(el)) return false
  clearInput(el)
  // 1. 粘贴事件（ProseMirror / Quill / Lexical 都处理 paste，保留换行）
  try {
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  } catch {
    /* ignore */
  }
  await sleep(40)
  if (filled(el, text)) return true
  // 2. execCommand
  clearInput(el)
  document.execCommand('insertText', false, text)
  await sleep(40)
  if (filled(el, text)) return true
  // 3. 主进程可信输入（isTrusted）
  clearInput(el)
  selectAll(el)
  if (await hostInput({ action: 'insert_text', text }, 8000)) {
    await sleep(120)
    if (filled(el, text)) return true
  }
  // 4. 直接改 DOM
  el.replaceChildren(
    ...text.split('\n').map((ln) => {
      const p = document.createElement('p')
      p.textContent = ln || '\u200b'
      return p
    })
  )
  el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
  await sleep(40)
  return filled(el, text)
}

function dataUrlToFile(f: SendFile): File {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(f.dataUrl)
  const mime = f.mime || m?.[1] || 'application/octet-stream'
  let bytes: Uint8Array
  if (m?.[2]) {
    const bin = atob(m[3] || '')
    bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  } else bytes = new TextEncoder().encode(decodeURIComponent(m?.[3] || ''))
  return new File([bytes as BlobPart], f.name, { type: mime, lastModified: Date.now() })
}

function composerRoot(input: HTMLElement): HTMLElement {
  return (input.closest('form') as HTMLElement) || (input.closest('fieldset') as HTMLElement) || input.parentElement?.parentElement?.parentElement || document.body
}

/** 上传附件：input[type=file] → paste → drop，逐级兜底 */
export async function attachFiles(site: Site, files: SendFile[]): Promise<boolean> {
  if (!files.length) return true
  const input = findInput(site)
  const list = files.map(dataUrlToFile)
  const dt = new DataTransfer()
  for (const f of list) dt.items.add(f)
  const before = attachmentCount(input)
  // 1. 文件输入框
  let fileInput = findFirst(site.fileInput) as HTMLInputElement | null
  if (!fileInput) {
    // Gemini 等：先点上传菜单让 input 出现（不打开系统对话框：input.click 被拦截）
    const btn = findButtonByText(/^(upload|上传|添加文件|add files|attach|附件|\+)$/i) || findFirst(['button[aria-label*="upload" i]', 'button[aria-label*="上传"]', 'button[aria-label*="Add files" i]', 'button[aria-label*="Attach" i]'])
    if (btn) {
      const origClick = HTMLInputElement.prototype.click
      HTMLInputElement.prototype.click = function (this: HTMLInputElement) {
        if (this.type !== 'file') return origClick.call(this)
        fileInput = this
      }
      try {
        btn.click()
        await sleep(300)
        const item = findButtonByText(/^(upload files?|上传文件|从计算机上传|from computer)/i)
        if (item) {
          item.click()
          await sleep(300)
        }
      } finally {
        HTMLInputElement.prototype.click = origClick
      }
      if (!fileInput) fileInput = findFirst(site.fileInput) as HTMLInputElement | null
    }
  }
  if (fileInput) {
    try {
      fileInput.files = dt.files
      fileInput.dispatchEvent(new Event('input', { bubbles: true }))
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
      if (await waitAttached(input, before, list.length)) return true
    } catch (e) {
      log('warn', `file input 上传失败：${String((e as Error)?.message || e)}`)
    }
  }
  // 2. 粘贴
  if (input) {
    try {
      input.focus()
      const pdt = new DataTransfer()
      for (const f of list) pdt.items.add(f)
      input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: pdt }))
      if (await waitAttached(input, before, list.length)) return true
    } catch {
      /* ignore */
    }
    // 3. 拖放
    try {
      const target = composerRoot(input)
      const ddt = new DataTransfer()
      for (const f of list) ddt.items.add(f)
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: ddt }))
      if (await waitAttached(input, before, list.length)) return true
    } catch {
      /* ignore */
    }
  }
  return false
}

function attachmentCount(input: HTMLElement | null): number {
  const root = input ? composerRoot(input) : document
  return qsa('img, [data-testid*="attachment" i], [class*="attachment" i], [class*="file-preview" i], [aria-label*="Remove" i], [aria-label*="移除"], uploader-file-preview, [data-testid*="file" i]', root).filter(visible).length
}

async function waitAttached(input: HTMLElement | null, before: number, n: number): Promise<boolean> {
  const deadline = Date.now() + 6000
  while (Date.now() < deadline) {
    await sleep(250)
    if (attachmentCount(input) >= before + Math.min(n, 1)) return true
  }
  return false
}

/** 等附件上传完（进度条消失、发送按钮可用） */
async function waitUploads(site: Site, maxMs: number): Promise<void> {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    const input = findInput(site)
    const root = input ? composerRoot(input) : document
    const busy = qsa('[role="progressbar"], circle[class*="progress" i], [class*="uploading" i], [class*="spinner" i], mat-progress-spinner', root).some(visible)
    const btn = findSend(site, input)
    if (!busy && btn && !btn.disabled) return
    await sleep(300)
  }
}

export function isGenerating(site: Site): boolean {
  const s = findLive(site.stop)
  if (!s) return false
  if (site.platform === 'deepseek') return !!s.querySelector('rect')
  return true
}

/** 新对话页面刚切换时：等地址稳定 500ms、输入框可编辑（不在 inert 层里） */
async function waitComposerReady(site: Site, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  let url = location.href
  let since = Date.now()
  while (Date.now() < deadline) {
    if (location.href !== url) {
      url = location.href
      since = Date.now()
    }
    const el = findInput(site)
    const ok = !!el && !el.closest('[inert], [aria-hidden="true"]') && el.getAttribute('contenteditable') !== 'false'
    if (ok && Date.now() - since >= 500) return
    await sleep(100)
  }
}

/** 用主进程的真实鼠标事件点发送按钮（脚本 click 被页面忽略时） */
async function trustedClickSend(site: Site): Promise<boolean> {
  const found = findSend(site, findInput(site))
  if (!found || found.disabled) return false
  const btn = found.el
  btn.scrollIntoView({ block: 'nearest' })
  const r = btn.getBoundingClientRect()
  return hostInput({ action: 'click', x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })
}

async function clickSend(site: Site, hasFiles: boolean): Promise<boolean> {
  await waitUploads(site, hasFiles ? 120_000 : 3000)
  const found = findSend(site, findInput(site))
  if (found && !found.disabled) {
    found.el.click()
    return true
  }
  return false
}

/** 回车兜底：先让页面与输入框拿到焦点，再发可信 Enter；不行再在页面内派发 keydown / 提交表单 */
async function enterFallback(site: Site): Promise<void> {
  const el = findInput(site)
  try {
    window.focus()
  } catch {
    /* ignore */
  }
  el?.focus()
  const ok = await hostInput({ action: 'key', key: 'Enter' })
  await sleep(150)
  const still = findInput(site)
  if (!ok || (still && normalize(inputText(still)).length >= 4)) {
    still?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }))
    const form = still?.closest('form') as HTMLFormElement | null
    if (form && typeof form.requestSubmit === 'function') {
      try {
        form.requestSubmit()
      } catch {
        /* ignore */
      }
    }
  }
}

async function dispatched(site: Site, text: string, ms: number, netSeen: () => boolean): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (netSeen()) return true
    if (isGenerating(site)) return true
    const el = findInput(site)
    if (el && text.trim() && !filled(el, text) && normalize(inputText(el)).length < 4) return true
    await sleep(120)
  }
  return false
}

/** 完整发送流程；netSeen 由 turn 控制器提供（看到生成请求即视为已发出） */
export async function sendMessage(site: Site, text: string, files: SendFile[], options: { deepThink?: boolean; search?: boolean; image?: boolean } | undefined, netSeen: () => boolean): Promise<void> {
  if (isGenerating(site)) throw new Error('页面仍在生成上一条回复')
  const input = await waitFor(() => findInput(site), 15000)
  if (!input) throw new Error('找不到输入框（页面可能未登录或未加载完成）')
  await waitComposerReady(site, 4000)
  if (options) await applyToggles(site, options)
  if (files.length && !(await attachFiles(site, files))) throw new Error('附件上传失败')
  if (!(await fillText(site, text))) throw new Error('无法在输入框中填入文字')
  await sleep(60)
  if (!(await clickSend(site, files.length > 0))) {
    log('warn', '没找到可用的发送按钮，改用回车发送')
    await enterFallback(site)
  }
  if (await dispatched(site, text, 6000, netSeen)) return
  log('warn', '发送未确认，用系统级点击重试')
  if (!(await trustedClickSend(site))) await enterFallback(site)
  if (await dispatched(site, text, 6000, netSeen)) return
  // 还没发出：页面可能刚换到新对话、编辑器重建过，清空后重填一次再发
  log('warn', '发送仍未确认，重填输入框后再发一次')
  await waitComposerReady(site, 5000)
  if (!(await fillText(site, text))) throw new Error('发送未确认（重填输入框失败）')
  await sleep(150)
  if (!(await trustedClickSend(site)) && !(await clickSend(site, false))) await enterFallback(site)
  if (await dispatched(site, text, 8000, netSeen)) return
  const found = findSend(site, findInput(site))
  if (!found) throw new Error('发送未确认（找不到发送按钮，页面可能改版；回车也没有发出）')
  if (found.disabled) throw new Error('发送未确认（发送按钮是禁用状态，输入框未清空）')
  throw new Error('发送未确认（点了发送按钮，但输入框未清空，也没有发出生成请求）')
}

export async function stopGenerating(site: Site): Promise<boolean> {
  const s = findVisible(site.stop)
  if (s) {
    s.click()
    return true
  }
  await hostInput({ action: 'key', key: 'Escape' })
  return false
}

/** 新会话：优先点页面按钮（SPA 不刷新），否则整页跳转首页 */
export async function newChat(site: Site): Promise<{ navigating: boolean }> {
  const btn = findFirst(site.newChat) || findButtonByText(site.newChatText)
  if (btn && visible(btn)) {
    btn.click()
    await sleep(400)
    return { navigating: false }
  }
  setTimeout(() => location.assign(PLATFORM_HOME[site.platform]), 50)
  return { navigating: true }
}

export function openThread(url: string): { navigating: boolean } {
  if (sameThread(url, location.href, location.href)) return { navigating: false }
  let u: URL
  try {
    u = new URL(url, location.href)
  } catch {
    throw new Error('会话链接无效')
  }
  if (u.origin !== location.origin) throw new Error('会话链接与当前平台不一致')
  setTimeout(() => location.assign(u.href), 50)
  return { navigating: true }
}

/** 开关（尽力而为）：按文字找按钮，按 aria-pressed / aria-checked / class 判断状态 */
export async function applyToggles(site: Site, opts: { deepThink?: boolean; search?: boolean; image?: boolean }): Promise<void> {
  const want: [keyof typeof opts, RegExp | undefined][] = [
    ['deepThink', site.toggles.deepThink],
    ['search', site.toggles.search],
    ['image', site.toggles.image]
  ]
  for (const [k, re] of want) {
    const v = opts[k]
    if (v === undefined || !re) continue
    const btn = findButtonByText(re)
    if (!btn) continue
    const on =
      btn.getAttribute('aria-pressed') === 'true' ||
      btn.getAttribute('aria-checked') === 'true' ||
      btn.getAttribute('data-state') === 'on' ||
      btn.getAttribute('data-state') === 'checked' ||
      /\b(selected|active|is-active|checked|--selected|toggle-on)\b/i.test(String(btn.className || ''))
    if (on !== v) {
      btn.click()
      await sleep(150)
    }
  }
}

export function pageModel(site: Site): string | null {
  const el = findFirst(site.modelLabel)
  const t = el ? textOf(el) : ''
  return t && t.length < 60 ? t : null
}

export async function waitFor<T>(fn: () => T | null | undefined, ms: number): Promise<T | null> {
  const deadline = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > deadline) return null
    await sleep(200)
  }
}
