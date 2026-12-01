/** 应用设置（常规与安全） */
import { join } from 'node:path'
import { sanitizeGroups } from '@shared/groups'
import { DEFAULT_SETTINGS, type AppSettings } from '@shared/types'
import type { ISettings } from '../contracts'
import { emit, handle } from '../ipc'
import { JsonDoc, dataDir } from './jsonStore'
import { migrateSettings } from './settingsMigrate'

export class Settings implements ISettings {
  private doc = new JsonDoc<AppSettings>(join(dataDir(), 'settings.json'), { ...DEFAULT_SETTINGS })
  private listeners = new Set<(s: AppSettings) => void>()

  get(): AppSettings {
    const s = migrateSettings({ ...DEFAULT_SETTINGS, ...this.doc.get() })
    // 固定 5 个平台组（旧的自定义分组在这里被丢弃）
    return { ...s, accountGroups: sanitizeGroups(s.accountGroups) }
  }

  set(patch: Partial<AppSettings>): AppSettings {
    const clean = sanitize(patch)
    const next = { ...this.get(), ...clean }
    // 用户改了常驻上限：记下来，以后不再按旧默认值迁移
    if (clean.maxResident !== undefined) next.maxResidentCustom = true
    this.doc.set(next)
    emit('settings:changed', next)
    for (const l of this.listeners) l(next)
    return next
  }

  onChange(cb: (s: AppSettings) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  registerIpc(): void {
    handle('settings', 'get', () => this.get())
    handle('settings', 'set', (patch: Partial<AppSettings>) => this.set(patch))
  }
}

function sanitize(p: Partial<AppSettings>): Partial<AppSettings> {
  const out: Partial<AppSettings> = { ...p }
  if (out.maxRounds !== undefined) out.maxRounds = Math.max(1, Math.min(500, Math.floor(out.maxRounds)))
  if (out.maxResident !== undefined) out.maxResident = Math.max(0, Math.min(32, Math.floor(out.maxResident)))
  if (out.warmLimit !== undefined) out.warmLimit = Math.max(0, Math.min(16, Math.floor(Number(out.warmLimit) || 0)))
  if (out.coldCheck !== undefined) out.coldCheck = !!out.coldCheck
  if (out.devAccountAccess !== undefined) out.devAccountAccess = out.devAccountAccess === true
  if (out.devPort !== undefined) out.devPort = Math.max(0, Math.min(65535, Math.floor(out.devPort)))
  if (out.accountGroups !== undefined) out.accountGroups = sanitizeGroups(out.accountGroups)
  return out
}
