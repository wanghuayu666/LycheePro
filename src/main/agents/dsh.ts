/**
 * DeepSeek Harness（dsh）启动器探测与子进程环境，以及「跟随桌面端」所需的配置读取。
 * 探测顺序：环境变量 LIZHI_DSH_BIN → PATH → /Applications 与 ~/Applications 里的 DeepSeek Harness.app。
 */
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const DSH_APP_NAME = 'DeepSeek Harness.app'
/** .app 内可能的可执行文件位置（按优先级） */
export const DSH_APP_REL_BINS = ['Contents/Resources/runtime/cli/bin/dsh', 'Contents/Resources/bin/dsh', 'Contents/MacOS/dsh']

/** 图形界面启动的 Electron PATH 很短，补上常见目录 */
export function extendedPath(base = process.env.PATH ?? ''): string {
  const home = homedir()
  const extra = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    join(home, '.local', 'bin'),
    join(home, 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.cargo', 'bin')
  ]
  const parts = base.split(delimiter).filter(Boolean)
  for (const p of extra) if (!parts.includes(p)) parts.push(p)
  return parts.join(delimiter)
}

export function childEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...process.env, PATH: extendedPath(), ...(extra ?? {}) }
}

export function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** 在 PATH 里查找可执行文件 */
export function which(name: string, pathStr = extendedPath()): string | null {
  if (name.includes('/')) {
    const p = expandHome(name)
    return isExecutableFile(p) ? p : null
  }
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of pathStr.split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const p = join(dir, name + ext)
      if (isExecutableFile(p)) return p
    }
  }
  return null
}

export interface DshSearchOptions {
  env?: NodeJS.ProcessEnv
  pathStr?: string
  appDirs?: string[]
}

/** 自动探测 dsh；找不到返回 null */
export function findDshBin(opts: DshSearchOptions = {}): string | null {
  const env = opts.env ?? process.env
  const fromEnv = (env.LIZHI_DSH_BIN ?? '').trim()
  if (fromEnv) {
    const p = expandHome(fromEnv)
    if (existsSync(p)) return p
  }
  const inPath = which('dsh', opts.pathStr ?? extendedPath(env.PATH ?? ''))
  if (inPath) return inPath
  const appDirs = opts.appDirs ?? ['/Applications', join(homedir(), 'Applications')]
  for (const dir of appDirs) {
    for (const rel of DSH_APP_REL_BINS) {
      const p = join(dir, DSH_APP_NAME, rel)
      if (existsSync(p)) return p
    }
  }
  return null
}

/** 默认工作目录 ~/Lizhi/workspace */
export function defaultWorkspace(): string {
  return join(homedir(), 'Lizhi', 'workspace')
}

/* ------------------------- 跟随 DeepSeek Harness 桌面端 ------------------------- */

/** dsh 数据目录（$DSH_HOME 或 ~/.dsh） */
export function dshHome(env: NodeJS.ProcessEnv = process.env): string {
  const h = (env.DSH_HOME ?? '').trim()
  return h ? expandHome(h) : join(homedir(), '.dsh')
}

/** 桌面端 desktop profile 的用户 patch（服务商、Key 引用、默认模型都在这里）；不存在返回 null */
export function desktopPatchPath(env: NodeJS.ProcessEnv = process.env): string | null {
  const p = join(dshHome(env), 'profiles', 'desktop', 'cordis.patch.yml')
  return existsSync(p) ? p : null
}

/** 文件修改时间（用于判断桌面端配置是否变化）；读不到返回 0 */
export function fileMtime(p: string | null): number {
  if (!p) return 0
  try {
    return statSync(p).mtimeMs
  } catch {
    return 0
  }
}

/**
 * 从 cordis.patch.yml 文本里读出 agent-default-model 的 provider/model。
 * 只做轻量行解析（该条目结构固定：- id: agent-default-model / config: / provider: / model:）。
 */
export function parseDefaultModel(yaml: string): string | null {
  const lines = yaml.split(/\r?\n/)
  const start = lines.findIndex((l) => /^-\s+id:\s*["']?agent-default-model["']?\s*$/.test(l))
  if (start < 0) return null
  let provider = ''
  let model = ''
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!
    if (/^-\s/.test(l)) break
    const m = /^\s+(provider|model):\s*(.+?)\s*$/.exec(l)
    if (!m) continue
    const v = m[2]!.replace(/^["']|["']$/g, '')
    if (m[1] === 'provider' && !provider) provider = v
    if (m[1] === 'model' && !model) model = v
  }
  if (!model) return null
  return provider ? `${provider}/${model}` : model
}

/** 读取桌面端当前默认模型（provider/model）；读不到返回 null */
export function readDesktopDefaultModel(path: string | null = desktopPatchPath()): string | null {
  if (!path) return null
  try {
    return parseDefaultModel(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
