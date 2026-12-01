/// <reference lib="dom" />
/**
 * 账号页面 preload（isolated world，contextIsolation 开启）。
 *   1. document-start 把页面注入脚本（src/main/inject，预构建为字符串常量）放进 MAIN world；
 *      优先 contextBridge.executeInMainWorld（Electron ≥ 33，不受页面 CSP 限制），失败退回 webFrame.executeJavaScript。
 *   2. 转发：MAIN world postMessage(source='lizhi-page') → ipcRenderer.send(CAP_CH.up)
 *            ipcRenderer(CAP_CH.down) → postMessage(source='lizhi-host')
 * 不向页面暴露任何 API。
 */
import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { CAP_CH, CAP_SOURCE_HOST, CAP_SOURCE_PAGE, type CapDown, type CapUp } from '@shared/capture'
import { INJECT_SOURCE, INJECT_VERSION } from '../main/inject/generated/inject.gen'

function inject(): void {
  if (window.top !== window) return
  try {
    const cb = contextBridge as unknown as { executeInMainWorld?: (s: { func: (...a: unknown[]) => unknown; args?: unknown[] }) => unknown }
    if (typeof cb.executeInMainWorld === 'function') {
      // func 会被序列化后在 MAIN world 执行：用 Function 包装预构建源码
      cb.executeInMainWorld({ func: new Function(INJECT_SOURCE) as (...a: unknown[]) => unknown })
      return
    }
  } catch {
    /* 退回 webFrame */
  }
  try {
    void webFrame.executeJavaScript(INJECT_SOURCE).catch(() => undefined)
  } catch (e) {
    ipcRenderer.send(CAP_CH.up, { type: 'log', level: 'error', text: `[page] 注入失败：${String((e as Error)?.message || e)}` } satisfies CapUp)
  }
}

// 先于注入脚本、捕获阶段注册：认出页面脚本发来的上行消息后 stopImmediatePropagation，网页自己的 message 监听收不到（不暴露荔枝的存在）
window.addEventListener(
  'message',
  (ev) => {
    if (ev.source !== window) return
    const d = ev.data as { source?: string; msg?: CapUp } | null
    if (!d || d.source !== CAP_SOURCE_PAGE || !d.msg || typeof d.msg !== 'object' || typeof d.msg.type !== 'string') return
    ev.stopImmediatePropagation()
    ipcRenderer.send(CAP_CH.up, d.msg)
  },
  true
)

inject()

ipcRenderer.on(CAP_CH.down, (_e, msg: CapDown) => {
  try {
    window.postMessage({ source: CAP_SOURCE_HOST, msg }, '*')
  } catch {
    /* 页面卸载中 */
  }
})

// 版本号写在 isolated world，便于调试时确认注入的是哪一版
;(globalThis as Record<string, unknown>)['__LIZHI_INJECT_VERSION__'] = INJECT_VERSION
