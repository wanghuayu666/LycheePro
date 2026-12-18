/**
 * AccountHost —— 每个网页 AI 账号一个常驻 WebContentsView（移植自参考工程 workerHost.ts，按荔枝契约重写）。
 *
 *  - 分区 persist:lz-<id>：新增账号是全新的空分区，用户在原网页里自己登录，应用不代填密码
 *  - backgroundThrottling:false；不显示且不空闲时视图挂在隐藏的 parking 窗口（paintWhenInitiallyHidden=false）里运行；
 *    show(id, bounds) 时挂到主窗口指定区域，bounds=null 收回
 *  - 空闲节流（idle.ts）：不在生成、原网页没显示、最近 10 秒无捕获活动时开启后台节流 + 视图不可见 + 暂停装饰动画，
 *    并把视图从停车窗口摘下（mount.ts，FIXPLAN #33；webContents 保留，不销毁、不重载、登录态保留）；
 *    发送 / 捕获 / 截图 / 显示前在同一入口（leaveIdle）立即挂回并恢复；回合未收尾（turn_final 前）绝不节流、绝不摘下
 *  - 热 / 暖 / 冷三档（tiers.ts，FIXPLAN #34，取代 residency.ts）：热 = 显示中 / 回复中，永远有网页；
 *    暖 = 网页活着但已节流摘下，默认最多 4 个（内存压力 warn 2 个、critical 0 个，pressure.ts 20 秒采样带回滞）；
 *    冷 = 销毁视图只留分区登录数据。闲置 10 分钟的暖账号降冷；同平台同出口（代理配置相同）只暖 1 个；
 *    冷→暖只在用户意图预热（prewarm：@ 选中 / 侧栏选中，去抖 300ms）时发生，预热并发 2、排队；冷→热（发送 / 显示）立即。
 *    探测、登录复查、/eval 不唤醒冷账号；冷账号每 30 分钟轮流短暂唤醒 1 个做登录态检查（设置可关），检查完立即回冷
 *  - 干净 Chrome UA；所有域名的 Client Hints 与页面内 userAgentData 与 UA 一致（browserIdentity.ts，FIXPLAN #36）；
 *    Google 登录走 UA 守卫，弹窗在同分区应用内子窗口打开
 *  - 分区独占（partitionLock.ts）：另一程序（如旧荔枝）正在用同一账号的登录数据时，该账号置为异常、不加载网页
 *  - 登录态定时复查每个账号最多 30 分钟一次（显示中的原网页除外）；事件触发的检测（导航、cookie 变化）照常
 *  - 登录检测：cookie 规则 + 页面探针；cookie 变化 / 导航后重新检测
 *  - CapUp/CapDown：preload 通过 CAP_CH.up 上报，按 sender.id 找到账号分发给订阅者
 */
import { clampLabel } from '../../shared/labels'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { freemem, totalmem } from 'node:os'
import {
  app,
  BrowserWindow,
  ipcMain,
  Notification,
  session as electronSession,
  shell,
  WebContentsView,
  type IpcMainEvent,
  type Rectangle,
  type Session,
  type WebContents
} from 'electron'
import type { AccountNavAction, AccountNetInput, ViewBounds } from '@shared/api'
import { CAP_CH, type CapDown, type CapUp } from '@shared/capture'
import { PLATFORM_HOME, PLATFORM_LABEL, type AccountInfo, type AccountRisk, type AccountStatus, type AppSettings, type Platform } from '@shared/types'
import { profileOf, regionOf, RISK_HOLD_MS, severityOf, webrtcPolicyFor, type RiskKind } from '../../shared/riskProfile'
import { riskConfig } from '../risk/riskConfig'
import type { IAccountHost } from '../contracts'
import { emit, handle } from '../ipc'
import { dataDir, JsonDoc, writeJsonNow } from '../store/jsonStore'
import { attachGoogleOAuthWebContentsGuard, installGoogleOAuthHeaderGuard } from './googleOAuthUaGuard'
import { acceptLanguageFor, applyPageIdentity, buildChromeClientHints, chromeDefaultLanguages, installSessionIdentity, pagePermissionAllowed, updatePageIdentity, type PageIdentityOptions, type SessionIdentity } from './browserIdentity'
import { exitGeoFrom, normalizeLocale, normalizeTimezone, type ExitGeo } from './netIdentity'
import { PartitionLocks } from './partitionLock'
import { AUTH_COOKIE_RULES, cleanIdentity, decideLogin, findDuplicateAccount, isAuthCookieName, LOGIN_PAGE_URL, type LoginProbeResult, type LoginState } from './loginDetect'
import { buildLoginProbeScript } from './loginProbe'
import { maskProxyUrl, requireValidProxyUrl, restoreMaskedPassword, toElectronProxy, type ElectronProxyPlan } from './proxy'
import {
  computeStatus,
  holdActive,
  isPlatform,
  riskText,
  normalizeAccountsFile,
  partitionFor,
  type AccountsFile,
  type RunStatus,
  type StoredAccount
} from './status'
import { cleanUserAgent } from './userAgent'
import { pickColdCheck, planTiers, type Tier } from './tiers'
import {
  IDLE_PAUSE_CSS,
  IDLE_PAUSE_JS,
  IDLE_RESUME_JS,
  IDLE_GRACE_MS,
  idleDecision,
  isActivityUp,
  nextOpenTurn
} from './idle'
import { mountOps, needsFrame, type MountState } from './mount'
import {
  INITIAL_PRESSURE,
  nextPressure,
  parseKernelPressure,
  parseVmCounters,
  PRESSURE_LABEL,
  type PressureSample,
  type PressureState
} from './pressure'

export interface AccountHostOptions {
  getHostWindow: () => BrowserWindow | null
  workerPreloadPath: string
  settings: () => AppSettings
}

interface Runtime {
  login: LoginState | null
  run?: { status: RunStatus; text?: string; cooldownUntil?: number }
  cooldownTimer?: ReturnType<typeof setTimeout>
  loginTimer?: ReturnType<typeof setTimeout>
  checking?: Promise<void>
  lastUsed: number
  /** 最后一次登录检测结论（视图销毁后保留，供冷账号显示 / 选号） */
  lastLogin?: LoginState | null
}

interface Managed {
  id: string
  view: WebContentsView
  wc: WebContents
  parent: BrowserWindow | null
  visible: boolean
  loading: boolean
  crashed: boolean
  popups: Set<BrowserWindow>
  /** 首次加载完成（或失败）后 resolve */
  ready: Promise<void>
  /** 空闲节流中 */
  idle: boolean
  /** 空闲时注入的暂停动画样式（removeInsertedCSS 用） */
  idleCss?: string
  idleTimer?: ReturnType<typeof setTimeout>
  /** 最近一次捕获活动 */
  lastActivity: number
  /** 未收尾回合（turn_start 后、turn_final 前） */
  openTurn: string | null
  /** 进行中的截图数 */
  capturing: number
  /** 挂载状态：主窗口 / 停车窗口 / 摘下（空闲） */
  mount: MountState
  /** 首次加载已完成（未完成 = 唤醒中） */
  loadedOnce: boolean
  /** 最近一次 did-finish-load 的时间（区分「加载」与真实捕获活动） */
  loadedAt: number
  /** 真实使用活动（发送 / 捕获 / 截图 / 显示 / 创建时的使用意图）：决定暖账号何时降冷；登录态检查不算 */
  activeAt: number
}

const PARK_SIZE = { width: 1280, height: 900 }
const LOGIN_CHECK_TICK_MS = 20_000
const PROBE_TIMEOUT_MS = 8_000
const ENSURE_TIMEOUT_MS = 30_000
/** prewarm 去抖 */
const PREWARM_DEBOUNCE_MS = 300
/** 冷账号登录态检查：间隔 / 加载完多久后检测 / 单次最长 */
const COLD_CHECK_EVERY_MS = 30 * 60_000
const COLD_CHECK_SETTLE_MS = 8_000
const COLD_CHECK_MAX_MS = 60_000
/** 未登录 / 无法确认的常驻账号定时复查间隔（与冷检一致；原网页显示中时不限） */
const LOGIN_RECHECK_MS = 30 * 60_000
/** 别的程序占用账号分区的检查间隔 */
/** 别的程序是否在用同一分区：每分钟查一次（lsof 一次查完全部账号；FIXPLAN #37 P1-8） */
const FOREIGN_LOCK_CHECK_MS = 60_000
/** 空闲暂停脚本在独立的隔离 world 里执行（不在页面 window 上留任何变量） */
const IDLE_WORLD_ID = 1999
/** 关掉网页里的所有窗口拖拽区（用户级样式 + !important，优先于网页自己的 !important） */
const NO_DRAG_CSS = '*,*::before,*::after{-webkit-app-region:no-drag !important;app-region:no-drag !important}'

function live(wc: WebContents | undefined | null): WebContents | null {
  try {
    return wc && !wc.isDestroyed() ? wc : null
  } catch {
    return null
  }
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function sameHost(a: string, b: string): boolean {
  try {
    return isHttpUrl(a) && new URL(a).hostname === new URL(b).hostname
  } catch {
    return false
  }
}

function normalizeBounds(b: ViewBounds): Rectangle {
  const n = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : d)
  return { x: n(b?.x, 0), y: n(b?.y, 0), width: Math.max(1, n(b?.width, 800)), height: Math.max(1, n(b?.height, 600)) }
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(fallback)
      }
    )
  })
}

