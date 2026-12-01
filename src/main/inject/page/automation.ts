/// <reference lib="dom" />
/**
 * 发送自动化：在原生输入框填字、贴附件、点发送、停止、新会话、打开指定会话、开关深度思考/联网/生图。
 * 页面侧只操作原生 UI，不自己调用私有发送接口（登录态 / 反爬 / PoW 都由页面自己处理）。
 */
import { sameThread } from '../../../shared/thread'
import { PLATFORM_HOME } from '@shared/types'
import { beforeSendDelay, lookDelay, pickClickPoint, planWheel } from '../../../shared/humanize'
import { hostInput, log, sleep } from './bridge'
import { stealth } from './stealth'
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

/* ------------------------------------------------------------------ 可信输入（主进程 insertText / sendInputEvent，isTrusted） */

const rand = (a: number, b: number): number => Math.round(a + Math.random() * (b - a))

/**
 * 点 p 是否落在元素上（没被别的元素挡住、在视口里）。
 * loose（输入框用）：落在输入框所在的输入区里（占位文字层、编辑器外壳等）也算 —— 真人点占位文字同样会聚焦输入框。
 */
function hits(el: HTMLElement, p: { x: number; y: number }, loose = false): boolean {
  if (p.x < 0 || p.y < 0 || p.x >= window.innerWidth || p.y >= window.innerHeight) return false
  const hit = document.elementFromPoint(p.x, p.y)
  if (!hit) return false
  if (hit === el || el.contains(hit) || hit.contains(el)) return true
  if (!loose) return false
  const shell = el.parentElement?.parentElement
  return !!shell && shell.contains(hit) && !hit.closest('button, a, [role="button"], input[type="file"]')
}

/**
 * 点击落点（视口坐标）：目标内随机（横 25–75%、纵 30–70%，不是正中心），最多试 4 次；
 * 都被挡住时退回中心点；中心也不行返回 null
 */
function clickPointOf(el: HTMLElement, loose = false): { x: number; y: number } | null {
  const r = el.getBoundingClientRect()
  if (r.width < 2 || r.height < 2) return null
  for (let i = 0; i < 4; i++) {
    const p = pickClickPoint(r)
    if (hits(el, p, loose)) return p
  }
  const c = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height / 2, 40)) }
  return hits(el, c, loose) ? c : null
}

/** 诊断：输入框中心点上是什么元素（只记标签与 class 前 40 字，不记内容） */
function coverOf(el: HTMLElement): string {
  const r = el.getBoundingClientRect()
  const x = Math.round(r.left + r.width / 2)
  const y = Math.round(r.top + Math.min(r.height / 2, 40))
  const h = document.elementFromPoint(x, y)
  const rect = `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}，视口 ${window.innerWidth}×${window.innerHeight}`
  return h ? `${rect}，中心是 ${h.tagName.toLowerCase()}.${String(h.className || '').slice(0, 40)}` : `${rect}，中心无元素`
}

/** 元素不在视口里时用真实滚轮滚过去（滚轮事件 isTrusted）；滚不动再退回 scrollIntoView 并记日志 */
async function ensureInView(el: HTMLElement, what: string): Promise<void> {
  const inView = (): boolean => {
    const r = el.getBoundingClientRect()
    return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth && r.height > 0
  }
  if (inView()) return
  const r = el.getBoundingClientRect()
  const dy = Math.round(r.top + r.height / 2 - window.innerHeight * (0.4 + Math.random() * 0.2))
  const x = Math.round(Math.min(window.innerWidth - 4, Math.max(4, r.left + r.width / 2)))
  const y = Math.round(window.innerHeight * (0.35 + Math.random() * 0.3))
  let ok = false
  for (const st of planWheel(dy)) {
    ok = await hostInput({ action: 'wheel', x, y, dy: st.dy })
    if (!ok) break
    await sleep(st.dt)
    if (inView()) break
  }
  await sleep(60)
  if (!inView()) {
    log('warn', `[输入] ${what}：滚轮未能滚到可见，退回 scrollIntoView`)
    el.scrollIntoView({ block: 'nearest' })
  }
}

/** 可信点击（鼠标轨迹 + 目标内随机落点）；不可用返回 false */
async function trustedClickEl(el: HTMLElement, what = '元素'): Promise<boolean> {
  await ensureInView(el, what)
  const p = clickPointOf(el)
  if (!p) return false
  return hostInput({ action: 'click', ...p, vw: window.innerWidth, vh: window.innerHeight })
}

/** 点元素：可信点击为主，不可用时退回脚本点击并记日志 */
async function clickEl(el: HTMLElement, what: string): Promise<void> {
  if (await trustedClickEl(el, what)) return
  log('warn', `[输入] ${what}：可信点击不可用，退回脚本点击`)
  el.click()
}

