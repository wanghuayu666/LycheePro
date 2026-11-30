/**
 * 荔枝Pro · 主进程入口：装配 设置 / 账号 / 资源 / 对话 / 执行 Agent / 任务 / 开发端口。
 */
import { app, BrowserWindow, dialog, shell } from 'electron'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { APP_DATA_DIR, APP_NAME } from '../shared/app'
import type { AgentTarget } from '@shared/types'
import { AccountHost } from './accounts/AccountHost'
import { AgentManager } from './agents/agentManager'
import { AssetStore, registerAssetScheme } from './capture/assets'
import { ChatService } from './chat/chatService'
import { DevServer } from './dev/devServer'
import { handle } from './ipc'
import { flushAll } from './store/jsonStore'
import { Settings } from './store/settings'
import { buildAgentNotice, buildCollabPreamble } from './tasks/preamble'
import { TaskService } from './tasks/taskService'

// 应用身份：必须在 ready 之前设好。userData / sessionData 独立到「荔枝Pro」，单实例锁也随之独立 → 可与旧版荔枝同时运行
app.setName(APP_NAME)
// LIZHI_USER_DATA：指定独立数据目录（开发 / 演示 / 截图用，可与正在使用的荔枝Pro同时运行）
app.setPath('userData', process.env.LIZHI_USER_DATA || join(app.getPath('appData'), APP_DATA_DIR))
app.setPath('sessionData', app.getPath('userData'))
registerAssetScheme()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.quit()

let mainWindow: BrowserWindow | null = null
let disposers: (() => void)[] = []

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    title: APP_NAME,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  // 外链一律交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL() && !url.startsWith('http://localhost')) {
      e.preventDefault()
      if (/^https?:/i.test(url)) void shell.openExternal(url)
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

app.whenReady().then(() => {
  // 开发运行时 Dock 图标用新 Logo（打包版由 electron-builder 的 build/icon.png 生成）
  if (process.platform === 'darwin' && !app.isPackaged) {
    try {
      app.dock?.setIcon(join(app.getAppPath(), 'build', 'icon.png'))
    } catch {
      /* 图标缺失时忽略 */
    }
  }
  const settings = new Settings()
  settings.registerIpc()

  const assets = new AssetStore()
  assets.registerProtocol()

  const accounts = new AccountHost({
    getHostWindow: () => mainWindow,
    workerPreloadPath: join(__dirname, '../preload/worker.js'),
    settings: () => settings.get()
  })
  accounts.registerIpc()

  const agents = new AgentManager()
  agents.registerIpc()

  const preamble = (target: AgentTarget): string => {
    if (target.kind === 'none') return ''
    return buildCollabPreamble(agents, undefined, target)
  }
  const agentNotice = (target: AgentTarget): string => buildAgentNotice(agents, target)
  const chat = new ChatService({ accounts, assets, settings: () => settings.get(), preamble, agentNotice, agentNames: () => agents.list().filter((a) => a.enabled).map((a) => a.name) })
  chat.registerIpc()

  const tasks = new TaskService({ agents, chat, settings: () => settings.get() })
  tasks.registerIpc()
  chat.setDirectDispatch((conversationId, messageId, text, target) => tasks.dispatchDirect(conversationId, messageId, text, target))

  const dev = new DevServer({ chat, accounts, settings: () => settings.get(), mainWindow: () => mainWindow })
  dev.sync()
  disposers.push(
    settings.onChange(() => {
      dev.sync()
      accounts.applySettings()
    })
  )

  // app.*
  handle('app', 'version', () => app.getVersion())
  handle('app', 'openExternal', async (url: string) => {
    if (typeof url !== 'string') return
    if (url.startsWith('lizhi-asset://')) {
      const p = assets.pathOf(url)
      if (p) await shell.openPath(p)
      return
    }
    if (/^(https?|mailto):/i.test(url)) await shell.openExternal(url)
  })
  handle('app', 'revealPath', (p: string) => {
    const real = typeof p === 'string' && p.startsWith('lizhi-asset://') ? assets.pathOf(p) : p
    if (real) shell.showItemInFolder(real)
  })
  handle('app', 'saveAsset', async (url: string) => {
    const src = assets.pathOf(url)
    if (!src) return null
    const r = await dialog.showSaveDialog(mainWindow ?? undefined!, { defaultPath: join(app.getPath('downloads'), basename(src)) })
    if (r.canceled || !r.filePath) return null
    copyFileSync(src, r.filePath)
    return r.filePath
  })
  handle('app', 'openHtml', async (html: string, name?: string) => {
    const dir = join(tmpdir(), 'lizhi-pro-html')
    mkdirSync(dir, { recursive: true })
    const safe = String(name || 'artifact').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').replace(/\.html?$/i, '')
    const file = join(dir, `${safe}-${Date.now()}.html`)
    writeFileSync(file, String(html ?? ''))
    await shell.openPath(file)
  })

  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  // 执行 Agent 真连通检测：每次启动后台测一次（线路 → 模型），不阻塞界面
  void agents.startupCheck()

  disposers.push(
    () => tasks.dispose(),
    () => agents.dispose(),
    () => chat.dispose(),
    () => accounts.dispose()
  )

  app.on('activate', () => {
    if (!mainWindow) mainWindow = createWindow()
  })
})

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  for (const d of disposers.splice(0)) {
    try {
      d()
    } catch (e) {
      console.error('[lizhi] dispose failed', e)
    }
  }
  flushAll()
})
