/** 设置迁移（纯函数，便于单测） */
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/types'
import { DEFAULT_DEV_PORT } from '../../shared/app'

const LEGACY_DEV_PORT = 17321

/** 用户没自己设过常驻上限：一律按默认「不限」（旧版本存盘的 8 / 4 都不再生效；只影响读取，下次保存时写回） */
export function migrateSettings(s: AppSettings): AppSettings {
  let out = s
  if (!out.maxResidentCustom && out.maxResident !== DEFAULT_SETTINGS.maxResident) out = { ...out, maxResident: DEFAULT_SETTINGS.maxResident }
  // 从旧版荔枝复制来的设置里开发端口是 17321（旧版在用）：Pro 改用自己的建议端口，避免冲突
  if (out.devPort === LEGACY_DEV_PORT) out = { ...out, devPort: DEFAULT_DEV_PORT }
  return out
}