/** 可信输入的等待上限（拟人输入：短消息打字 ≤1.5 秒、长消息一次粘贴；一次插入时每个换行是一次可信 Shift+Enter）
 *  与 main/capture/typing.ts typingBudgetMs 同一公式（宽松上限，只用于超时判断） */
function typingBudget(text: string): number {
  const lines = (text.match(/\r\n|\r|\n/g) || []).length
  return 15_000 + Math.min(text.length, 200_000) / 20 + Math.min(lines, 2000) * 200
}

/** 最近一次填字方式（日志用） */
let lastFillVia: 'trusted' | 'trusted-insert' | 'synthetic' | 'none' = 'none'

/** 可信填字：可信点击输入框聚焦 → 全选已有内容 → 主进程拟人输入（via=insert 时一次插入） */
async function trustedFill(site: Site, el: HTMLElement, text: string, via: 'auto' | 'insert'): Promise<boolean> {
  // 新对话页刚切换时输入框可能还在过渡（被动画层盖住）：最多再等 3 × 150ms
  let p = clickPointOf(el, true)
  for (let i = 0; !p && i < 3; i++) {
    await sleep(150)
    p = clickPointOf(el, true)
  }
  if (p) await hostInput({ action: 'click', ...p, vw: window.innerWidth, vh: window.innerHeight })
  else log('warn', `[输入] 输入框被遮挡（${coverOf(el)}），无法可信点击，改用脚本聚焦`)
  await sleep(rand(40, 120))
  const active = document.activeElement
  if (active !== el && !(active && el.contains(active))) {
    if (p) log('info', '[输入] 可信点击后输入框未获得焦点，脚本聚焦兜底')
    el.focus()
  }
  if (normalize(inputText(el))) selectAll(el)
  if (!(await hostInput({ action: 'type_text', text, via }, typingBudget(text)))) return false
  // 粘贴由编辑器异步处理：最多等 600ms 看内容到位
  const deadline = Date.now() + 600
  for (;;) {
    await sleep(rand(60, 120))
    const cur = findInput(site) ?? el
    if (filled(cur, text)) return true
    if (Date.now() > deadline) return false
  }
}

/** 填字：可信拟人输入为主；没生效时可信一次插入重试；仍不行退回合成事件（textarea 原生 setter；富文本 paste → execCommand → 直接改 DOM），并记日志 */
export async function fillText(site: Site, text: string): Promise<boolean> {
  const el = findInput(site)
  if (!el) return false
  await ensureInView(el, '输入框')
  if (await trustedFill(site, el, text, 'auto')) {
    lastFillVia = 'trusted'
    return true
  }
  const again = findInput(site) ?? el
  log('warn', '[输入] 拟人输入未生效，改用可信一次插入重试')
  if (await trustedFill(site, again, text, 'insert')) {
    lastFillVia = 'trusted-insert'
    return true
  }
  log('warn', '[输入] 可信输入未生效，退回合成事件填字')
  lastFillVia = 'synthetic'
  const cur = findInput(site) ?? el
  if (cur instanceof HTMLTextAreaElement || cur instanceof HTMLInputElement) {
    cur.focus()
    setNativeValue(cur, text)
    await sleep(30)
    return filled(cur, text)
  }
  if (!isEditable(cur)) return false
  clearInput(cur)
  // 1. 粘贴事件（ProseMirror / Quill / Lexical 都处理 paste，保留换行）
  try {
    const dt = new DataTransfer()
    dt.setData('text/plain', text)
    cur.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }))
  } catch {
    /* ignore */
  }
  await sleep(40)
  if (filled(cur, text)) return true
  // 2. execCommand
  clearInput(cur)
  document.execCommand('insertText', false, text)
  await sleep(40)
  if (filled(cur, text)) return true
  // 3. 直接改 DOM
  cur.replaceChildren(
    ...text.split('\n').map((ln) => {
      const p = document.createElement('p')
      p.textContent = ln || '\u200b'
      return p
    })
  )
  cur.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }))
  await sleep(40)
  return filled(cur, text)
}

function fillViaText(): string {
  return lastFillVia === 'trusted' ? '可信拟人输入' : lastFillVia === 'trusted-insert' ? '可信一次插入' : '合成事件'
}

