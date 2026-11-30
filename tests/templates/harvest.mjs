#!/usr/bin/env node
/**
 * 组件模板采集器（开发期工具，运行时不用）。
 *
 * 用法（在跑着荔枝Pro 的机器上）：
 *   node tests/templates/harvest.mjs gemini/weather [--out <目录>] [--port 17322]
 *   node tests/templates/harvest.mjs all
 *
 * 前提：对应平台账号页上已经有这个组件（如 Gemini 发「札幌今天天气怎么样」得到天气卡；
 * Claude 发「东京今天天气怎么样，再画个未来三天气温柱状图」得到天气卡 + 柱状图）。
 *
 * 流程：GET /accounts 找到该平台的账号 → POST /eval 注入 harvest-page.js 并调用 __lzHarvest(配置) →
 * 写出 src/engine/templates/<平台>/<组件>.css（裁剪后的样式：只含该组件子树实际命中的规则、用到的变量、关键帧、字体），
 * 各状态的原始骨架写到 tests/templates/snapshots/<平台>-<组件>.<状态>.html（手写模板骨架 <组件>.html 时对照用），
 * 采集报告写到 tests/templates/snapshots/<平台>-<组件>.report.json（含只靠页面祖先成立、没进模板的规则）。
 * 模板骨架（带 {{}} 占位的 .html）是照着快照手工标注的，采集器不会覆盖它。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = resolve(HERE, '../..')

/** 每个模板的采集配置：root 在页面里求值得到组件根元素；states 依次进入各状态（每个状态取一次快照参与样式匹配） */
export const TARGETS = {
  'gemini/weather': {
    platform: 'gemini',
    root: "[...document.querySelectorAll('weather-card')].pop()",
    dark: { on: "document.body.classList.replace('light-theme','dark-theme')", off: "document.body.classList.replace('dark-theme','light-theme')" },
    states: [
      { name: 'temp-c', steps: [{ sel: '.tab-button', index: 0, click: true }, { sel: '.unit-button', index: 0, click: true }] },
      { name: 'temp-f', steps: [{ sel: '.unit-button', index: 1, click: true }] },
      { name: 'precip', steps: [{ sel: '.tab-button', index: 1, click: true }] },
      { name: 'wind', steps: [{ sel: '.tab-button', index: 2, click: true }] }
    ],
    restore: [{ sel: '.tab-button', index: 0, click: true }, { sel: '.unit-button', index: 0, click: true }]
  },
  'claude/weather': {
    platform: 'claude',
    wrap: '<div class="cds-root" data-mode="light"><div data-cds="AssistantMessage">{}</div></div>',
    root: "[...document.querySelectorAll('svg')].filter(s=>/weather-strip/.test(s.getAttribute('class')||'')).map(s=>s.closest('.font-sans')).filter(Boolean).pop()",
    dark: { on: "document.documentElement.dataset.mode='dark'", off: "document.documentElement.dataset.mode='light'" },
    states: [{ name: 'default' }]
  },
  'claude/chart': {
    platform: 'claude',
    wrap: '<div class="cds-root" data-mode="light"><div data-cds="AssistantMessage">{}</div></div>',
    root: "[...document.querySelectorAll('figure[data-cds=ChartContainer]')].map(f=>f.closest('.bg-surface-2')||f).pop()",
    dark: { on: "document.documentElement.dataset.mode='dark'", off: "document.documentElement.dataset.mode='light'" },
    states: [
      { name: 'chart' },
      { name: 'hover', captureAdded: true, steps: [{ sel: 'svg[role=img]', hover: true, at: [136, 150] }] },
      { name: 'table', steps: [{ sel: 'svg[role=img]', leave: true }, { sel: '[aria-label=Table]', click: true, wait: 600 }] }
    ],
    restore: [{ sel: '[aria-label=Chart]', click: true }]
  }
}

/** 页面 CSP 不许 eval：把配置里的表达式字段（root、dark.on/off、步骤 js）内联成函数源码 */
function cfgSource(cfg) {
  const fn = (expr) => `() => (${expr})`
  const step = (st) => `{${Object.entries(st).map(([k, v]) => `${k}: ${k === 'js' ? fn(v) : JSON.stringify(v)}`).join(', ')}}`
  const states = (cfg.states || []).map((s) => `{name: ${JSON.stringify(s.name)}, captureAdded: ${!!s.captureAdded}, skip: ${!!s.skip}, steps: [${(s.steps || []).map(step).join(', ')}]}`)
  return `{root: ${fn(cfg.root)}, wrap: ${JSON.stringify(cfg.wrap || '')}, dark: ${cfg.dark ? `{on: ${fn(cfg.dark.on)}, off: ${fn(cfg.dark.off)}}` : 'null'}, states: [${states.join(', ')}], restore: [${(cfg.restore || []).map(step).join(', ')}]}`
}

function arg(name, def) {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : def
}

async function harvestOne(key, port, outDir) {
  const cfg = TARGETS[key]
  if (!cfg) throw new Error(`没有采集配置：${key}`)
  const accounts = await (await fetch(`http://127.0.0.1:${port}/accounts`)).json()
  const list = Array.isArray(accounts) ? accounts : accounts.accounts || []
  const acc = list.find((a) => a.platform === cfg.platform && a.status === 'ready') || list.find((a) => a.platform === cfg.platform)
  if (!acc) throw new Error(`没有 ${cfg.platform} 账号`)
  const page = readFileSync(join(HERE, 'harvest-page.js'), 'utf8')
  // eval 里的 Promise 要有超时兜底
  const js = `${page}\nPromise.race([__lzHarvest(${cfgSource(cfg)}), new Promise((_, rej) => setTimeout(() => rej(new Error('采集超时')), 60000))])`
  const r = await fetch(`http://127.0.0.1:${port}/eval`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId: acc.id, js, gesture: false })
  })
  const j = await r.json()
  const res = j.result ?? j
  if (!res || !res.css) throw new Error(`采集失败：${JSON.stringify(j).slice(0, 500)}`)
  const [platform, type] = key.split('/')
  const cssPath = join(outDir || join(APP, 'src/engine/templates'), platform, `${type}.css`)
  mkdirSync(dirname(cssPath), { recursive: true })
  writeFileSync(cssPath, `/* 采集自 ${platform} 页面（tests/templates/harvest.mjs ${key}，${new Date().toISOString()}）：只含该组件子树命中的规则；请勿手改，重新采集会覆盖 */\n${res.css}\n`)
  const snapDir = join(outDir || HERE, 'snapshots')
  mkdirSync(snapDir, { recursive: true })
  for (const s of res.states) writeFileSync(join(snapDir, `${platform}-${type}.${s.name}.html`), s.html)
  writeFileSync(join(snapDir, `${platform}-${type}.report.json`), JSON.stringify(res.report, null, 2))
  console.log(`${key}: css ${(Buffer.byteLength(res.css) / 1024).toFixed(1)} KB，保留规则 ${res.report.kept}，变量 ${res.report.vars}（深色 ${res.report.darkVars}），状态 ${res.states.length}，仅页面上下文规则 ${res.report.context.length}`)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const which = process.argv[2]
  const port = Number(arg('--port', '17322'))
  const out = arg('--out')
  const keys = which === 'all' ? Object.keys(TARGETS) : [which]
  for (const k of keys) {
    try {
      await harvestOne(k, port, out)
    } catch (e) {
      console.error(`${k}: ${e.message}`)
      process.exitCode = 1
    }
  }
}
