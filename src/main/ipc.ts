/**
 * IPC 装配助手：各模块用 handle() 注册 window.lizhi.<group>.<method>，用 emit() 广播事件。
 */
import { BrowserWindow, ipcMain } from 'electron'
import { eventChannel, ipcChannel, type LzEvents } from '@shared/api'

export function handle(group: string, method: string, fn: (...args: any[]) => unknown): void {
  const ch = ipcChannel(group, method)
  ipcMain.removeHandler(ch)
  ipcMain.handle(ch, async (_e, ...args) => fn(...args))
}

export function emit<K extends keyof LzEvents>(name: K, payload: LzEvents[K]): void {
  const ch = eventChannel(name)
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && w.webContents && !w.webContents.isDestroyed()) w.webContents.send(ch, payload)
  }
}
