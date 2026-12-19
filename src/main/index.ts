/**
 * 荔枝Pro · 主进程入口：装配 设置 / 账号 / 资源 / 对话 / 执行 Agent / 任务 / 开发端口。
 */
import { app, BrowserWindow, dialog, screen, shell } from 'electron'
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
import { flushAll, readJson, writeJson } from './store/jsonStore'
import { Settings } from './store/settings'
import { buildAgentNotice, buildCollabPreamble } from './tasks/preamble'
import { TaskService } from './tasks/taskService'
import { installLogTee } from './risk/logFile'
import { SendLedger } from './risk/ledger'
import { loadRiskConfig } from './risk/riskConfig'
import { dataDir } from './store/jsonStore'
import { MIN_WINDOW_SIZE, initialWindowBounds, parseSavedSize, shouldSaveSize, type Size } from './windowBounds'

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

/** 用户调整过的窗口大小（只存大小，不存位置） */
const windowStateFile = (): string => join(dataDir(), 'window-state.json')

function createWindow(): BrowserWindow {
  // 默认 1412×1008；用户调过大小则用用户的；超出主显示器工作区时按比例缩小；每次在主显示器居中
  let savedSize: Size | null = parseSavedSize(readJson<unknown>(windowStateFile(), null))
  const bounds = initialWindowBounds(savedSize, screen.getPrimaryDisplay().workArea)
  const win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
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
  // 'resized'：用户手动调整窗口大小结束时触发一次；最大化 / 全屏 / 最小化不存
  win.on('resized', () => {
    if (win.isDestroyed()) return
    const [width, height] = win.getSize()
    const next = { width, height }
    if (!shouldSaveSize(next, savedSize, { maximized: win.isMaximized(), fullScreen: win.isFullScreen(), minimized: win.isMinimized() })) return
    savedSize = next
    writeJson(windowStateFile(), next)
  })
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
  // 日志加时间戳并按天保存到 userData/lizhi/logs（保留 30 天），stdout 照旧（FIXPLAN #37 P2-11）
  installLogTee(dataDir('logs'))
  loadRiskConfig(dataDir())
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
  const ledger = new SendLedger(dataDir('ledger'))
  const chat = new ChatService({ accounts, assets, settings: () => settings.get(), preamble, agentNotice, agentNames: () => agents.list().filter((a) => a.enabled).map((a) => a.name), ledger })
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
    // 非 macOS：主窗口关了就该退出。有账号常驻时，隐藏的停车窗口还开着，window-all-closed
    // 不会触发，进程会留在后台变成没有窗口的「幽灵」——再次启动又会被单实例锁直接退掉
    // （用户看到的就是双击后闪一下没了）。
    if (process.platform !== 'darwin') app.quit()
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