export class AccountHost implements IAccountHost {
  private readonly doc: JsonDoc<AccountsFile>
  private readonly views = new Map<string, Managed>()
  private readonly byWcId = new Map<number, string>()
  private readonly rt = new Map<string, Runtime>()
  private readonly upSubs = new Set<(accountId: string, msg: CapUp) => void>()
  private readonly loginOnCreate = new Set<string>()
  /** 出口探测串行队列（临时分区共用） */
  private probeChain: Promise<unknown> = Promise.resolve()
  /** 冷唤醒直接打开的地址（本会话的原网页线程），省掉「先开首页再跳线程」的一次整页加载（FIXPLAN #37 P1-8） */
  private readonly wakeUrl = new Map<string, string>()
  private readonly preparedSessions = new WeakSet<Session>()
  private readonly cookieWatched = new Set<string>()
  private readonly proxyCreds = new Map<string, ElectronProxyPlan['credentials']>()
  private readonly proxyAuthTries = new Map<number, number>()
  private parking: BrowserWindow | null = null
  private shownId: string | null = null
  /** 正在为真实使用（发送 / 截图 / 新建 / 重载）唤醒的账号：引用计数，期间算热 */
  private readonly pins = new Map<string, number>()
  private disposed = false
  private started = false
  private tick: ReturnType<typeof setInterval> | null = null
  private changedTimer: ReturnType<typeof setTimeout> | null = null
  /** 系统内存压力（normal / warn / critical，带回滞） */
  private pressure: PressureState = INITIAL_PRESSURE
  /** 用户意图预热：账号 → 请求时间 */
  private readonly intent = new Map<string, number>()
  private readonly prewarmTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 排队等预热并发的账号（显示「唤醒中」） */
  private queued = new Set<string>()
  /** 登录态检查中的冷账号 / 各账号上次检查时间 / 上次发起检查的时间 */
  private readonly checking = new Set<string>()
  private readonly lastChecked = new Map<string, number>()
  private lastColdCheckAt = Date.now()
  private memSampling = false
  /** 账号分区独占锁 */
  private readonly locks: PartitionLocks
  /** 各账号最近一次登录检测时间（定时复查限频用） */
  private readonly loginCheckedAt = new Map<string, number>()
  private readonly onCapUp = (event: IpcMainEvent, msg: CapUp): void => this.handleCapUp(event, msg)

  constructor(private readonly opts: AccountHostOptions) {
    const file = join(dataDir(), 'accounts.json')
    const defaultLabel = (p: Platform): string => PLATFORM_LABEL[p]
    this.doc = new JsonDoc<AccountsFile>(file, { version: 1, accounts: [] })
    this.doc.set(normalizeAccountsFile(this.doc.get(), defaultLabel))
    this.locks = new PartitionLocks(app.getPath('userData'), app.getPath('appData'), (t) => console.warn(t))
    ipcMain.on(CAP_CH.up, this.onCapUp)
  }

  // ------------------------------------------------------------------ IAccountHost

  list(): AccountInfo[] {
    return this.stored().map((a) => this.describe(a))
  }

  get(id: string): AccountInfo | undefined {
    const a = this.storedOne(id)
    return a ? this.describe(a) : undefined
  }

  async ensure(id: string, opts: { url?: string } = {}): Promise<WebContents | null> {
    const a = this.storedOne(id)
    if (!a || !a.enabled || this.disposed) return null
    this.start()
    // 冷账号：唤醒时直接打开目标线程（只认本平台站点）
    if (!this.views.has(id) && opts.url && sameHost(opts.url, PLATFORM_HOME[a.platform])) this.wakeUrl.set(id, opts.url)
    if (!this.views.has(id) && this.locks.acquire(id)) {
      this.changed()
      return null
    }
    this.touch(id)
    // 钉住：唤醒 / 等待加载期间算热，不会被任何上限挤掉
    this.pin(id)
    try {
      this.reconcile()
      const m = this.views.get(id)
      if (!m) return null
      const from = m.mount
      // 解除空闲：挂回停车窗口、关节流、设可见（同一入口）
      this.markActive(id)
      if (needsFrame(from, m.mount)) await this.waitFrame(m)
      await withTimeout(m.ready, ENSURE_TIMEOUT_MS, undefined)
      return live(m.wc)
    } finally {
      this.unpin(id)
    }
  }

  /** 账号档位（热 / 暖 / 冷），按此刻的视图与运行状态计算 */
  tierOf(id: string): Tier {
    const m = this.views.get(id)
    if (!m) return 'cold'
    return this.isHot(id, Date.now()) ? 'hot' : 'warm'
  }

  /** 用户意图预热（@ 选中 / 侧栏选中）：去抖 300ms；冷账号排队打开网页，暖 / 热账号只刷新活动时间 */
  prewarm(id: string): void {
    if (this.disposed) return
    const old = this.prewarmTimers.get(id)
    if (old) clearTimeout(old)
    this.prewarmTimers.set(
      id,
      setTimeout(() => {
        this.prewarmTimers.delete(id)
        this.prewarmNow(id)
      }, PREWARM_DEBOUNCE_MS)
    )
  }

  private prewarmNow(id: string): void {
    const a = this.storedOne(id)
    if (!a || !a.enabled || this.disposed) return
    this.start()
    this.touch(id)
    const m = this.views.get(id)
    if (m) m.activeAt = Date.now()
    else this.intent.set(id, Date.now())
    this.reconcile()
    this.changed()
  }

  private pin(id: string): void {
    this.pins.set(id, (this.pins.get(id) ?? 0) + 1)
  }

  private unpin(id: string): void {
    const n = (this.pins.get(id) ?? 1) - 1
    if (n > 0) this.pins.set(id, n)
    else this.pins.delete(id)
  }

  webContents(id: string): WebContents | null {
    return live(this.views.get(id)?.wc)
  }

  session(id: string): Session | null {
    const a = this.storedOne(id)
    if (!a) return null
    return this.prepareSession(a)
  }

  sendDown(id: string, msg: CapDown): void {
    const wc = this.webContents(id)
    if (!wc) {
      console.warn(`[accounts ${id}] sendDown 丢弃：页面未常驻 (${msg.type})`)
      return
    }
    this.touch(id)
    // 下行指令（发送 / 探测 / 收尾…）前先解除空闲节流
    this.markActive(id)
    try {
      wc.send(CAP_CH.down, msg)
    } catch (e) {
      console.warn(`[accounts ${id}] sendDown 失败`, e)
    }
  }

  onUp(cb: (accountId: string, msg: CapUp) => void): () => void {
    this.upSubs.add(cb)
    return () => {
      this.upSubs.delete(cb)
    }
  }

  setStatus(id: string, status: AccountStatus, statusText?: string, cooldownUntil?: number): void {
    if (!this.storedOne(id)) return
    const r = this.runtime(id)
    if (r.cooldownTimer) {
      clearTimeout(r.cooldownTimer)
      r.cooldownTimer = undefined
    }
    if (status === 'loading' || status === 'sleeping' || status === 'disabled') {
      // 这三种由宿主自己计算，外部设置视为清除运行状态
      r.run = undefined
    } else {
      r.run = { status, text: statusText, cooldownUntil: status === 'cooldown' ? cooldownUntil : undefined }
      if (status === 'busy') this.touch(id)
      if (status === 'needs_login') this.scheduleLoginCheck(id, 1500)
      if (status === 'cooldown') {
        const until = cooldownUntil ?? Date.now() + 60_000
        r.run.cooldownUntil = until
        const delay = Math.max(0, until - Date.now())
        r.cooldownTimer = setTimeout(
          () => {
            r.cooldownTimer = undefined
            if (r.run?.status === 'cooldown') r.run = { status: 'ready' }
            this.changed()
          },
          Math.min(delay + 50, 2 ** 31 - 1)
        )
      }
    }
    // 忙碌账号优先常驻
    if (status === 'busy') this.reconcile()
    // 忙碌 → 立即恢复；回到就绪 → 10 秒后进入空闲
    if (status === 'busy') this.markActive(id)
    else this.evalIdle(id)
    this.changed()
  }

  setIdentity(id: string, identity: string): void {
    const clean = cleanIdentity(identity)
    if (!clean) return
    const a = this.storedOne(id)
    if (!a || a.identity === clean) return
    this.patchStored(id, { identity: clean })
    this.changed()
  }

  async capture(id: string, rect?: { x: number; y: number; width: number; height: number }): Promise<Buffer | null> {
    // 空闲中的页面被唤醒后需要一点时间重新合成画面（ensure 会立即解除节流）
    const wasIdle = !!this.views.get(id)?.idle
    const wc = await this.ensure(id)
    const m = this.views.get(id)
    if (!wc || !m) return null
    // 截图期间绝不节流
    m.capturing++
    this.markActive(id)
    try {
      if (wasIdle) await new Promise((res) => setTimeout(res, 200))
      return await this.captureNow(id, wc, m, rect)
    } finally {
      m.capturing = Math.max(0, m.capturing - 1)
      m.lastActivity = Date.now()
      this.evalIdle(id)
    }
  }

  private async captureNow(id: string, wc: WebContents, m: Managed, rect?: { x: number; y: number; width: number; height: number }): Promise<Buffer | null> {
    // 停车状态下保证视图是 1280x900，才能截到完整页面区域
    if (!m.visible) {
      const b = m.view.getBounds()
      if (b.width < PARK_SIZE.width || b.height < PARK_SIZE.height) m.view.setBounds({ x: 0, y: 0, ...PARK_SIZE })
    }
    const vb = m.view.getBounds()
    let r: Rectangle | undefined
    if (rect) {
      const x = Math.max(0, Math.floor(rect.x))
      const y = Math.max(0, Math.floor(rect.y))
      const right = Math.min(vb.width, Math.ceil(rect.x + rect.width))
      const bottom = Math.min(vb.height, Math.ceil(rect.y + rect.height))
      if (right <= x || bottom <= y) return null
      r = { x, y, width: right - x, height: bottom - y }
    }
    const grab = async (): Promise<Buffer | null> => {
      try {
        const img = await wc.capturePage(r, { stayHidden: true, stayAwake: true })
        return img.isEmpty() ? null : img.toPNG()
      } catch (e) {
        console.warn(`[accounts ${id}] capturePage 失败`, e)
        return null
      }
    }
    let png = await grab()
    if (!png && live(wc)) {
      // 隐藏窗口里可能还没有合成帧：强制重绘后再试一次
      wc.invalidate()
      await new Promise((res) => setTimeout(res, 250))
      png = await grab()
    }
    return png
  }

