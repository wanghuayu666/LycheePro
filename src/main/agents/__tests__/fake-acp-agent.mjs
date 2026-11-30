#!/usr/bin/env node
// 假的 ACP Agent（stdio JSON-RPC），用于集成测试。
// 提示词包含 SLOW → 一直等到 session/cancel；包含 DANGER → 请求执行 rm -rf 的权限；包含 TERM → 通过客户端终端执行危险命令。
// 连通检测提示（只回复 LZ-XXXX）→ 回显口令；启动参数 --ping-wrong 答非所问、--ping-error 报 Key 无效、
// --ping-perm 先请求权限（应被拒绝）再回答、--ping-slow 一直不答；--task-error 普通任务报额度不足。
import { createInterface } from 'node:readline'
import { join } from 'node:path'

let nextId = 1000
const pending = new Map()
const sessions = new Map()
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

process.stderr.write('fake agent started\n')
// 非 JSON 的 stdout 行，客户端应忽略
process.stdout.write('not json line\n')

const configOptions = () => [
  {
    id: 'model',
    name: '模型',
    category: 'model',
    type: 'select',
    currentValue: '["deepseek","deepseek-chat"]',
    options: [
      { value: '["deepseek","deepseek-chat"]', name: 'DeepSeek Chat' },
      { value: '["deepseek","deepseek-reasoner"]', name: 'DeepSeek Reasoner' }
    ]
  },
  {
    id: 'reasoning_effort',
    name: '推理强度',
    category: 'thought_level',
    type: 'select',
    currentValue: 'off',
    options: [
      { value: 'off', name: '关闭' },
      { value: 'low', name: '低' },
      { value: 'high', name: '高' },
      { value: 'max', name: '最高' }
    ]
  }
]

