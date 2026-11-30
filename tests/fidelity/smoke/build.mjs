// 冒烟测试构建：worker preload 与 ChatService 端到端用例打成独立 CJS（electron 外置）。
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
for (const [input, out] of [
  [resolve(root, 'src/preload/worker.ts'), 'worker.cjs'],
  [resolve(here, 'chatSmoke.ts'), 'chatSmoke.cjs']
]) {
  const b = await rolldown({ input, platform: 'node', external: ['electron', /fakeSite\.cjs$/], resolve: { alias: { '@shared': resolve(root, 'src/shared') } }, logLevel: 'warn' })
  await b.write({ file: resolve(here, 'out', out), format: 'cjs' })
  await b.close()
}
console.log('冒烟用例已构建')