  registerIpc(): void {
    handle('accounts', 'list', () => this.list())
    handle('accounts', 'add', (platform: Platform, label?: string, net?: AccountNetInput) => this.add(platform, label, net))
    handle('accounts', 'remove', (id: string) => this.remove(id))
    handle('accounts', 'setEnabled', (id: string, enabled: boolean) => this.setEnabled(id, enabled))
    handle('accounts', 'rename', (id: string, label: string) => this.rename(id, label))
    handle('accounts', 'reload', (id: string) => this.reload(id))
    handle('accounts', 'show', (id: string, bounds: ViewBounds | null) => this.show(id, bounds))
    handle('accounts', 'setProxy', (id: string, proxy: string | null, extra?: { timezone?: string | null; locale?: string | null }) => this.setProxy(id, proxy, extra))
    handle('accounts', 'detectExit', (id: string, proxy?: string | null) => this.detectExit(id, proxy))
    handle('accounts', 'detectExitFor', (proxy: string | null) => this.detectExitFor(proxy))
    handle('accounts', 'nav', (id: string, action: AccountNavAction, url?: string) => this.nav(id, action, url))
    handle('accounts', 'prewarm', (id: string) => this.prewarm(id))
    handle('accounts', 'resumeAuto', (id: string) => this.resumeAuto(id))
    handle('accounts', 'ackRisk', (id: string) => this.ackRisk(id))
    this.start()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    ipcMain.removeListener(CAP_CH.up, this.onCapUp)
    if (this.tick) clearInterval(this.tick)
    this.tick = null
    if (this.changedTimer) clearTimeout(this.changedTimer)
    this.changedTimer = null
    for (const r of this.rt.values()) {
      if (r.cooldownTimer) clearTimeout(r.cooldownTimer)
      if (r.loginTimer) clearTimeout(r.loginTimer)
    }
    for (const t of this.prewarmTimers.values()) clearTimeout(t)
    this.prewarmTimers.clear()
    for (const id of Array.from(this.views.keys())) this.destroyView(id)
    if (this.parking && !this.parking.isDestroyed()) this.parking.destroy()
    this.parking = null
    this.upSubs.clear()
    this.locks.releaseAll()
    try {
      writeJsonNow(this.doc.file, this.doc.get())
    } catch {
      /* 退出时尽力而为 */
    }
  }

  // ------------------------------------------------------------------ LizhiApi.accounts