async function onPrompt(id, params) {
  const sid = params.sessionId
  const s = sessions.get(sid)
  const text = params.prompt.map((p) => p.text).join('')
  const ping = /只回复 (LZ-[A-Z0-9]{4})/.exec(text)
  if (ping) {
    const argv = process.argv
    if (argv.includes('--ping-error')) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'provider error: invalid api key (401)' } })
      return
    }
    if (argv.includes('--ping-slow')) {
      await new Promise((r) => (s.onCancel = r))
      send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
      return
    }
    if (argv.includes('--ping-perm')) {
      const r = await request('session/request_permission', {
        sessionId: sid,
        toolCall: { toolCallId: 'p1', title: '运行 shell', kind: 'execute', rawInput: { command: 'ls' } },
        options: [
          { optionId: 'yes', name: '允许', kind: 'allow_once' },
          { optionId: 'no', name: '拒绝', kind: 'reject_once' }
        ]
      })
      process.stderr.write(`ping-perm=${r.outcome.optionId ?? r.outcome.outcome}\n`)
      if (r.outcome.optionId !== 'no') {
        update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'permission-not-denied' } })
        send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
        return
      }
    }
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: argv.includes('--ping-wrong') ? '你好，有什么可以帮你？' : ping[1] } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    return
  }
  if (process.argv.includes('--task-error')) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'insufficient balance' } })
    return
  }
  update(sid, { sessionUpdate: 'plan', entries: [{ content: '写文件', status: 'in_progress', priority: 'high' }, { content: '运行命令', status: 'pending', priority: 'medium' }] })
  update(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想一想…' } })
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `已收到，设置：${JSON.stringify(s.config)}\n` } })
  if (text.includes('SLOW')) {
    await new Promise((r) => (s.onCancel = r))
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
    return
  }
  if (text.includes('DANGER')) {
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'd1', title: '运行 shell', kind: 'execute', status: 'pending', rawInput: { command: 'rm -rf ./build' } })
    const r = await request('session/request_permission', {
      sessionId: sid,
      toolCall: { toolCallId: 'd1', title: '运行 shell', kind: 'execute', rawInput: { command: 'rm -rf ./build' } },
      options: [
        { optionId: 'yes', name: '允许', kind: 'allow_once' },
        { optionId: 'always', name: '总是允许', kind: 'allow_always' },
        { optionId: 'no', name: '拒绝', kind: 'reject_once' }
      ]
    })
    const outcome = r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'd1', status: outcome === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: `permission=${outcome}` } }] })
    update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `permission=${outcome}\n` } })
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    return
  }
  if (text.includes('TERM')) {
    try {
      const t = await request('terminal/create', { sessionId: sid, command: 'sudo echo hi' })
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `term=${t.terminalId ? 'created' : 'none'}\n` } })
    } catch (e) {
      update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `term-error=${e.message}\n` } })
    }
    send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
    return
  }
  // 正常流程：权限 → 写文件 → 读文件 → 终端 → diff → 汇报
  update(sid, { sessionUpdate: 'tool_call', toolCallId: 't1', title: '写入 hello.txt', kind: 'edit', status: 'pending', locations: [{ path: join(s.cwd, 'hello.txt') }] })
  const perm = await request('session/request_permission', {
    sessionId: sid,
    toolCall: { toolCallId: 't1', title: '写入 hello.txt', kind: 'edit' },
    options: [
      { optionId: 'yes', name: '允许', kind: 'allow_once' },
      { optionId: 'no', name: '拒绝', kind: 'reject_once' }
    ]
  })
  update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' })
  const file = join(s.cwd, 'hello.txt')
  await request('fs/write_text_file', { sessionId: sid, path: file, content: 'line1\nline2\nline3\n' })
  const read = await request('fs/read_text_file', { sessionId: sid, path: file, line: 2, limit: 1 })
  update(sid, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 't1',
    status: 'completed',
    content: [{ type: 'diff', path: join(s.cwd, 'agent-edit.txt'), oldText: 'a\n', newText: 'b\n' }, { type: 'content', content: { type: 'text', text: `read=${read.content}` } }]
  })
  const term = await request('terminal/create', { sessionId: sid, command: 'node', args: ['-e', 'console.log("hi-" + (1+1)); process.exit(3)'] })
  const exit = await request('terminal/wait_for_exit', { sessionId: sid, terminalId: term.terminalId })
  const out = await request('terminal/output', { sessionId: sid, terminalId: term.terminalId })
  await request('terminal/release', { sessionId: sid, terminalId: term.terminalId })
  update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `perm=${perm.outcome.optionId} read=${read.content} term=${out.output.trim()} exit=${exit.exitCode}\n` } })
  await sleep(10)
  update(sid, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `<<<LIZHI_REPORT>>>\n{"status":"success","summary":"完成了","files":["${file}"],}\n<<<END_LIZHI_REPORT>>>` }
  })
  send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })
}

const rl = createInterface({ input: process.stdin })
rl.on('line', async (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.method === undefined) {
    const p = pending.get(msg.id)
    if (p) {
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
    }
    return
  }
  const { id, method, params } = msg
  switch (method) {
    case 'initialize':
      send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, agentInfo: { name: 'fake-agent', version: '9.9' }, authMethods: [], clientCaps: params.clientCapabilities } })
      break
    case 'session/new': {
      const sid = 'sess-' + nextId++
      sessions.set(sid, { cwd: params.cwd, config: {} })
      send({ jsonrpc: '2.0', id, result: { sessionId: sid, configOptions: configOptions() } })
      break
    }
    case 'session/set_config_option': {
      const s = sessions.get(params.sessionId)
      s.config[params.configId] = params.value
      send({ jsonrpc: '2.0', id, result: { configOptions: configOptions() } })
      break
    }
    case 'session/prompt':
      onPrompt(id, params).catch((e) => send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } }))
      break
    case 'session/cancel': {
      const s = sessions.get(params.sessionId)
      s?.onCancel?.()
      break
    }
    case 'session/close':
      sessions.delete(params.sessionId)
      send({ jsonrpc: '2.0', id, result: {} })
      break
    default:
      if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no ' + method } })
  }
})
