/**
 * 主窗口 preload：通过 contextBridge 暴露 window.lizhi（完整实现 LizhiApi）。
 * invoke 通道：lz:<group>:<method>；事件通道：lz:evt:<name>。
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { eventChannel, ipcChannel, type LizhiApi, type LzEvents } from '@shared/api'

/** 生成某个分组下各方法的 invoke 包装 */
function group<T extends object>(name: string, methods: readonly (keyof T & string)[]): T {
  const out: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const m of methods) {
    const ch = ipcChannel(name, m)
    out[m] = (...args: unknown[]) => ipcRenderer.invoke(ch, ...args)
  }
  return out as T
}

const api: LizhiApi = {
  accounts: group<LizhiApi['accounts']>('accounts', ['list', 'add', 'remove', 'setEnabled', 'rename', 'reload', 'show', 'setProxy', 'detectExit', 'detectExitFor', 'nav', 'prewarm', 'resumeAuto', 'ackRisk']),
  agents: group<LizhiApi['agents']>('agents', ['list', 'status', 'save', 'remove', 'test', 'detectLocalHermes', 'detectDsh']),
  chat: group<LizhiApi['chat']>('chat', [
    'conversations',
    'create',
    'rename',
    'remove',
    'messages',
    'send',
    'stop',
    'regenerate',
    'pickFiles'
  ]),
  tasks: group<LizhiApi['tasks']>('tasks', ['list', 'cancel', 'retry', 'approve', 'stopAll', 'forceDispatch', 'cardAction']),
  settings: group<LizhiApi['settings']>('settings', ['get', 'set']),
  app: group<LizhiApi['app']>('app', ['openExternal', 'revealPath', 'saveAsset', 'version', 'openHtml']),
  on<K extends keyof LzEvents>(channel: K, cb: (payload: LzEvents[K]) => void): () => void {
    const ch = eventChannel(channel)
    const listener = (_e: IpcRendererEvent, payload: LzEvents[K]) => cb(payload)
    ipcRenderer.on(ch, listener)
    return () => {
      ipcRenderer.removeListener(ch, listener)
    }
  }
}

/** 拖入文件的本机路径（Electron 32+ 移除了 File.path，需要 webUtils） */
function pathForFile(file: File): string {
  try {
    return webUtils.getPathForFile(file)
  } catch {
    return ''
  }
}

const platform = process.platform

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('lizhi', api)
  contextBridge.exposeInMainWorld('lizhiHost', { pathForFile, platform })
} else {
  const w = globalThis as unknown as { lizhi: LizhiApi; lizhiHost: { pathForFile: typeof pathForFile; platform: string } }
  w.lizhi = api
  w.lizhiHost = { pathForFile, platform }
}
