import { describe, expect, it } from 'vitest'
import {
  INITIAL_PRESSURE,
  nextPressure,
  parseKernelPressure,
  parseVmCounters,
  PRESSURE_CALM_SAMPLES,
  rawLevel,
  type PressureSample,
  type PressureState,
  type VmCounters
} from './pressure'

const GB = 1024 ** 3
const PAGE = 16384
const TOTAL = 24 * GB
const vm = (compressorGB: number, swapouts = 0): VmCounters => ({ pageSize: PAGE, compressorPages: Math.round((compressorGB * GB) / PAGE), swapouts })
const sample = (compressorGB: number, swapouts = 0, kernel: PressureSample['kernel'] = 'normal'): PressureSample => ({ kernel, vm: vm(compressorGB, swapouts), totalBytes: TOTAL })
const run = (st: PressureState, ss: PressureSample[]): PressureState => ss.reduce(nextPressure, st)

describe('内存压力解析', () => {
  it('sysctl 等级：1 正常 / 2 警告 / 4 严重；无法识别为 null', () => {
    expect(parseKernelPressure('1\n')).toBe('normal')
    expect(parseKernelPressure('2')).toBe('warn')
    expect(parseKernelPressure('4')).toBe('critical')
    expect(parseKernelPressure('')).toBeNull()
    expect(parseKernelPressure(null)).toBeNull()
  })
  it('解析 vm_stat 压缩占用与换出', () => {
    const out = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   105040.
Pages stored in compressor:                   784235.
Pages occupied by compressor:                 411946.
Swapins:                                         212.
Swapouts:                                       1928.
`
    expect(parseVmCounters(out)).toEqual({ pageSize: 16384, compressorPages: 411946, swapouts: 1928 })
    expect(parseVmCounters('garbage')).toBeNull()
  })
})

describe('内存压力等级判定', () => {
  it('原始等级取三个信号中最严重的', () => {
    // 6.3 GB / 24 GB ≈ 26%：正常（本机 11-30 17:00 实测值）
    expect(rawLevel(sample(6.3), null, 'normal')).toBe('normal')
    // 8.4 GB ≈ 35%：警告（11-30 16:47 卡顿时）
    expect(rawLevel(sample(8.4), null, 'normal')).toBe('warn')
    expect(rawLevel(sample(13), null, 'normal')).toBe('critical')
    expect(rawLevel(sample(2, 0, 'critical'), null, 'normal')).toBe('critical')
    expect(rawLevel(sample(2, 0, 'warn'), null, 'normal')).toBe('warn')
    // 换出增量：20 秒内换出 128 MB → 警告；1 GB → 严重
    expect(rawLevel(sample(2, 1000 + (128 * 1024 ** 2) / PAGE), vm(2, 1000), 'normal')).toBe('warn')
    expect(rawLevel(sample(2, 1000 + GB / PAGE), vm(2, 1000), 'normal')).toBe('critical')
    // 全部取不到 → null
    expect(rawLevel({ kernel: null, vm: null, totalBytes: TOTAL }, null, 'normal')).toBeNull()
  })

  it('非 macOS：按空闲比例', () => {
    expect(rawLevel({ kernel: null, vm: null, totalBytes: 100, freeBytes: 50 }, null, 'normal')).toBe('normal')
    expect(rawLevel({ kernel: null, vm: null, totalBytes: 100, freeBytes: 8 }, null, 'normal')).toBe('warn')
    expect(rawLevel({ kernel: null, vm: null, totalBytes: 100, freeBytes: 3 }, null, 'normal')).toBe('critical')
  })

  it('升级立即生效', () => {
    expect(nextPressure(INITIAL_PRESSURE, sample(8.4)).level).toBe('warn')
    expect(nextPressure(INITIAL_PRESSURE, sample(2, 0, 'critical')).level).toBe('critical')
  })

  it('回滞：压缩占比落在解除门槛之上不降级；降级要连续 3 次更低、每次降一级', () => {
    const warn = nextPressure(INITIAL_PRESSURE, sample(8.4))
    // 7.2 GB = 30%：低于进入门槛 33%，但高于解除门槛 28% → 保持警告
    expect(run(warn, Array(5).fill(sample(7.2))).level).toBe('warn')
    // 回到 5 GB：前两次仍是警告，第三次才降
    expect(run(warn, Array(PRESSURE_CALM_SAMPLES - 1).fill(sample(5))).level).toBe('warn')
    expect(run(warn, Array(PRESSURE_CALM_SAMPLES).fill(sample(5))).level).toBe('normal')
    // 严重 → 正常要先经过警告
    const crit = nextPressure(INITIAL_PRESSURE, sample(2, 0, 'critical'))
    expect(run(crit, Array(PRESSURE_CALM_SAMPLES).fill(sample(2))).level).toBe('warn')
    expect(run(crit, Array(PRESSURE_CALM_SAMPLES * 2).fill(sample(2))).level).toBe('normal')
  })

  it('中途再次升高会清零计数', () => {
    const warn = nextPressure(INITIAL_PRESSURE, sample(8.4))
    const s = run(warn, [sample(5), sample(5), sample(8.4), sample(5), sample(5)])
    expect(s.level).toBe('warn')
  })

  it('采样失败保持原状态', () => {
    const warn = nextPressure(INITIAL_PRESSURE, sample(8.4))
    expect(nextPressure(warn, { kernel: null, vm: null, totalBytes: TOTAL }).level).toBe('warn')
  })
})
