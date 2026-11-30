#!/usr/bin/env node
/**
 * 还原度回归：通过荔枝开发控制端口（设置 → 开发端口 devPort）逐条发送 prompts.json，
 * 保存每条回复的 LzMessage JSON、荔枝主窗口截图、原网页截图到 tests/fidelity/out/<platform>/。
 *
 * 用法：
 *   node tests/fidelity/run.mjs [--port 17890] [--platform chatgpt,claude] [--only draw-cat,formula] [--account <id>] [--out tests/fidelity/out]
 * 前提：荔枝已启动、devPort 已开启、各平台账号已登录。每个平台取第一个启用的账号（--account 可指定）。
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true'])
    return acc
  }, [])
)
const port = Number(args.port || process.env.LZ_DEV_PORT || 17890)
const base = `http://127.0.0.1:${port}`
const outDir = resolve(args.out || join(here, 'out'))
const onlyIds = args.only ? new Set(String(args.only).split(',')) : null
const onlyPlatforms = args.platform ? new Set(String(args.platform).split(',')) : null

/* ------------------------------------------------------------------ 测试图片（无依赖 PNG 编码） */
function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  }
  return ~c >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
/** 256×256：白底、红色圆、蓝色方块、绿色三角 */
function shapesPng() {
  const W = 256
  const H = 256
  const raw = Buffer.alloc((W * 3 + 1) * H)
  for (let y = 0; y < H; y++) {
    raw[y * (W * 3 + 1)] = 0
    for (let x = 0; x < W; x++) {
      let rgb = [255, 255, 255]
      if ((x - 70) ** 2 + (y - 70) ** 2 < 45 ** 2) rgb = [220, 30, 40]
      else if (x > 150 && x < 230 && y > 30 && y < 110) rgb = [30, 80, 220]
      else if (y > 150 && y < 235 && Math.abs(x - 128) < (y - 150) * 0.9) rgb = [30, 170, 60]
      raw.set(rgb, y * (W * 3 + 1) + 1 + x * 3)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0)
  ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

/* ------------------------------------------------------------------ HTTP */
async function api(path, init) {
  const r = await fetch(base + path, init)
  const ct = r.headers.get('content-type') || ''
  if (ct.includes('image/png')) return Buffer.from(await r.arrayBuffer())
  const j = await r.json()
  if (!r.ok) throw new Error(`${path} → HTTP ${r.status}: ${j.error || ''}`)
  return j
}

function checkExpect(msg, expect) {
  if (!expect?.length) return true
  const kinds = new Set(msg.blocks.map((b) => b.kind))
  return expect.some((group) => group.every((k) => kinds.has(k)))
}

async function main() {
  const prompts = JSON.parse(readFileSync(join(here, 'prompts.json'), 'utf8')).prompts
  const assetDir = join(here, 'assets')
  mkdirSync(assetDir, { recursive: true })
  if (!existsSync(join(assetDir, 'shapes.png'))) writeFileSync(join(assetDir, 'shapes.png'), shapesPng())

  const accounts = await api('/accounts')
  const byPlatform = new Map()
  for (const a of accounts) {
    if (!a.enabled) continue
    if (args.account && a.id !== args.account) continue
    if (onlyPlatforms && !onlyPlatforms.has(a.platform)) continue
    if (!byPlatform.has(a.platform)) byPlatform.set(a.platform, a)
  }
  if (!byPlatform.size) throw new Error('没有可用账号（检查 --platform / --account 与账号登录状态）')
  const summary = []
  for (const [platform, acc] of byPlatform) {
    const dir = join(outDir, platform)
    mkdirSync(dir, { recursive: true })
    const convOf = new Map()
    for (const p of prompts) {
      if (onlyIds && !onlyIds.has(p.id)) continue
      if (p.platforms && !p.platforms.includes(platform)) continue
      const started = Date.now()
      const body = {
        accountId: acc.id,
        strict: true,
        text: p.text,
        ...(p.options ? { options: p.options } : {}),
        ...(p.attachments ? { attachments: p.attachments.map((f) => resolve(here, f)) } : {}),
        ...(p.followUp && convOf.has(p.followUp) ? { conversationId: convOf.get(p.followUp) } : {})
      }
      process.stdout.write(`[${platform}] ${p.id} … `)
      let msg
      try {
        msg = await api('/send', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      } catch (e) {
        console.log(`失败：${e.message}`)
        summary.push({ platform, id: p.id, ok: false, error: e.message })
        continue
      }
      convOf.set(p.id, msg.conversationId)
      writeFileSync(join(dir, `${p.id}.json`), JSON.stringify(msg, null, 2))
      await new Promise((r) => setTimeout(r, 800)) // 等渲染进程把最终消息画完
      try {
        writeFileSync(join(dir, `${p.id}.lizhi.png`), await api('/screenshot'))
        writeFileSync(join(dir, `${p.id}.native.png`), await api(`/native-screenshot?accountId=${encodeURIComponent(acc.id)}`))
      } catch (e) {
        console.log(`（截图失败：${e.message}）`)
      }
      const ok = msg.status === 'done' && checkExpect(msg, p.expect)
      const row = {
        platform,
        id: p.id,
        ok,
        status: msg.status,
        model: msg.model,
        kinds: msg.blocks.map((b) => b.kind),
        pendingAssets: msg.blocks.filter((b) => b.asset && b.asset.state !== 'ready').length,
        firstTokenMs: msg.firstTokenMs,
        durationMs: msg.durationMs,
        wallMs: Date.now() - started,
        ...(msg.error ? { error: msg.error } : {})
      }
      summary.push(row)
      console.log(`${ok ? '通过' : '需检查'}  [${row.kinds.join(', ')}]  首字 ${row.firstTokenMs ?? '-'}ms`)
    }
  }
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2))
  const pass = summary.filter((s) => s.ok).length
  console.log(`\n完成：${pass}/${summary.length} 通过；结果在 ${outDir}`)
  process.exit(pass === summary.length ? 0 : 1)
}

main().catch((e) => {
  console.error(e.message || e)
  process.exit(2)
})
