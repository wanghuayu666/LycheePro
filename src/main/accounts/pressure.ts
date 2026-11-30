/**
 * 系统内存压力等级（纯函数，便于单测；FIXPLAN #33 方案 2）。
 *
 * 取代旧的「可用内存 < 2 GB」单一门槛（macOS 有压缩内存，可用量几乎降不到 2 GB，门槛形同虚设）。
 * 每 20 秒采样一次，综合三个信号，取最严重者：
 *  - 内核压力等级 sysctl kern.memorystatus_vm_pressure_level：1 正常 / 2 警告 / 4 严重；
 *  - 压缩器占用（vm_stat「Pages occupied by compressor」× 页大小）占物理内存的比例；
 *  - 两次采样间的换出（Swapouts 增量 × 页大小）。
 * 回滞：升级立即生效；降级要连续 3 次采样（约 60 秒）都更低才降，且压缩占比用更低的解除门槛，避免来回翻。
 * 非 macOS：用 os.freemem / os.totalmem 的空闲比例近似。
 */

export type PressureLevel = 'normal' | 'warn' | 'critical'

export const PRESSURE_SAMPLE_MS = 20_000
/** 降级需要连续多少次更低的采样 */
export const PRESSURE_CALM_SAMPLES = 3

/** 压缩器占用 / 物理内存：进入与解除门槛 */
export const COMPRESSOR_WARN = 0.33
export const COMPRESSOR_WARN_RELEASE = 0.28
export const COMPRESSOR_CRITICAL = 0.5
export const COMPRESSOR_CRITICAL_RELEASE = 0.42
/** 一个采样周期内换出的字节数 */
export const SWAPOUT_WARN_BYTES = 64 * 1024 ** 2
export const SWAPOUT_CRITICAL_BYTES = 512 * 1024 ** 2
/** 非 macOS：空闲比例 */
export const FREE_WARN = 0.1
export const FREE_CRITICAL = 0.05

const RANK: Record<PressureLevel, number> = { normal: 0, warn: 1, critical: 2 }
const BY_RANK: PressureLevel[] = ['normal', 'warn', 'critical']

export function maxLevel(a: PressureLevel, b: PressureLevel): PressureLevel {
  return RANK[a] >= RANK[b] ? a : b
}

/** sysctl -n kern.memorystatus_vm_pressure_level 的输出 → 等级；无法识别返回 null */
export function parseKernelPressure(text: string | null | undefined): PressureLevel | null {
  const n = Number(String(text ?? '').trim())
  if (!Number.isFinite(n) || n <= 0) return null
  if (n >= 4) return 'critical'
  if (n >= 2) return 'warn'
  return 'normal'
}

export interface VmCounters {
  pageSize: number
  /** 压缩器实际占用的页数 */
  compressorPages: number
  /** 开机以来累计换出页数 */
  swapouts: number
}

/** 解析 macOS vm_stat 输出；页大小或压缩器占用缺失时返回 null */
export function parseVmCounters(text: string): VmCounters | null {
  const ps = /page size of (\d+) bytes/.exec(text)
  const pageSize = ps ? Number(ps[1]) : NaN
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null
  const get = (label: string): number | null => {
    const m = new RegExp(`^"?${label}"?:\\s+(\\d+)`, 'm').exec(text)
    return m ? Number(m[1]) : null
  }
  const compressorPages = get('Pages occupied by compressor')
  if (compressorPages === null) return null
  return { pageSize, compressorPages, swapouts: get('Swapouts') ?? 0 }
}

export interface PressureSample {
  /** 内核等级（取不到为 null） */
  kernel: PressureLevel | null
  /** 本次 vm_stat 计数（取不到为 null） */
  vm: VmCounters | null
  /** 物理内存字节数 */
  totalBytes: number
  /** 非 macOS：空闲字节数（macOS 不用） */
  freeBytes?: number | null
}

export interface PressureState {
  level: PressureLevel
  /** 连续更低采样次数 */
  calm: number
  /** 上一次的 vm 计数（算换出增量） */
  lastVm: VmCounters | null
}

export const INITIAL_PRESSURE: PressureState = { level: 'normal', calm: 0, lastVm: null }

/**
 * 单次采样的原始等级。cur 用来选压缩占比的门槛（已在该等级时用更低的解除门槛，形成回滞）。
 * 所有信号都取不到时返回 null（保持原状态）。
 */
export function rawLevel(s: PressureSample, lastVm: VmCounters | null, cur: PressureLevel): PressureLevel | null {
  let level: PressureLevel | null = s.kernel
  const bump = (l: PressureLevel): void => {
    level = level ? maxLevel(level, l) : l
  }
  if (s.vm && s.totalBytes > 0) {
    const ratio = (s.vm.compressorPages * s.vm.pageSize) / s.totalBytes
    const critAt = cur === 'critical' ? COMPRESSOR_CRITICAL_RELEASE : COMPRESSOR_CRITICAL
    const warnAt = cur === 'normal' ? COMPRESSOR_WARN : COMPRESSOR_WARN_RELEASE
    bump(ratio >= critAt ? 'critical' : ratio >= warnAt ? 'warn' : 'normal')
    if (lastVm && lastVm.pageSize === s.vm.pageSize && s.vm.swapouts >= lastVm.swapouts) {
      const out = (s.vm.swapouts - lastVm.swapouts) * s.vm.pageSize
      bump(out >= SWAPOUT_CRITICAL_BYTES ? 'critical' : out >= SWAPOUT_WARN_BYTES ? 'warn' : 'normal')
    }
  } else if (typeof s.freeBytes === 'number' && Number.isFinite(s.freeBytes) && s.totalBytes > 0) {
    const free = s.freeBytes / s.totalBytes
    bump(free < FREE_CRITICAL ? 'critical' : free < FREE_WARN ? 'warn' : 'normal')
  }
  return level
}

/** 带回滞的状态推进：升级立即；降级需连续 PRESSURE_CALM_SAMPLES 次更低，每次只降一级 */
export function nextPressure(prev: PressureState, s: PressureSample): PressureState {
  const raw = rawLevel(s, prev.lastVm, prev.level)
  const lastVm = s.vm ?? prev.lastVm
  if (raw === null) return { ...prev, lastVm }
  if (RANK[raw] > RANK[prev.level]) return { level: raw, calm: 0, lastVm }
  if (RANK[raw] === RANK[prev.level]) return { level: prev.level, calm: 0, lastVm }
  const calm = prev.calm + 1
  if (calm >= PRESSURE_CALM_SAMPLES) return { level: BY_RANK[RANK[prev.level] - 1], calm: 0, lastVm }
  return { level: prev.level, calm, lastVm }
}

export const PRESSURE_LABEL: Record<PressureLevel, string> = { normal: '正常', warn: '警告', critical: '严重' }
