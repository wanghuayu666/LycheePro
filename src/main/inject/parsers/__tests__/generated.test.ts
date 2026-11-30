import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INJECT_SOURCE, INJECT_VERSION } from '../../generated/inject.gen'

describe('注入脚本生成文件', () => {
  it('与源码一致（否则运行 node src/main/inject/build.mjs）', () => {
    const root = join(__dirname, '../../../../..')
    expect(() => execFileSync(process.execPath, [join(root, 'src/main/inject/build.mjs'), '--check'], { cwd: root, stdio: 'pipe' })).not.toThrow()
  }, 60_000)

  it('是可解析的单个脚本，带版本号', () => {
    expect(INJECT_VERSION).toMatch(/^[0-9a-f]{12}$/)
    expect(() => new Function(INJECT_SOURCE)).not.toThrow()
    expect(INJECT_SOURCE).not.toMatch(/^\s*import\s/m)
  })
})
