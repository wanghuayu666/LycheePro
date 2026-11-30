/**
 * 注入链路冒烟测试（真 Electron，无需登录）：
 *   用 session.protocol 把 https://chatgpt.com 指向本地假页面（严格 CSP、contenteditable 输入框、fetch SSE 流），
 *   加载 worker preload → 注入脚本 → 主进程发 CapDown.send → 收集 CapUp，检查 turn_start / turn_delta / turn_end / turn_final、
 *   首帧延迟、L2 补齐（canvas、自定义组件快照）、可信输入回路。
 * 用法：node tests/fidelity/smoke/build.mjs && npx electron tests/fidelity/smoke/main.cjs
 */
const { app, BrowserWindow, ipcMain, session } = require('electron')
const { join } = require('node:path')

const { handler, MODE } = require('./fakeSite.cjs')

function applyDeltas(blocks, deltas) {
  for (const d of deltas) {
    if (d.op === 'upsert') {
      const i = blocks.findIndex((b) => b.id === d.block.id)
      if (i >= 0) blocks[i] = d.block
      else blocks.push(d.block)
    } else if (d.op === 'append') {
      const b = blocks.find((x) => x.id === d.id)
      if (b) {
        const k = { markdown: 'text', thinking: 'text', code: 'code', artifact: 'source', tool: 'output' }[b.kind]
        if (k) b[k] = (b[k] || '') + d.text
      }
    } else if (d.op === 'remove') {
      const i = blocks.findIndex((b) => b.id === d.id)
      if (i >= 0) blocks.splice(i, 1)
    }
  }
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('lz-smoke')
  ses.protocol.handle('https', handler)
  const win = new BrowserWindow({ show: false, width: 1100, height: 900, webPreferences: { partition: 'lz-smoke', preload: join(__dirname, 'out/worker.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false } })
  win.webContents.on('preload-error', (_e, p, err) => console.log('[preload-error]', p, err && err.message))
  win.webContents.on('console-message', (e) => console.log('[console]', e.message || ''))
  const ups = []
  const blocks = []
  let finalBlocks = null
  let sendAt = 0
  let firstDeltaAt = 0
  const waiters = []
  ipcMain.on('lz-cap:up', async (_e, msg) => {
    ups.push(msg)
    if (msg.type === 'turn_delta') {
      if (!firstDeltaAt) firstDeltaAt = Date.now()
      applyDeltas(blocks, msg.deltas)
    }
    if (msg.type === 'turn_final') {
      finalBlocks = JSON.parse(JSON.stringify(blocks))
      applyDeltas(finalBlocks, msg.deltas.filter((d) => d.op !== 'upsert'))
      finalBlocks = msg.deltas.filter((d) => d.op === 'upsert').map((d) => d.block)
    }
    if (msg.type === 'input_request') {
      let ok = false
      try {
        if (msg.action === 'insert_text') {
          await win.webContents.insertText(msg.text)
          ok = true
        }
      } catch {}
      win.webContents.send('lz-cap:down', { type: 'host_reply', reqId: msg.reqId, ok })
    }
    if (msg.type === 'log') console.log('[page]', msg.text)
    for (const w of [...waiters]) if (w.pred(msg)) {
      waiters.splice(waiters.indexOf(w), 1)
      w.resolve(msg)
    }
  })
  const waitFor = (pred, ms) => new Promise((resolve, reject) => {
    const hit = ups.find(pred)
    if (hit) return resolve(hit)
    const t = setTimeout(() => reject(new Error('超时：' + pred.toString())), ms)
    waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m) } })
  })
  const result = { ok: false }
  try {
    await win.loadURL('https://chatgpt.com/')
    const hello = await waitFor((m) => m.type === 'hello', 5000)
    result.hello = hello
    win.webContents.send('lz-cap:down', { type: 'probe', reqId: 'p1' })
    result.probe = (await waitFor((m) => m.type === 'reply' && m.reqId === 'p1', 5000)).result
    sendAt = Date.now()
    win.webContents.send('lz-cap:down', { type: 'send', reqId: 's1', text: '写一个 Python 冒泡排序，并用表格对比' })
    result.sendReply = await waitFor((m) => m.type === 'reply' && m.reqId === 's1', 20000)
    await waitFor((m) => m.type === 'turn_start', 25000)
    result.turnEnd = await waitFor((m) => m.type === 'turn_end', 20000)
    await waitFor((m) => m.type === 'turn_final', 20000)
    await new Promise((r) => setTimeout(r, 500))
    result.identity = ups.find((m) => m.type === 'identity') || null
    result.firstDeltaMs = firstDeltaAt - sendAt
    result.deltaBatches = ups.filter((m) => m.type === 'turn_delta').length
    result.l1Kinds = blocks.map((b) => b.kind)
    result.finalKinds = (finalBlocks || []).map((b) => b.kind + (b.kind === 'snapshot' ? `(${b.reason}, css ${b.css.length}B)` : ''))
    result.assetRequests = ups.filter((m) => m.type === 'asset_request').map((m) => ({ blockId: m.blockId, ref: m.ref || null, hasData: !!m.dataUrl, url: m.url }))
    result.markdownHead = (blocks.find((b) => b.kind === 'markdown') || {}).text?.slice(0, 120)
    result.mode = MODE
    result.ok = result.sendReply.ok && result.l1Kinds.includes('markdown') && result.finalKinds.some((k) => k.startsWith('snapshot')) && result.assetRequests.length >= 1
    if (MODE === 'net') result.ok = result.ok && result.finalKinds.indexOf('image') < result.finalKinds.findIndex((k) => k.startsWith('snapshot'))
  } catch (e) {
    result.error = String(e && e.message || e)
    result.ups = ups.map((m) => m.type)
  }
  console.log('SMOKE_RESULT ' + JSON.stringify(result, null, 2))
  app.exit(result.ok ? 0 : 1)
})
