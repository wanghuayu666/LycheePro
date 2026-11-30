import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../../shared/types'
import { migrateSettings } from '../settingsMigrate'

describe('migrateSettings 常驻上限', () => {
  it('默认不限（0 = 全部启用账号常驻）；开发端口默认 17322', () => {
    expect(DEFAULT_SETTINGS.maxResident).toBe(0)
    expect(DEFAULT_SETTINGS.devPort).toBe(0)
  })
  it('旧版本存盘的默认值（8 / 4，用户没改过）→ 不限', () => {
    expect(migrateSettings({ ...DEFAULT_SETTINGS, maxResident: 8 }).maxResident).toBe(0)
    expect(migrateSettings({ ...DEFAULT_SETTINGS, maxResident: 4 }).maxResident).toBe(0)
  })
  it('用户自己设过的值保留', () => {
    expect(migrateSettings({ ...DEFAULT_SETTINGS, maxResident: 8, maxResidentCustom: true }).maxResident).toBe(8)
  })
})
