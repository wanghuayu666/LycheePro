#!/usr/bin/env node
/**
 * 构建页面注入脚本：把 src/main/inject/page/index.ts（及其引用的解析器、@shared 契约）打包成单个 IIFE 字符串，
 * 写入 src/main/inject/generated/inject.gen.ts（export const INJECT_SOURCE / INJECT_VERSION），
 * worker preload 直接 import 该常量注入 MAIN world。生成文件纳入版本库，未运行本脚本也能直接构建应用。
 *
 * 默认压缩（rolldown 内置 oxc minify：去注释、去缩进、压缩标识符），减小每个账号页的解析与内存开销。
 *
 * 用法：node src/main/inject/build.mjs [--check] [--dev]
 *   --check：只检查生成文件是否与源码一致（不一致退出码 1），可放进 CI。
 *   --dev：不压缩（排查页面报错时用；入库的生成物一律是压缩版）。
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../../..')
const entry = resolve(here, 'page/index.ts')
const outFile = resolve(here, 'generated/inject.gen.ts')
const check = process.argv.includes('--check')
const dev = process.argv.includes('--dev')

const bundle = await rolldown({
  input: entry,
  platform: 'browser',
  resolve: { alias: { '@shared': resolve(root, 'src/shared') } },
  transform: { target: 'es2022', define: { __LIZHI_INJECT_VERSION__: '"__VERSION__"' } },
  treeshake: true,
  logLevel: 'warn'
})
const { output } = await bundle.generate({ format: 'iife', name: undefined, sourcemap: false, minify: !dev, comments: dev ? undefined : false })
await bundle.close()
let code = output[0].code
const version = createHash('sha256').update(code).digest('hex').slice(0, 12)
code = code.replaceAll('"__VERSION__"', JSON.stringify(version)).replaceAll("'__VERSION__'", JSON.stringify(version)).replaceAll('`__VERSION__`', JSON.stringify(version))
if (code.includes('__VERSION__')) {
  console.error('版本占位符没有被替换（压缩器改了写法？）')
  process.exit(1)
}
// sourceURL 设为 <anonymous>：错误栈里只显示通用的匿名脚本（不带应用名），钩子帧可按它过滤（page/stealth.ts）
const body = `/* 自动生成，请勿手改：node src/main/inject/build.mjs */\n/* eslint-disable */\nexport const INJECT_VERSION = ${JSON.stringify(version)}\nexport const INJECT_SOURCE: string = ${JSON.stringify(`;(function(){\n${code}\n})();\n//# sourceURL=<anonymous>`)}\n`

if (check) {
  const cur = existsSync(outFile) ? readFileSync(outFile, 'utf8') : ''
  if (cur !== body) {
    console.error('注入脚本生成文件已过期，请运行 node src/main/inject/build.mjs')
    process.exit(1)
  }
  console.log(`注入脚本最新（${version}）`)
} else {
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, body)
  console.log(`已生成 ${outFile}（脚本 ${(code.length / 1024).toFixed(1)} KB，文件 ${(Buffer.byteLength(body) / 1024).toFixed(1)} KB，${dev ? '未压缩' : '已压缩'}，版本 ${version}）`)
}