/** 距离页面加载完成的毫秒数（还没加载完 = 0；拿不到计时 = 很大，不等） */
function msSinceLoad(): number {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const end = nav?.loadEventEnd || nav?.domContentLoadedEventEnd || 0
    if (!end) return document.readyState === 'complete' ? 1e9 : 0
    return Math.max(0, performance.now() - end)
  } catch {
    return 1e9
  }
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
      // 临时拦截 input[type=file].click（不弹系统文件对话框）；经 stealth 改写、用完即撤销
      const undo = stealth().hookMethod(HTMLInputElement.prototype, 'click', (orig, self, args) => {
        if (self instanceof HTMLInputElement && self.type === 'file') {
          fileInput = self
          return undefined
        }
        return Reflect.apply(orig, self, args)
      })
      try {
        await clickEl(btn, '上传菜单')
        await sleep(300)
        const item = findButtonByText(/^(upload files?|上传文件|从计算机上传|from computer)/i)
        if (item) {
          await clickEl(item, '上传文件菜单项')
          await sleep(300)
        }
      } finally {
        undo()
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

/** 用主进程的真实鼠标事件点发送按钮 */
async function trustedClickSend(site: Site): Promise<boolean> {
  const found = findSend(site, findInput(site))
  if (!found || found.disabled) return false
  return trustedClickEl(found.el, '发送按钮')
}

/** 点发送：可信点击为主，不可用时退回脚本点击（记日志） */
async function clickSend(site: Site, hasFiles: boolean): Promise<'trusted' | 'script' | false> {
  await waitUploads(site, hasFiles ? 120_000 : 3000)
  const found = findSend(site, findInput(site))
  if (!found || found.disabled) return false
  if (await trustedClickEl(found.el, '发送按钮')) return 'trusted'
  log('warn', '[输入] 发送按钮可信点击不可用，退回脚本点击')
  found.el.click()
  return 'script'
}

/** 回车兜底：输入框拿到焦点（页面焦点由主进程模拟，不调 window.focus 以免抢窗口），再发可信 Enter；不行再在页面内派发 keydown / 提交表单 */
async function enterFallback(site: Site): Promise<void> {
  const el = findInput(site)
  el?.focus()
  const ok = await hostInput({ action: 'key', key: 'Enter' })
  await sleep(150)
  const still = findInput(site)
  if (!ok || (still && normalize(inputText(still)).length >= 4)) {
    log('warn', '[输入] 可信回车未生效，退回合成回车 / 提交表单')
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
  // 页面刚加载完不立即动手：从加载完成算起 300–900ms「看一眼」（已经过去的时间不再等，与页面加载并行）
  const look = lookDelay(msSinceLoad())
  if (look > 0) await sleep(look)
  if (options) await applyToggles(site, options)
  if (files.length && !(await attachFiles(site, files))) throw new Error('附件上传失败')
  if (!(await fillText(site, text))) throw new Error('无法在输入框中填入文字')
  // 像人一样停顿一下再发（偶发多停一下）
  await sleep(beforeSendDelay())
  const how = await clickSend(site, files.length > 0)
  if (!how) {
    log('warn', '没找到可用的发送按钮，改用回车发送')
    await enterFallback(site)
  }
  const via = `填字=${fillViaText()}（${text.length} 字），发送=${how === 'trusted' ? '可信点击' : how === 'script' ? '脚本点击' : '回车'}`
  if (await dispatched(site, text, 6000, netSeen)) {
    log('info', `[输入] 已发出：${via}`)
    return
  }
  log('warn', `[输入] 发送未确认（${via}），用可信点击重试`)
  if (!(await trustedClickSend(site))) await enterFallback(site)
  if (await dispatched(site, text, 6000, netSeen)) {
    log('info', '[输入] 已发出（重试：可信点击 / 回车）')
    return
  }
  // 还没发出：页面可能刚换到新对话、编辑器重建过，清空后重填一次再发
  log('warn', '发送仍未确认，重填输入框后再发一次')
  await waitComposerReady(site, 5000)
  if (!(await fillText(site, text))) throw new Error('发送未确认（重填输入框失败）')
  await sleep(150)
  if (!(await trustedClickSend(site)) && !(await clickSend(site, false))) await enterFallback(site)
  if (await dispatched(site, text, 8000, netSeen)) {
    log('info', `[输入] 已发出（重填后：填字=${fillViaText()}）`)
    return
  }
  const found = findSend(site, findInput(site))
  if (!found) throw new Error('发送未确认（找不到发送按钮，页面可能改版；回车也没有发出）')
  if (found.disabled) throw new Error('发送未确认（发送按钮是禁用状态，输入框未清空）')
  throw new Error('发送未确认（点了发送按钮，但输入框未清空，也没有发出生成请求）')
}

export async function stopGenerating(site: Site): Promise<boolean> {
  const s = findVisible(site.stop)
  if (s) {
    await clickEl(s, '停止按钮')
    return true
  }
  await hostInput({ action: 'key', key: 'Escape' })
  return false
}

/** 新会话：优先点页面按钮（SPA 不刷新），否则整页跳转首页 */
export async function newChat(site: Site): Promise<{ navigating: boolean }> {
  const btn = findFirst(site.newChat) || findButtonByText(site.newChatText)
  if (btn && visible(btn)) {
    await clickEl(btn, '新对话按钮')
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
      await clickEl(btn, '开关按钮')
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