  /** 启动：开始定时检查（登录状态、档位）；启动时所有账号都是冷的，用到才唤醒 */
  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.lastColdCheckAt = Date.now()
    // 启动时同步采一次压力：内存已紧张时不先把全部账号建出来
    this.samplePressure(true)
    // 别的程序（旧荔枝等）是否正在用同一账号的登录数据：异步查一次（账号启动时都是冷的，用到前查完）
    void this.checkForeignLocks()
    this.reconcile()
    this.tick = setInterval(() => this.onTick(), LOGIN_CHECK_TICK_MS)
  }

  /** 设置（maxResident）变化后可主动调用；定时器也会周期性调用 */
  applySettings(): void {
    this.reconcile()
  }

  /**
   * 添加账号。net（选填）= 代理 / 时区 / 语言：先校验；填了代理先做一次连通检测（临时分区，不带账号 cookie，12 秒超时；
   * 带认证的代理无法检测，跳过检测直接保存），再在新分区上套好代理——都在首次加载登录页之前。
   * 任何一步失败都不创建账号，错误抛给弹窗显示。
   */
  async add(platform: Platform, label?: string, net?: AccountNetInput): Promise<AccountInfo> {
    if (!isPlatform(platform)) throw new Error(`不支持的平台: ${String(platform)}`)
    const base = PLATFORM_LABEL[platform]
    // 校验（无效直接抛错，不创建）
    const proxy = requireValidProxyUrl(net?.proxy ?? null)
    const plan = toElectronProxy(proxy)
    const timezone = normalizeTimezone(net?.timezone)
    const locale = normalizeLocale(net?.locale)
    if (proxy && !plan.credentials) {
      const probe = await this.probeExit(proxy)
      if (!probe.reachable) throw new Error('代理连不通（12 秒内没有响应），账号未创建。请检查代理地址，或先留空直连')
    }
    const id = randomUUID()
    if (proxy) {
      const ses = electronSession.fromPartition(partitionFor(id))
      try {
        await this.applyProxy(id, ses, plan)
      } catch (e) {
        this.proxyCreds.delete(id)
        void ses.clearStorageData().catch(() => undefined)
        throw new Error(`代理设置失败，账号未创建：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const a: StoredAccount = {
      id,
      platform,
      // 标签名选填，限宽（8 个英文 / 6 个汉字）；不填存平台名，显示时自动用登录邮箱前缀
      label: (typeof label === 'string' && clampLabel(label)) || base,
      enabled: true,
      createdAt: Date.now(),
      ...(proxy ? { proxy } : {}),
      ...(timezone ? { timezone } : {}),
      ...(locale ? { locale } : {})
    }
    if (proxy || timezone || locale) console.warn(`[accounts ${id}] 新账号网络：${proxy ? `代理 ${maskProxyUrl(proxy)}` : '直连'} · ${timezone ?? '系统时区'} · ${locale ?? '系统语言'}`)
    this.doc.update((d) => {
      d.accounts.push(a)
    })
    // 新账号：全新分区，首次加载直接打开平台登录页，由用户自己登录
    this.loginOnCreate.add(a.id)
    this.touch(a.id)
    this.start()
    this.pin(a.id)
    try {
      this.reconcile()
    } finally {
      this.unpin(a.id)
    }
    this.changed()
    return this.describe(a)
  }

  async remove(id: string): Promise<void> {
    const a = this.storedOne(id)
    if (!a) return
    this.destroyView(id)
    const r = this.rt.get(id)
    if (r?.cooldownTimer) clearTimeout(r.cooldownTimer)
    if (r?.loginTimer) clearTimeout(r.loginTimer)
    this.rt.delete(id)
    this.intent.delete(id)
    this.checking.delete(id)
    this.lastChecked.delete(id)
    this.proxyCreds.delete(id)
    this.loginOnCreate.delete(id)
    this.loginCheckedAt.delete(id)
    this.locks.release(id)
    this.doc.update((d) => {
      d.accounts = d.accounts.filter((x) => x.id !== id)
    })
    // 清除该分区全部存储（cookie / localStorage / IndexedDB / 缓存 …）
    try {
      const ses = electronSession.fromPartition(partitionFor(id))
      await Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.clearHostResolverCache()])
    } catch (e) {
      console.warn(`[accounts ${id}] 清除分区存储失败`, e)
    }
    this.reconcile()
    this.changed()
  }

  setEnabled(id: string, enabled: boolean): void {
    const cur = this.storedOne(id)
    if (!cur) throw new Error(`账号不存在: ${id}`)
    this.patchStored(id, { enabled: !!enabled })
    // 封号 / 禁言停用的账号由用户手动启用：保留锁记录（横幅不再弹），仍不参与自动使用，直到点「恢复自动使用」
    if (enabled && cur.riskLock?.level === 'ban') {
      this.patchStored(id, { riskLock: { ...cur.riskLock, ackAt: cur.riskLock.ackAt ?? Date.now() }, autoPaused: true })
      console.warn(`[风控] ${cur.platform} ${cur.label} 用户手动启用（之前：${cur.riskLock.reason}）`)
    }
    if (!enabled) {
      this.destroyView(id)
      const r = this.runtime(id)
      r.run = undefined
      r.login = null
      r.lastLogin = null
      this.intent.delete(id)
      this.checking.delete(id)
    }
    this.reconcile()
    this.changed()
  }

  /* ------------------------------------------------------------------ 风控锁（FIXPLAN #37） */

  /**
   * 记下风控信号并处置（所有平台同一套）：
   *  - 封号 / 禁言（ban）→ 账号永久停用（enabled=false），到期也不自动恢复，只能用户手动启用；
   *  - 风控挑战 / 验证码 / 限流（hold）→ 停止该账号所有自动用途 24 小时，期间手动消息也先提示去原网页处理；
   * 两者都会让账号退出自动使用（轮询 / 广播 / 派单），直到用户点「恢复自动使用」。弹系统通知（同一锁不重复弹）。
   * 返回新的锁；已有更重 / 相同的锁时返回 null。
   */
  applyRisk(id: string, hit: { kind: RiskKind; reason: string; until?: number; evidence?: string; simulated?: boolean }): AccountRisk | null {
    const a = this.storedOne(id)
    if (!a) return null
    const now = Date.now()
    const level = severityOf(hit.kind)
    const prev = a.riskLock
    if (prev) {
      if (prev.level === 'ban' && !a.enabled) return null
      if (level === 'hold' && prev.level === 'hold' && holdActive(prev, now) && prev.kind === hit.kind) return null
    }
    const lock: AccountRisk = {
      level,
      kind: hit.kind,
      reason: hit.reason.slice(0, 200),
      at: now,
      ...(hit.until ? { until: hit.until } : {}),
      ...(level === 'hold' ? { holdUntil: now + RISK_HOLD_MS } : {}),
      ...(hit.evidence ? { evidence: hit.evidence.slice(0, 200) } : {}),
      ...(hit.simulated ? { simulated: true } : {})
    }
    this.patchStored(id, { riskLock: lock, autoPaused: true, ...(level === 'ban' ? { enabled: false } : {}) })
    if (level === 'ban') {
      this.destroyView(id)
      const r = this.runtime(id)
      r.run = undefined
      this.intent.delete(id)
      this.checking.delete(id)
    }
    // 用户手动启用后平台仍报同一禁言（同一到期时间）：照样停用，但不重复弹横幅 / 通知
    const repeat = !!prev && prev.level === 'ban' && level === 'ban' && prev.kind === lock.kind && (prev.until ?? 0) === (lock.until ?? 0) && !!prev.ackAt
    if (repeat) this.patchStored(id, { riskLock: { ...lock, ackAt: prev!.ackAt } })
    console.warn(`[风控] ${a.platform} ${a.label} ${level === 'ban' ? '永久停用' : '暂停自动用途 24 小时'}：${lock.reason}${lock.evidence ? `（${lock.evidence}）` : ''}${hit.simulated ? '（本地模拟）' : ''}${repeat ? '（同一禁言，已提示过）' : ''}`)
    if (!repeat) this.notifyRisk(a, lock)
    this.reconcile()
    this.changed()
    return lock
  }

  /** 「疑似」通知节流：每账号每小时最多一次 */
  private readonly suspectNotifiedAt = new Map<string, number>()

  /**
   * 疑似封号 / 禁言（FIXPLAN #38）：只有一个非决定性信号，10 分钟内没有第二个独立信号确认 → 不停用、不退出自动使用，
   * 只记日志 + 系统通知提示（每账号每小时最多一次）。
   */
  suspectRisk(id: string, hit: { kind: RiskKind; reason: string; evidence?: string; endpoint?: string }): void {
    const a = this.storedOne(id)
    if (!a) return
    console.warn(`[风控] ${a.platform} ${a.label} 疑似：${hit.reason}（${hit.evidence ?? hit.kind}${hit.endpoint ? ` @ ${hit.endpoint}` : ''}）——单一信号，未停用；10 分钟内若有第二个独立信号才停用`)
    const now = Date.now()
    if (now - (this.suspectNotifiedAt.get(id) ?? 0) < 60 * 60_000) return
    this.suspectNotifiedAt.set(id, now)
    try {
      if (!Notification.isSupported()) return
      new Notification({
        title: `荔枝Pro · ${PLATFORM_LABEL[a.platform]} · ${a.label} 疑似风控（未停用）`,
        body: `${hit.reason}。只有一个信号，账号照常可用；若原网页确有封禁 / 禁言提示，请在侧栏手动停用。`,
        silent: true
      }).show()
    } catch (e) {
      console.warn('[风控] 系统通知失败', String((e as Error)?.message || e))
    }
  }

  private notifyRisk(a: StoredAccount, lock: AccountRisk): void {
    try {
      if (!Notification.isSupported()) return
      const who = `${PLATFORM_LABEL[a.platform]} · ${a.label}`
      new Notification({
        title: lock.level === 'ban' ? `荔枝Pro · ${who} 已停用（风控）` : `荔枝Pro · ${who} 暂停自动使用`,
        body: riskText(lock),
        silent: false
      }).show()
    } catch (e) {
      console.warn('[风控] 系统通知失败', String((e as Error)?.message || e))
    }
  }

  /** 用户手动恢复自动使用：清 hold 锁与「退出自动使用」；高风险平台记下用户放开。封号停用的要先手动启用 */
  resumeAuto(id: string): void {
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    if (!a.enabled) throw new Error('账号已停用：请先确认原网页已恢复正常，再手动启用')
    const high = profileOf(a.platform, riskConfig()).riskLevel === 'high'
    this.patchStored(id, { autoPaused: false, riskLock: undefined, ...(high ? { autoAllowed: true } : {}) })
    const r = this.runtime(id)
    if (r.run?.status === 'cooldown') r.run = undefined
    console.warn(`[风控] ${a.platform} ${a.label} 用户手动恢复自动使用${a.riskLock ? `（之前：${a.riskLock.reason}）` : ''}`)
    this.changed()
  }

  ackRisk(id: string): void {
    const a = this.storedOne(id)
    if (!a?.riskLock || a.riskLock.ackAt) return
    this.patchStored(id, { riskLock: { ...a.riskLock, ackAt: Date.now() } })
    this.changed()
  }

  /** 视图是否挂在某个窗口上（主窗口或停车窗口；摘下的空闲视图不算）——焦点仿真只在这时开启（FIXPLAN #37 P1-9） */
  isAttached(id: string): boolean {
    const m = this.views.get(id)
    return !!m && live(m.wc) !== null && m.mount !== 'detached'
  }

  /** 视图是否在主窗口里显示 */
  isShown(id: string): boolean {
    return !!this.views.get(id)?.visible
  }

  rename(id: string, label: string): void {
    if (!this.storedOne(id)) throw new Error(`账号不存在: ${id}`)
    // 清空 = 回到自动（登录邮箱前缀）
    const clean = (typeof label === 'string' && clampLabel(label)) || PLATFORM_LABEL[this.storedOne(id)!.platform]
    this.patchStored(id, { label: clean })
    this.changed()
  }

  reload(id: string): void {
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    if (!a.enabled) throw new Error('账号已停用')
    const m = this.views.get(id)
    const wc = live(m?.wc)
    const r = this.runtime(id)
    r.run = undefined
    if (!m || !wc || m.crashed) {
      this.destroyView(id)
      this.touch(id)
      this.pin(id)
      try {
        this.reconcile()
      } finally {
        this.unpin(id)
      }
    } else {
      const url = wc.getURL()
      if (url && isHttpUrl(url)) wc.reload()
      else void wc.loadURL(PLATFORM_HOME[a.platform]).catch(() => {})
    }
    this.changed()
  }

  show(id: string, bounds: ViewBounds | null): void {
    if (!bounds) {
      this.hide(id)
      return
    }
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    if (!a.enabled) throw new Error('账号已停用，请先启用')
    const host = this.opts.getHostWindow()
    if (!host || host.isDestroyed()) throw new Error('主窗口不可用')
    this.start()
    if (this.shownId && this.shownId !== id) this.hide(this.shownId)
    this.shownId = id
    this.touch(id)
    this.reconcile()
    const m = this.views.get(id)
    if (!m) throw new Error('无法创建账号页面')
    // 用户切到原网页：先解除空闲节流、恢复动画
    this.markActive(id)
    this.setMount(m, 'host', host)
    m.view.setBounds(normalizeBounds(bounds))
    m.view.setVisible(true)
    m.visible = true
    if (this.runtime(id).login !== 'logged_in') this.scheduleLoginCheck(id, 250)
    this.changed()
  }

  /**
   * 账号网络身份：代理 + 出口时区 / 语言（FIXPLAN #38）。extra 不传时时区 / 语言不变；传 null / 空串 = 恢复系统值。
   * 生效：会话请求头（Accept-Language）、页面 CDP（时区 / 语言 / navigator.languages）、WebRTC 策略（有代理时只走代理），然后重载页面。
   */
  async setProxy(id: string, proxy: string | null, extra?: { timezone?: string | null; locale?: string | null }): Promise<void> {
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    const restored = restoreMaskedPassword(proxy, a.proxy)
    const normalized = requireValidProxyUrl(restored)
    const plan = toElectronProxy(normalized) // 先校验（不支持的组合直接抛错，不落盘）
    const patch: Partial<StoredAccount> = { proxy: normalized }
    if (extra && 'timezone' in extra) patch.timezone = normalizeTimezone(extra.timezone) // 无效抛错
    if (extra && 'locale' in extra) patch.locale = normalizeLocale(extra.locale)
    this.patchStored(id, patch)
    const ses = electronSession.fromPartition(partitionFor(id))
    const cur = this.storedOne(id)
    if (cur && this.preparedSessions.has(ses)) installSessionIdentity(ses, this.identityFor(cur, ses))
    const live0 = this.webContents(id)
    if (cur && live0) {
      try {
        live0.setWebRTCIPHandlingPolicy(webrtcPolicyFor(!!cur.proxy))
      } catch {
        /* ignore */
      }
      await updatePageIdentity(live0, this.identityFor(cur, ses), this.pageOptsFor(cur)).catch(() => undefined)
    }
    await this.applyProxy(id, ses, plan)
    try {
      await ses.closeAllConnections()
    } catch {
      /* 旧版本无此方法时忽略 */
    }
    const wc = this.webContents(id)
    if (wc) {
      const url = wc.getURL()
      if (url && isHttpUrl(url)) wc.reload()
    }
    this.changed()
  }

  // ------------------------------------------------------------------ 存储

  private stored(): StoredAccount[] {
    return this.doc.get().accounts
  }

  private storedOne(id: string): StoredAccount | undefined {
    return this.doc.get().accounts.find((a) => a.id === id)
  }

  private patchStored(id: string, patch: Partial<StoredAccount>): void {
    this.doc.update((d) => {
      const i = d.accounts.findIndex((a) => a.id === id)
      if (i < 0) return
      const next: StoredAccount = { ...d.accounts[i], ...patch }
      if (!next.proxy) delete next.proxy
      if (!next.identity) delete next.identity
      if (!next.timezone) delete next.timezone
      if (!next.locale) delete next.locale
      if (!next.riskLock) delete next.riskLock
      if (!next.autoPaused) delete next.autoPaused
      if (!next.autoAllowed) delete next.autoAllowed
      d.accounts[i] = next
    })
  }

  private runtime(id: string): Runtime {
    let r = this.rt.get(id)
    if (!r) {
      r = { login: null, lastUsed: 0 }
      this.rt.set(id, r)
    }
    return r
  }

  private touch(id: string): void {
    this.runtime(id).lastUsed = Date.now()
  }

  // ------------------------------------------------------------------ 描述 / 事件

  private describe(a: StoredAccount): AccountInfo {
    const m = this.views.get(a.id)
    const r = this.runtime(a.id)
    const dup = a.identity ? findDuplicateAccount(a, this.stored().filter((o) => o.createdAt <= a.createdAt)) : undefined
    const waking = a.enabled && (m ? !m.loadedOnce : this.queued.has(a.id))
    const s = computeStatus({
      enabled: a.enabled,
      resident: !!m,
      crashed: !!m?.crashed,
      loading: !!m?.loading,
      login: m ? r.login : null,
      run: r.run,
      duplicateOf: dup?.label,
      now: Date.now(),
      waking,
      lastLogin: r.lastLogin ?? null,
      blocked: m ? undefined : this.locks.conflictOf(a.id),
      ...(a.riskLock ? { risk: a.riskLock } : {})
    })
    const info: AccountInfo = {
      id: a.id,
      platform: a.platform,
      label: a.label,
      enabled: a.enabled,
      status: s.status,
      visible: !!m?.visible,
      resident: !!m,
      createdAt: a.createdAt,
      tier: a.enabled ? this.tierOf(a.id) : 'cold'
    }
    if (waking) info.waking = true
    if (a.identity) info.identity = a.identity
    if (s.statusText) info.statusText = s.statusText
    if (s.cooldownUntil) info.cooldownUntil = s.cooldownUntil
    const masked = maskProxyUrl(a.proxy)
    if (masked) info.proxy = masked
    if (a.timezone) info.timezone = a.timezone
    if (a.locale) info.locale = a.locale
    const cfg = riskConfig()
    const prof = profileOf(a.platform, cfg)
    info.region = regionOf(a.platform, a.region, cfg)
    info.riskLevel = prof.riskLevel
    if (a.riskLock) info.risk = a.riskLock
    if (a.autoPaused) info.autoOff = 'risk'
    else if (prof.riskLevel === 'high' && !a.autoAllowed) info.autoOff = 'level'
    return info
  }

  /** 合并 50ms 内的多次变化再广播 accounts:changed */
  private changed(): void {
    if (this.changedTimer || this.disposed) return
    this.changedTimer = setTimeout(() => {
      this.changedTimer = null
      if (!this.disposed) emit('accounts:changed', this.list())
    }, 50)
  }

  private onTick(): void {
    if (this.disposed) return
    const now = Date.now()
    this.samplePressure()
    this.maybeColdCheck()
    if (now - this.locks.foreignCheckedAt >= FOREIGN_LOCK_CHECK_MS) void this.checkForeignLocks()
    this.reconcile()
    // 未登录 / 无法确认的账号定期复查（DeepSeek 等不靠 cookie 的平台依赖这里）：每个账号最多 30 分钟一次（与冷检一致），
    // 原网页正在显示（用户可能正在登录）时不限；导航 / cookie 变化触发的检测照常
    for (const [id, m] of this.views) {
      const r = this.runtime(id)
      if (r.login === 'logged_in' && r.run?.status !== 'needs_login') continue
      if (!m.visible && now - (this.loginCheckedAt.get(id) ?? 0) < LOGIN_RECHECK_MS) continue
      void this.checkLogin(id)
    }
  }

  /** 查别的程序是否正在用同一账号的登录数据；正在常驻的冲突账号立即关掉网页 */
  private async checkForeignLocks(): Promise<void> {
    try {
      await this.locks.refreshForeign(this.stored().map((a) => a.id))
    } catch (e) {
      console.warn('[分区锁] 检查失败', String(e))
      return
    }
    if (this.disposed) return
    for (const id of Array.from(this.views.keys())) {
      if (this.locks.acquire(id)) {
        console.warn(`[accounts ${id}] 另一程序正在使用此账号，关闭网页`)
        this.destroyView(id)
      }
    }
    this.changed()
  }

  // ------------------------------------------------------------------ 常驻名额

  /** 热：显示中 / 忙碌 / 回合未收尾 / 截图中 / 为真实使用钉住 / 加载后有过捕获活动且不到 10 秒 */
  private isHot(id: string, now: number): boolean {
    if (this.shownId === id || this.pins.has(id)) return true
    if (this.rt.get(id)?.run?.status === 'busy') return true
    const m = this.views.get(id)
    if (!m) return false
    if (m.visible || m.openTurn || m.capturing > 0) return true
    return m.loadedOnce && m.lastActivity > m.loadedAt && now - m.lastActivity < IDLE_GRACE_MS
  }

  private reconcile(): void {
    if (this.disposed || !this.started) return
    const now = Date.now()
    const all = this.stored()
    const busy = new Set<string>()
    const lastActive = new Map<string, number>()
    for (const a of all) {
      if (this.isHot(a.id, now)) busy.add(a.id)
      lastActive.set(a.id, Math.max(this.rt.get(a.id)?.lastUsed ?? 0, this.views.get(a.id)?.activeAt ?? 0))
    }
    const warming = new Set<string>()
    for (const [id, m] of this.views) if (!m.loadedOnce) warming.add(id)
    const st = this.opts.settings()
    const plan = planTiers({
      accounts: all,
      now,
      shownId: this.shownId,
      busy,
      resident: new Set(this.views.keys()),
      warming,
      intent: this.intent,
      lastActive,
      checking: this.checking,
      pressure: this.pressure.level,
      warmLimit: st?.warmLimit,
      maxResident: st?.maxResident
    })
    let mutated = false
    for (const id of plan.destroy) {
      // 防御：热账号（回合未收尾 / 截图 / 发送中）绝不销毁
      if (busy.has(id)) continue
      this.destroyView(id)
      mutated = true
    }
    for (const id of plan.create) {
      const a = this.storedOne(id)
      if (!a || this.views.has(id)) continue
      // 另一程序正在用同一账号的登录数据：不加载（状态显示「另一程序正在使用此账号」）
      if (this.locks.acquire(id)) {
        mutated = true
        continue
      }
      this.createView(a)
      mutated = true
    }
    // 意图已兑现（有网页了）或过期的清掉
    for (const [id, t] of this.intent) if (this.views.has(id) || now - t >= 10 * 60_000) this.intent.delete(id)
    const q = new Set(plan.queued)
    if (q.size !== this.queued.size || [...q].some((id) => !this.queued.has(id))) mutated = true
    this.queued = q
    if (mutated) this.changed()
  }

  /**
   * 冷账号登录态 / 额度检查：每 30 分钟轮流短暂唤醒 1 个。
   * FIXPLAN #37 P1-8：每次检查都是一次无人值守的整页加载，默认关闭（设置 coldCheck=true 才开）；
   * 有风控记录 / 高风险平台的账号永不参与。
   */
  private maybeColdCheck(): void {
    if (this.opts.settings()?.coldCheck !== true || this.checking.size) return
    const now = Date.now()
    if (now - this.lastColdCheckAt < COLD_CHECK_EVERY_MS) return
    this.lastColdCheckAt = now
    const cfg = riskConfig()
    const id = pickColdCheck(
      this.stored().filter((a) => !a.riskLock && !a.autoPaused && profileOf(a.platform, cfg).riskLevel !== 'high'),
      (x) => this.tierOf(x),
      this.lastChecked
    )
    if (!id) return
    this.lastChecked.set(id, now)
    this.checking.add(id)
    console.info(`[accounts ${id}] 冷账号登录态检查：短暂唤醒`)
    // 兜底：加载卡住也按时回冷
    setTimeout(() => this.finishColdCheck(id), COLD_CHECK_MAX_MS)
  }

  /** 检查中账号加载完：等页面上报额度 / 登录信号后检测登录，然后立即回冷（期间若被使用则按热 / 暖保留） */
  private afterColdCheckLoad(id: string): void {
    setTimeout(() => {
      if (!this.checking.has(id)) return
      void this.checkLogin(id).finally(() => this.finishColdCheck(id))
    }, COLD_CHECK_SETTLE_MS)
  }

  private finishColdCheck(id: string): void {
    if (!this.checking.delete(id)) return
    this.reconcile()
    this.changed()
  }

  // ------------------------------------------------------------------ 会话 / 视图

  /** 分区会话准备：干净 UA、Google 登录守卫、代理、cookie 监听（每个会话只做一次） */
  private prepareSession(a: StoredAccount): Session {
    const ses = electronSession.fromPartition(partitionFor(a.id))
    if (this.preparedSessions.has(ses)) return ses
    this.preparedSessions.add(ses)
    const clean = cleanUserAgent(ses.getUserAgent())
    // 语言列表按真 Chrome 的默认规则（zh-CN,zh），而不是 macOS 偏好语言列表（FIXPLAN #37 P2-10）
    ses.setUserAgent(clean, chromeDefaultLanguages(app.getLocale()))
    // 通知 / 定位 / 读剪贴板等权限默认拒绝（Electron 默认全授予，与真 Chrome 不一致）
    ses.setPermissionCheckHandler((_wc, permission) => pagePermissionAllowed(permission))
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(pagePermissionAllowed(permission)))
    // 所有域名的 UA / Sec-CH-UA* 与「同版本 Google Chrome」一致（一个 onBeforeSendHeaders 覆盖全部；Google 守卫复用它）
    installSessionIdentity(ses, this.identityFor(a, ses))
    installGoogleOAuthHeaderGuard(ses)
    try {
      void this.applyProxy(a.id, ses, toElectronProxy(a.proxy))
    } catch (e) {
      console.warn(`[accounts ${a.id}] 代理配置无效，改为直连`, e)
      void this.applyProxy(a.id, ses, { config: { mode: 'direct' } })
    }
    this.watchLoginCookies(a.id, ses, a.platform)
    return ses
  }

  /** 账号的浏览器身份：干净 UA + 同版本 Google Chrome 的 Client Hints；账号设置了语言就按它（与代理出口一致），否则按真 Chrome 默认 */
  private identityFor(a: StoredAccount, ses: Session): SessionIdentity {
    const sysVer = (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion?.()
    const ident: SessionIdentity = {
      userAgent: cleanUserAgent(ses.getUserAgent()),
      hints: buildChromeClientHints(process.versions.chrome, process.platform, process.arch, sysVer)
    }
    if (a.locale) ident.acceptLanguage = acceptLanguageFor(a.locale)
    else ident.pageLanguages = chromeDefaultLanguages(app.getLocale())
    return ident
  }

  /** 页面时区 / 语言覆盖：账号设置了才覆盖（留空 = 系统值） */
  private pageOptsFor(a: StoredAccount): PageIdentityOptions {
    return {
      ...(a.timezone ? { timezone: a.timezone } : {}),
      ...(a.locale ? { locale: a.locale } : {}),
      log: (t) => console.warn(`[accounts ${a.id}] ${t}`)
    }
  }

  /**
   * 检测出口（FIXPLAN #38「按出口填写」）：经该账号的会话（含代理；proxy 参数给了就先临时用它）请求公开的 IP 归属接口，
   * 返回出口国家与时区、建议语言。不经过账号网页，不带账号 cookie。
   */
  async detectExit(id: string, proxy?: string | null): Promise<ExitGeo> {
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    const ses = electronSession.fromPartition(`lizhi-exit-probe-${id.slice(0, 8)}`)
    const raw = proxy === undefined ? a.proxy : restoreMaskedPassword(proxy, a.proxy)
    const plan = toElectronProxy(requireValidProxyUrl(raw))
    await ses.setProxy(plan.config)
    const res = await withTimeout(
      ses.fetch('https://ipinfo.io/json', { headers: { Accept: 'application/json' }, credentials: 'omit', cache: 'no-store' } as RequestInit).then(async (r) => (r.ok ? ((await r.json()) as unknown) : null))
        .catch(() => null),
      12_000,
      null
    )
    const geo = exitGeoFrom(res)
    if (!geo) throw new Error(plan.credentials ? '检测失败：带认证的代理暂不支持出口检测，请手动填写时区与语言' : '检测失败：出口不可达或接口无响应')
    return geo
  }

  /**
   * 检测出口（FIXPLAN #38，不需要账号）：用临时内存分区（不持久化、不带任何账号 cookie）与给定代理请求 IP 归属接口。
   * proxy 为 null / 空 = 直连。带认证的代理无法在这里检测，直接报错提示手动填写。
   */
  async detectExitFor(proxy: string | null): Promise<ExitGeo> {
    const normalized = requireValidProxyUrl(proxy)
    const plan = toElectronProxy(normalized)
    if (plan.credentials) throw new Error('检测失败：带认证的代理暂不支持出口检测，请手动填写时区与语言')
    const r = await this.probeExit(normalized)
    if (!r.geo) throw new Error(r.reachable ? '检测失败：IP 归属接口没有返回位置信息，请手动填写时区与语言' : '检测失败：出口不可达或接口无响应')
    return r.geo
  }

  /** 临时分区探测出口（串行：同一临时分区一次只用一个代理） */
  private probeExit(normalized: string | undefined): Promise<{ reachable: boolean; geo: ExitGeo | null }> {
    const run = async (): Promise<{ reachable: boolean; geo: ExitGeo | null }> => {
      const ses = electronSession.fromPartition('lizhi-exit-probe-new')
      await ses.setProxy(toElectronProxy(normalized).config)
      try {
        await ses.closeAllConnections()
      } catch {
        /* ignore */
      }
      const res = await withTimeout(
        ses
          .fetch('https://ipinfo.io/json', { headers: { Accept: 'application/json' }, credentials: 'omit', cache: 'no-store' } as RequestInit)
          .then(async (r) => ({ body: r.ok ? ((await r.json().catch(() => null)) as unknown) : null }))
          .catch(() => null),
        12_000,
        null
      )
      void ses.clearStorageData().catch(() => undefined)
      return { reachable: !!res, geo: res ? exitGeoFrom(res.body) : null }
    }
    const p = this.probeChain.then(run, run)
    this.probeChain = p.catch(() => undefined)
    return p
  }

  private async applyProxy(id: string, ses: Session, plan: ElectronProxyPlan): Promise<void> {
    if (plan.credentials) this.proxyCreds.set(id, plan.credentials)
    else this.proxyCreds.delete(id)
    try {
      await ses.setProxy(plan.config)
    } catch (e) {
      console.warn(`[accounts ${id}] setProxy 失败`, e)
      throw e instanceof Error ? e : new Error(String(e))
    }
  }

  private watchLoginCookies(id: string, ses: Session, platform: Platform): void {
    if (this.cookieWatched.has(id)) return
    this.cookieWatched.add(id)
    const hasRule = !!AUTH_COOKIE_RULES[platform]
    ses.cookies.on('changed', (_e, cookie) => {
      if (this.disposed || !this.views.has(id)) return
      // 有 cookie 规则的平台只关心登录 cookie；DeepSeek 等任何 cookie 变化都复查一次
      if (hasRule && !isAuthCookieName(platform, cookie.name)) return
      this.scheduleLoginCheck(id, this.loginDelay(id, 1200))
    })
  }

  private ensureParking(): BrowserWindow {
    if (this.parking && !this.parking.isDestroyed()) return this.parking
    const win = new BrowserWindow({
      ...PARK_SIZE,
      show: false,
      skipTaskbar: true,
      title: '荔枝 · 账号后台',
      // 停车窗口从不显示：不为它绘制（减轻 WindowServer 合成负担，FIXPLAN #33）
      paintWhenInitiallyHidden: false,
      webPreferences: { backgroundThrottling: false, sandbox: true, contextIsolation: true }
    })
    win.on('close', (e) => {
      // 停车窗口只在 dispose 时销毁
      if (!this.disposed) e.preventDefault()
    })
    this.parking = win
    return win
  }

  /** 按挂载状态机切换挂载（主窗口 / 停车窗口 / 摘下）；webContents 始终保留 */
  private setMount(m: Managed, to: MountState, host?: BrowserWindow | null): void {
    for (const op of mountOps(m.mount, to)) {
      if (op === 'detach') {
        if (m.parent && !m.parent.isDestroyed()) {
          try {
            m.parent.contentView.removeChildView(m.view)
          } catch {
            /* 已被移除 */
          }
        }
        m.parent = null
        continue
      }
      const target = op === 'attachHost' ? (host ?? this.opts.getHostWindow()) : this.ensureParking()
      if (!target || target.isDestroyed()) continue
      target.contentView.addChildView(m.view)
      m.parent = target
    }
    m.mount = to
  }

  private park(m: Managed): void {
    this.setMount(m, 'parked')
    m.view.setBounds({ x: 0, y: 0, ...PARK_SIZE })
    m.view.setVisible(true)
  }

  /** 从摘下状态挂回后等一帧（rAF；隐藏窗口可能不出帧，最多等 120ms） */
  private async waitFrame(m: Managed): Promise<void> {
    const wc = live(m.wc)
    if (!wc) return
    await withTimeout(
      wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => r(1)))', false).then(() => undefined),
      120,
      undefined
    )
  }

  private hide(id: string): void {
    if (this.shownId === id) this.shownId = null
    const m = this.views.get(id)
    if (!m) return
    this.park(m)
    m.visible = false
    // 收回原网页：10 秒后（且不在生成）进入空闲
    m.lastActivity = Date.now()
    this.evalIdle(id)
    this.changed()
  }

  private createView(a: StoredAccount): Managed {
    const forCheck = this.checking.has(a.id)
    const partition = partitionFor(a.id)
    const ses = this.prepareSession(a)
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: this.opts.workerPreloadPath,
        contextIsolation: true,
        sandbox: false,
        nodeIntegration: false,
        backgroundThrottling: false,
        spellcheck: false
      }
    })
    view.setBackgroundColor('#ffffff')
    const wc = view.webContents
    wc.setBackgroundThrottling(false)
    wc.setUserAgent(ses.getUserAgent())
    // WebRTC 不泄露内网地址 / 其它网卡；配了代理时只走代理（与出口一致，FIXPLAN #38）
    try {
      wc.setWebRTCIPHandlingPolicy(webrtcPolicyFor(!!a.proxy))
    } catch {
      /* ignore */
    }
    let markReady: () => void = () => {}
    const ready = new Promise<void>((res) => (markReady = res))
    const m: Managed = {
      id: a.id,
      view,
      wc,
      parent: null,
      visible: false,
      loading: true,
      crashed: false,
      popups: new Set(),
      ready,
      idle: false,
      lastActivity: Date.now(),
      openTurn: null,
      capturing: 0,
      mount: 'detached',
      loadedOnce: false,
      loadedAt: 0,
      // 登录态检查的唤醒不算使用活动（检查完要立即回冷）
      activeAt: forCheck ? 0 : Date.now()
    }
    this.views.set(a.id, m)
    this.byWcId.set(wc.id, a.id)
    const r = this.runtime(a.id)
    r.login = null

    attachGoogleOAuthWebContentsGuard(wc, ses)
    this.installPopupHandler(wc, partition, m)
    this.installProxyAuth(wc, a.id)

    wc.on('will-navigate', (event, url) => {
      if (!isHttpUrl(url)) event.preventDefault()
    })
    // 网页自带的 app-region:drag（如 ChatGPT 顶栏 header.shell-header-controls）在 WebContentsView 里会变成窗口拖拽区，
    // 吞掉其中按钮的点击。每次文档就绪（每次导航都会触发）注入全局 no-drag；荔枝窗口的拖动由自己的顶栏负责。
    wc.on('dom-ready', () => {
      wc.insertCSS(NO_DRAG_CSS, { cssOrigin: 'user' }).catch(() => undefined)
      // 空闲中整页跳转 / 重载：注入的样式随旧文档消失，重新注入
      if (m.idle) {
        m.idleCss = undefined
        this.applyIdlePause(m)
      }
    })
    wc.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) {
        m.loading = true
        this.changed()
      }
    })
    wc.on('did-finish-load', () => {
      m.loading = false
      m.crashed = false
      const first = !m.loadedOnce
      m.loadedOnce = true
      m.loadedAt = Date.now()
      markReady()
      if (first) {
        // 唤醒完成：放行排队中的预热；登录态检查的账号稍后检测并回冷
        if (this.checking.has(a.id)) this.afterColdCheckLoad(a.id)
        setTimeout(() => this.reconcile(), 0)
      }
      // 加载完给页面 10 秒初始化（注入、样式表预热、排版上报），之后再空闲
      if (!m.idle) {
        m.lastActivity = Date.now()
        m.loadedAt = m.lastActivity
        this.evalIdle(a.id)
      }
      this.changed()
      this.scheduleLoginCheck(a.id, this.loginDelay(a.id, 1500))
    })
    wc.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return // -3 = ERR_ABORTED（被新导航取代）
      m.loading = false
      if (!m.loadedOnce) {
        m.loadedOnce = true
        m.loadedAt = Date.now()
        setTimeout(() => this.reconcile(), 0)
      }
      markReady()
      const rr = this.runtime(a.id)
      rr.run = { status: 'error', text: `页面加载失败：${desc || code}` }
      this.changed()
    })
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
      if (isMainFrame) this.scheduleLoginCheck(a.id, this.loginDelay(a.id, 1500))
    })
    wc.on('did-navigate', () => {
      if (this.views.get(a.id)?.visible && this.runtime(a.id).login !== 'logged_in') this.scheduleLoginCheck(a.id, 300)
    })
    wc.on('render-process-gone', (_e, details) => {
      m.crashed = true
      console.warn(`[accounts ${a.id}] 页面进程退出: ${details.reason}`)
      this.changed()
      if (details.reason !== 'clean-exit') {
        setTimeout(() => {
          if (this.views.get(a.id) === m && live(wc)) {
            m.crashed = false
            wc.reload()
          }
        }, 3000)
      }
    })
    wc.once('destroyed', () => {
      this.byWcId.delete(wc.id)
      this.proxyAuthTries.delete(wc.id)
      if (this.views.get(a.id) === m) {
        this.views.delete(a.id)
        this.changed()
      }
      markReady()
    })

    this.park(m)
    const wake = this.wakeUrl.get(a.id)
    this.wakeUrl.delete(a.id)
    const startUrl = this.loginOnCreate.delete(a.id) ? LOGIN_PAGE_URL[a.platform] : wake ?? PLATFORM_HOME[a.platform]
    // 页面身份（原生 navigator.userAgentData 等）要在第一个请求之前设好；时区 / 语言账号设置了才覆盖（留空 = 系统值）。
    // 不能等 applyPageIdentity() 完成再 loadURL：新建的 WebContents 在第一次 loadURL 之前还没有 renderer，
    // Electron 45（Windows）下此时 webContents.debugger.sendCommand() 的 Promise 会一直不返回，等它就永远
    // 走不到 loadURL，账号一直显示「唤醒中…」。这里只发起、不等待：debugger 已 attach，Emulation 命令在
    // loadURL 之前排进队列，renderer 起来后照常生效。
    void applyPageIdentity(wc, this.identityFor(a, ses), this.pageOptsFor(a)).catch(() => false)
    if (live(wc)) {
      wc.loadURL(startUrl).catch((e: unknown) => {
        // ERR_ABORTED 常见于登录页立即重定向，不算失败
        if (!/ERR_ABORTED|\(-3\)/.test(String(e))) console.warn(`[accounts ${a.id}] 加载失败`, String(e))
      })
    }
    return m
  }

  private destroyView(id: string): void {
    const m = this.views.get(id)
    if (!m) return
    this.views.delete(id)
    if (m.idleTimer) clearTimeout(m.idleTimer)
    m.idleTimer = undefined
    if (this.shownId === id) this.shownId = null
    const r = this.rt.get(id)
    if (r?.loginTimer) {
      clearTimeout(r.loginTimer)
      r.loginTimer = undefined
    }
    if (r) {
      if (r.login) r.lastLogin = r.login
      r.login = null
    }
    for (const p of m.popups) if (!p.isDestroyed()) p.destroy()
    m.popups.clear()
    this.setMount(m, 'detached')
    const wc = live(m.wc)
    if (wc) {
      this.byWcId.delete(wc.id)
      wc.close()
    }
    this.changed()
  }

  /** OAuth 等弹窗在同分区的应用内子窗口打开（不跳系统浏览器、不丢登录态） */
  private installPopupHandler(contents: WebContents, partition: string, m: Managed): void {
    contents.setWindowOpenHandler(({ url }) => {
      if (this.disposed) return { action: 'deny' }
      if (url === 'about:blank' || isHttpUrl(url)) {
        const host = this.opts.getHostWindow()
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 540,
            height: 700,
            minWidth: 420,
            minHeight: 480,
            ...(host && !host.isDestroyed() ? { parent: host } : {}),
            title: '荔枝 · 安全登录窗口',
            autoHideMenuBar: true,
            backgroundColor: '#ffffff',
            webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false }
          }
        }
      }
      if (/^mailto:/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    contents.on('did-create-window', (child) => {
      m.popups.add(child)
      child.once('closed', () => m.popups.delete(child))
      const ses = electronSession.fromPartition(partition)
      installGoogleOAuthHeaderGuard(ses)
      attachGoogleOAuthWebContentsGuard(child.webContents, ses)
      const acct = this.storedOne(m.id)
      if (acct) {
        try {
          child.webContents.setWebRTCIPHandlingPolicy(webrtcPolicyFor(!!acct.proxy))
        } catch {
          /* ignore */
        }
        void applyPageIdentity(child.webContents, this.identityFor(acct, ses), this.pageOptsFor(acct)).catch(() => false)
      }
      this.installPopupHandler(child.webContents, partition, m)
      this.installProxyAuth(child.webContents, m.id)
      child.webContents.on('will-navigate', (event, url) => {
        if (url !== 'about:blank' && !isHttpUrl(url)) event.preventDefault()
      })
      // 弹窗关闭（登录完成）后复查登录
      child.once('closed', () => this.scheduleLoginCheck(m.id, 800))
    })
  }

  /** http/https 代理认证：用保存的用户名密码应答，连续失败 3 次后放弃，避免死循环 */
  private installProxyAuth(wc: WebContents, id: string): void {
    wc.on('login', (event, _details, authInfo, callback) => {
      if (!authInfo.isProxy) return
      const creds = this.proxyCreds.get(id)
      if (!creds) return
      event.preventDefault()
      const tries = (this.proxyAuthTries.get(wc.id) ?? 0) + 1
      this.proxyAuthTries.set(wc.id, tries)
      if (tries > 3) {
        callback()
        this.runtime(id).run = { status: 'error', text: '代理认证失败，请检查用户名密码' }
        this.changed()
        return
      }
      callback(creds.username, creds.password)
    })
    wc.on('did-finish-load', () => this.proxyAuthTries.delete(wc.id))
  }

  // ------------------------------------------------------------------ 空闲节流

  private idleNow(id: string, now = Date.now()): ReturnType<typeof idleDecision> {
    const m = this.views.get(id)
    if (!m) return { idle: false, recheckIn: null }
    return idleDecision({
      now,
      shown: m.visible || this.shownId === id,
      busy: this.rt.get(id)?.run?.status === 'busy',
      capturing: m.capturing,
      openTurn: !!m.openTurn,
      lastActivity: m.lastActivity
    })
  }

  /** 有捕获 / 发送活动：记录时间并立即解除节流 */
  private markActive(id: string): void {
    const m = this.views.get(id)
    if (!m) return
    m.lastActivity = Date.now()
    m.activeAt = m.lastActivity
    if (m.idle) this.leaveIdle(m)
    this.evalIdle(id)
  }

  /** 重新判断是否该空闲；需要时定时复查 */
  private evalIdle(id: string): void {
    const m = this.views.get(id)
    if (!m || this.disposed) return
    if (m.idleTimer) {
      clearTimeout(m.idleTimer)
      m.idleTimer = undefined
    }
    const d = this.idleNow(id)
    if (d.idle) {
      if (!m.idle) this.enterIdle(m)
      return
    }
    if (m.idle) this.leaveIdle(m)
    if (d.recheckIn !== null) {
      m.idleTimer = setTimeout(
        () => {
          m.idleTimer = undefined
          if (this.views.get(id) === m) this.evalIdle(id)
        },
        Math.min(Math.max(50, d.recheckIn + 20), 2 ** 31 - 1)
      )
    }
  }

  private enterIdle(m: Managed): void {
    const wc = live(m.wc)
    if (!wc || m.visible) return
    m.idle = true
    try {
      wc.setBackgroundThrottling(true)
    } catch {
      /* 页面已销毁 */
    }
    // 视图设为不可见后页面变为 hidden，rAF 与动画停止、定时器节流
    try {
      m.view.setVisible(false)
    } catch {
      /* ignore */
    }
    // 再从停车窗口摘下：不占合成层；webContents 保留（空闲 = 无未收尾回合 / 无截图 / 10 秒无捕获，摘下期间不会有网络流捕获）
    this.setMount(m, 'detached')
    this.applyIdlePause(m)
  }

  /** 注入暂停装饰动画的样式 + 暂停页面里的无限循环动画 */
  private applyIdlePause(m: Managed): void {
    const wc = live(m.wc)
    if (!wc) return
    if (!m.idleCss) {
      wc.insertCSS(IDLE_PAUSE_CSS, { cssOrigin: 'user' })
        .then((key) => {
          if (m.idle && !m.idleCss) m.idleCss = key
          else if (live(wc)) void wc.removeInsertedCSS(key).catch(() => undefined)
        })
        .catch(() => undefined)
    }
    wc.executeJavaScriptInIsolatedWorld(IDLE_WORLD_ID, [{ code: IDLE_PAUSE_JS }], false).catch(() => undefined)
  }

  private leaveIdle(m: Managed): void {
    m.idle = false
    const wc = live(m.wc)
    if (!wc) return
    // 先挂回停车窗口（显示原网页时由 show() 直接挂到主窗口），再关节流（Electron 会对已隐藏的页面补发 WasShown），再设回可见
    if (m.mount === 'detached' && this.shownId !== m.id) {
      try {
        this.park(m)
      } catch (e) {
        console.warn(`[accounts ${m.id}] 挂回停车窗口失败`, e)
      }
    }
    try {
      wc.setBackgroundThrottling(false)
    } catch {
      /* ignore */
    }
    try {
      m.view.setVisible(true)
    } catch {
      /* ignore */
    }
    if (m.idleCss) {
      const key = m.idleCss
      m.idleCss = undefined
      void wc.removeInsertedCSS(key).catch(() => undefined)
    }
    wc.executeJavaScriptInIsolatedWorld(IDLE_WORLD_ID, [{ code: IDLE_RESUME_JS }], false).catch(() => undefined)
  }

  /**
   * 采样系统内存压力（macOS：sysctl kern.memorystatus_vm_pressure_level + vm_stat 压缩占用 / 换出增量；其他平台 os.freemem）。
   * sync=true 只在启动时用（两条命令各几毫秒）。
   */
  private samplePressure(sync = false): void {
    if (this.memSampling) return
    const apply = (sample: PressureSample): void => {
      this.memSampling = false
      if (this.disposed) return
      const prev = this.pressure.level
      this.pressure = nextPressure(this.pressure, sample)
      if (prev !== this.pressure.level) {
        console.info(`[accounts] 内存压力：${PRESSURE_LABEL[prev]} → ${PRESSURE_LABEL[this.pressure.level]}`)
        this.reconcile()
      }
    }
    const total = totalmem()
    if (process.platform !== 'darwin') {
      apply({ kernel: null, vm: null, totalBytes: total, freeBytes: freemem() })
      return
    }
    this.memSampling = true
    if (sync) {
      const run = (cmd: string, args: string[]): string | null => {
        try {
          return String(execFileSync(cmd, args, { timeout: 1500 }))
        } catch {
          return null
        }
      }
      const k = run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'])
      const v = run('/usr/bin/vm_stat', [])
      apply({ kernel: parseKernelPressure(k), vm: v ? parseVmCounters(v) : null, totalBytes: total })
      return
    }
    const run = (cmd: string, args: string[]): Promise<string | null> =>
      new Promise((res) => execFile(cmd, args, { timeout: 3000 }, (err, stdout) => res(err ? null : String(stdout))))
    void Promise.all([run('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']), run('/usr/bin/vm_stat', [])]).then(([k, v]) =>
      apply({ kernel: parseKernelPressure(k), vm: v ? parseVmCounters(v) : null, totalBytes: total })
    )
  }

  // ------------------------------------------------------------------ 原网页导航

  /** 正在显示且未登录时缩短登录复查间隔：用户一登录完就刷新状态 */
  private loginDelay(id: string, base: number): number {
    const m = this.views.get(id)
    return m?.visible && this.runtime(id).login !== 'logged_in' ? 250 : base
  }

  /** 原网页导航：后退 / 前进 / 刷新 / 回首页 / 打开本平台的指定地址（同一条对话） */
  nav(id: string, action: AccountNavAction, url?: string): void {
    const a = this.storedOne(id)
    if (!a) throw new Error(`账号不存在: ${id}`)
    const wc = live(this.views.get(id)?.wc)
    if (!wc) return
    const nh = wc.navigationHistory
    if (action === 'back') {
      if (nh.canGoBack()) nh.goBack()
    } else if (action === 'forward') {
      if (nh.canGoForward()) nh.goForward()
    } else if (action === 'reload') {
      wc.reload()
    } else if (action === 'home') {
      void wc.loadURL(PLATFORM_HOME[a.platform]).catch(() => {})
    } else if (action === 'url' && url && isHttpUrl(url)) {
      // 只允许本平台站点；正在生成时不跳走，避免打断回复
      if (new URL(url).hostname !== new URL(PLATFORM_HOME[a.platform]).hostname) return
      if (this.runtime(id).run?.status === 'busy') return
      const strip = (u: string): string => u.replace(/[?#].*$/, '').replace(/\/$/, '')
      if (strip(wc.getURL()) === strip(url)) return
      void wc.loadURL(url).catch(() => {})
    }
  }

  // ------------------------------------------------------------------ 登录检测

  private scheduleLoginCheck(id: string, delayMs: number): void {
    if (this.disposed) return
    const r = this.runtime(id)
    if (r.loginTimer) clearTimeout(r.loginTimer)
    r.loginTimer = setTimeout(() => {
      r.loginTimer = undefined
      void this.checkLogin(id)
    }, delayMs)
  }

  /** cookie（能读 HttpOnly）+ 页面探针合议；识别到账号标识就保存 */
  async checkLogin(id: string): Promise<LoginState | null> {
    const r = this.runtime(id)
    if (r.checking) {
      await r.checking
      return r.login
    }
    const run = async (): Promise<void> => {
      const m = this.views.get(id)
      const wc = live(m?.wc)
      const a = this.storedOne(id)
      if (!m || !wc || !a || m.crashed) return
      this.loginCheckedAt.set(id, Date.now())
      const url = wc.getURL()
      const platform = a.platform
      const rule = AUTH_COOKIE_RULES[platform]
      let cookieNames: string[] | null = null
      if (rule) {
        try {
          const ses = electronSession.fromPartition(partitionFor(id))
          cookieNames = []
          for (const u of rule.urls) for (const c of await ses.cookies.get({ url: u })) cookieNames.push(c.name)
        } catch {
          cookieNames = null
        }
      }
      let probe: LoginProbeResult | null = null
      // 只在平台自己的站点上跑探针（登录中途在 accounts.google.com 等页面时不跑）
      if (!m.loading && isHttpUrl(url) && new URL(url).hostname === new URL(PLATFORM_HOME[platform]).hostname) {
        probe = await withTimeout(
          wc.executeJavaScript(buildLoginProbeScript(platform), false) as Promise<LoginProbeResult | null>,
          PROBE_TIMEOUT_MS,
          null
        )
      }
      if (this.views.get(id) !== m) return
      const verdict = decideLogin(platform, { url, cookieNames, probe })
      const prev = r.login
      r.login = verdict.state
      r.lastLogin = verdict.state
      if (verdict.state === 'logged_in') {
        if (r.run?.status === 'needs_login' || (r.run?.status === 'error' && prev !== 'logged_in')) r.run = undefined
        if (verdict.identity) this.setIdentity(id, verdict.identity)
      } else if (r.run?.status === 'busy') {
        r.run = undefined
      }
      if (prev !== r.login) this.changed()
      // 用户在登录页登录成功后若停在中间页，跳回平台首页
      if (prev !== 'logged_in' && verdict.state === 'logged_in' && verdict.via === 'cookie' && !probe && live(wc) && !wc.isLoading()) {
        const cur = wc.getURL()
        if (!cur || new URL(cur).hostname !== new URL(PLATFORM_HOME[platform]).hostname) void wc.loadURL(PLATFORM_HOME[platform]).catch(() => {})
      }
    }
    r.checking = run()
      .catch((e: unknown) => console.warn(`[accounts ${id}] 登录检测失败`, String(e)))
      .finally(() => {
        r.checking = undefined
      })
    await r.checking
    return r.login
  }

  // ------------------------------------------------------------------ CapUp

  private handleCapUp(event: IpcMainEvent, msg: CapUp): void {
    const id = this.byWcId.get(event.sender.id)
    if (!id || !msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return
    // 只接受主 frame（preload 只在主 frame 运行；防子 frame 冒充）
    const frame = event.senderFrame
    if (frame && frame.frameTreeNodeId !== event.sender.mainFrame.frameTreeNodeId) return
    if (isActivityUp(msg.type)) {
      const m = this.views.get(id)
      if (m) {
        m.openTurn = nextOpenTurn(m.openTurn, msg as { type: string; turnId?: string })
        this.markActive(id)
      }
    }
    if (msg.type === 'hello') this.scheduleLoginCheck(id, 800)
    else if (msg.type === 'identity' && msg.identity) this.setIdentity(id, msg.identity)
    else if (msg.type === 'needs_login') this.scheduleLoginCheck(id, 300)
    for (const cb of this.upSubs) {
      try {
        cb(id, msg)
      } catch (e) {
        console.warn('[accounts] onUp 订阅者出错', e)
      }
    }
  }
}
