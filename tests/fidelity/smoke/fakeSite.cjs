/** 冒烟测试用的假 ChatGPT 站点（session.protocol.handle('https', handler)） */
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const MODE = process.env.SMOKE_MODE || 'net' // net = 网络流；dom = 未知接口，走 DOM 兜底
const FIXTURE = readFileSync(join(__dirname, '../../../src/main/inject/parsers/__tests__/fixtures/02-code-table.sse'), 'utf8')

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>ChatGPT</title></head><body>
<main id="thread"></main>
<form id="composer"><div id="prompt-textarea" class="ProseMirror" contenteditable="true" style="min-height:40px;border:1px solid #ccc"></div>
<button data-testid="send-button" type="button">Send</button></form>
<script src="/app.js"></script></body></html>`

const APP_JS = `
const ed = document.getElementById('prompt-textarea')
const btn = document.querySelector('[data-testid="send-button"]')
const thread = document.getElementById('thread')
btn.addEventListener('click', async () => {
  const text = ed.innerText.trim()
  if (!text) return
  ed.innerHTML = ''
  const u = document.createElement('article'); u.setAttribute('data-turn', 'user'); u.textContent = text; thread.appendChild(u)
  const a = document.createElement('article'); a.setAttribute('data-turn', 'assistant')
  a.innerHTML = '<div data-message-author-role="assistant"><div class="markdown"></div></div>'
  thread.appendChild(a)
  const stop = document.createElement('button'); stop.setAttribute('data-testid', 'stop-button'); stop.textContent = 'Stop'; document.getElementById('composer').appendChild(stop)
  const md = a.querySelector('.markdown')
  const r = await fetch('__ENDPOINT__', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test' }, body: JSON.stringify({ text }) })
  const reader = r.body.getReader(); const dec = new TextDecoder(); let n = 0
  for (;;) { const { done, value } = await reader.read(); if (done) break; n += dec.decode(value).length; md.textContent = '生成中… ' + n }
  md.innerHTML = '<p>下面是冒泡排序：</p><pre><code class="language-python">def bubble(a):\\n    return a</code></pre>' +
    '<table><tr><th>算法</th><th>复杂度</th></tr><tr><td>冒泡</td><td>O(n²)</td></tr></table>'
  const cv = document.createElement('canvas'); cv.width = 200; cv.height = 120; cv.style.width = '200px'; cv.style.height = '120px'
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#e33'; ctx.fillRect(0, 0, 200, 120)
  md.appendChild(cv)
  const w = document.createElement('fancy-card'); w.style.display = 'block'; w.style.width = '300px'; w.style.height = '80px'; w.innerHTML = '<b>独有组件内容 XYZ</b><span>只在 DOM 里出现</span>'
  md.appendChild(w)
  stop.remove()
})
`

function streamFixture() {
  const enc = new TextEncoder()
  const parts = []
  for (let i = 0; i < FIXTURE.length; i += 600) parts.push(FIXTURE.slice(i, i + 600))
  let i = 0
  return new ReadableStream({
    async pull(ctrl) {
      if (i >= parts.length) return ctrl.close()
      await new Promise((r) => setTimeout(r, 15))
      ctrl.enqueue(enc.encode(parts[i++]))
    }
  })
}

async function handler(req) {
  const u = new URL(req.url)
  const csp = { 'content-security-policy': "default-src 'self'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:" }
  if (u.pathname === '/') return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', ...csp } })
  if (u.pathname === '/app.js') return new Response(APP_JS.replace('__ENDPOINT__', MODE === 'dom' ? '/backend-api/unknown-stream' : '/backend-api/f/conversation'), { headers: { 'content-type': 'text/javascript' } })
  if (u.pathname === '/api/auth/session') return Response.json({ user: { email: 'smoke@example.com' }, accessToken: 'tok' })
  if ((u.pathname === '/backend-api/f/conversation' || u.pathname === '/backend-api/unknown-stream') && req.method === 'POST') return new Response(streamFixture(), { headers: { 'content-type': 'text/event-stream' } })
  return new Response('not found', { status: 404 })
}

module.exports = { handler, MODE }
