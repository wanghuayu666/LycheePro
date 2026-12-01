/**
 * 防风控配置的加载（FIXPLAN #37）：默认表（shared/riskProfile.ts）+ 用户覆盖 userData/lizhi/risk-config.json（可选）。
 * 文件改了重启生效；读失败时用默认表并记日志。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_RISK_CONFIG, mergeRiskConfig, type RiskConfig } from '../../shared/riskProfile'

let cached: RiskConfig | null = null

export function loadRiskConfig(dir: string): RiskConfig {
  const file = join(dir, 'risk-config.json')
  let cfg = DEFAULT_RISK_CONFIG
  try {
    if (existsSync(file)) cfg = mergeRiskConfig(DEFAULT_RISK_CONFIG, JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    console.warn(`[风控] risk-config.json 读取失败，使用默认配置：${String((e as Error)?.message || e)}`)
  }
  cached = cfg
  return cfg
}

/** 当前配置（未加载时返回默认表；单测里不加载即可） */
export function riskConfig(): RiskConfig {
  return cached ?? DEFAULT_RISK_CONFIG
}

/** 单测用：直接设置 */
export function setRiskConfigForTest(cfg: RiskConfig | null): void {
  cached = cfg
}
