import { describe, expect, it } from 'vitest'
import { displayBlocks, stripEcho, stripTaskBlocks } from './clean'
import type { LzBlock } from './types'

const md = (text: string, id = 'm'): LzBlock => ({ kind: 'markdown', id, text })

const PROTO = [
  '【荔枝 · 协作执行协议（请严格遵守，本段说明无需复述）】',
  '规则：',
  '1. 纯聊天时正常回答。',
  '示例：',
  '```lizhi-task',
  '#任务码',
  '[{"title":"初始化项目","goal":"x"}]',
  '```',
  '【协议结束，以下是用户消息】'
].join('\n')

describe('stripEcho', () => {
  it('去掉网页回显的回传原文，只留 AI 分析，组件不动', () => {
    const relay = '【荔枝 · 执行结果回传 · 第 1/30 轮】\n你上一条回复派发的 1 个任务已结束。\n### 1. 分析目录 — ✅ 完成\n- 执行 Agent：Hermes · 耗时 1 分\n- 结果：\n> 扫描了 5 个文件，见 http://localhost:5179/\n- 失败的工具调用：terminal'
    const shown = relay.replace('http://localhost:5179/', '[http://localhost:5179/](http://localhost:5179/)') + '\n\n分析完成\n\n已经完成扫描，结论如下。'
    const w: LzBlock = { kind: 'widget', id: 'w', platform: 'chatgpt', widget: 'genui', data: { source: '<badge>分析完成</badge>' } }
    const out = stripEcho([w, md(shown), { kind: 'image', id: 'i', asset: { url: 'x', mime: 'image/png', state: 'ready' } } as LzBlock], relay)
    expect(out[0]).toBe(w)
    expect((out[1] as { text: string }).text.startsWith('分析完成')).toBe(true)
    expect(out[2]!.kind).toBe('image')
  })

  it('旧消息没有 sentText：协议段按标记去掉，再去掉用户原话和日期行', () => {
    const shown = `今天 14:23\n\n${PROTO}\n\n分析这个目录\n\n我会先检查目录结构。`
    const out = stripEcho([md(shown)], '分析这个目录')
    expect((out[0] as { text: string }).text.trim()).toBe('我会先检查目录结构。')
  })

  it('没有回显时原样返回', () => {
    const blocks = [md('好')]
    expect(stripEcho(blocks, '只回一个字：好')).toBe(blocks)
    const t = [md('14:23')]
    expect(stripEcho(t, '现在几点')).toBe(t)
  })

  it('AI 回复与原话一样时不删光', () => {
    const blocks = [md('好')]
    expect(stripEcho(blocks, '好')).toBe(blocks)
  })

  it('网络流原文开头被删掉时撤销', () => {
    const blocks = [md('请帮我总结\n\n请帮我总结的内容如下')]
    expect(stripEcho(blocks, '请帮我总结', '请帮我总结的内容如下')).not.toBe(blocks)
    const b2 = [md('请帮我总结一下这段文字的要点吧\n\n要点一')]
    expect(stripEcho(b2, '请帮我总结一下这段文字的要点吧', '请帮我总结一下这段文字的要点吧，要点一')).toBe(b2)
  })
})

describe('stripTaskBlocks', () => {
  it('去掉有围栏 / 网页渲染后无围栏的任务单', () => {
    expect(stripTaskBlocks('思路。\n\n```lizhi-task\n#AB12CD\n{"title":"a","goal":"b"}\n```\n\n结尾').replace(/\s+/g, ' ')).toBe('思路。 结尾')
    expect(stripTaskBlocks('思路。\n\nlizhi-task\n\n`{\n  "title": "a",\n  "goal": "b"\n}`\n\n使用 x').replace(/\s+/g, ' ')).toBe('思路。 使用 x')
    expect(stripTaskBlocks('思路。\n\n```lizhi-task\n{"title":"a"').trim()).toBe('思路。')
    expect(stripTaskBlocks('普通文字 lizhi-task 不在行首')).toBe('普通文字 lizhi-task 不在行首')
  })
})

describe('displayBlocks', () => {
  it('去任务单代码块与末尾广告；没变化时返回原数组', () => {
    const m = { blocks: [md('说明\n\n使用 ChatGPT Business 解锁更多功能。升级即可获得更高限额。'), { kind: 'code', id: 'c', lang: 'lizhi-task', code: '{}' } as LzBlock] }
    const out = displayBlocks(m)
    expect(out.length).toBe(1)
    expect((out[0] as { text: string }).text.trim()).toBe('说明')
    const n = { blocks: [md('普通回复')] }
    expect(displayBlocks(n)).toBe(n.blocks)
  })

  it('回复顶上的「Gemini 说」标签去掉', () => {
    const out = displayBlocks({ blocks: [md('Gemini 说\n\n星期日 晴朗')] })
    expect((out[0] as { text: string }).text.trim()).toBe('星期日 晴朗')
  })
})

describe('按任务码去掉任务单（显示层）', () => {
  it('Grok 段落形式与 Gemini 代码段形式都去掉', async () => {
    const { stripCodeTask } = await import('./clean')
    expect(stripCodeTask('#PGW974\n\n[\n{"title":"a","goal":"b"}\n]\n\n好的', 'PGW974').trim()).toBe('好的')
    expect(stripCodeTask('说明\n\n代码段\n\n```\n#QWX82K\n{"title":"a"}\n```\n\n结尾', 'QWX82K').replace(/\s+/g, ' ').trim()).toBe('说明 结尾')
    expect(stripCodeTask('#ABCD12\n{"a":1}', 'QWX82K')).toBe('#ABCD12\n{"a":1}')
  })
})

describe('AI 照抄的荔枝标记', () => {
  it('不显示', () => {
    const out = displayBlocks({ blocks: [{ kind: 'markdown', id: 'a', text: '【荔枝 · 本轮直接回答】\n\n给你画了一只猫' }], sentText: '' })
    expect(out[0]!.kind === 'markdown' && out[0]!.text.trim()).toBe('给你画了一只猫')
  })
})

describe('新旧两种任务码行文的隐藏', () => {
  const show = (text: string, taskCode?: string) => {
    const out = displayBlocks({ blocks: [{ kind: 'markdown', id: 'a', text }], sentText: '', ...(taskCode ? { taskCode } : {}) })
    return out.map((b) => (b.kind === 'markdown' ? b.text : `[${b.kind}]`)).join('\n').trim()
  }
  it('AI 照抄本轮标记行：旧行文与新行文（含必须派单）都不显示', () => {
    expect(show('【荔枝 · 任务码 7S592Q】\n\n好的')).toBe('好的')
    expect(show('【荔枝 · 任务码 7S592Q · 必须派单】\n\n好的')).toBe('好的')
    expect(show('【荔枝 · 任务码 7S592Q · 任务单第一行写 #7S592Q】\n\n好的')).toBe('好的')
    expect(show('**【荔枝 · 任务码 7S592Q · 任务单第一行写 #7S592Q · 必须派单】**\n\n好的')).toBe('好的')
  })
  it('「如需派单 / 必须派单：lizhi-task 代码块第一行写 #码」行文：照抄不显示，回显按 sentText 去掉', () => {
    expect(show('【荔枝 · 任务码 LWZPK8 · 如需派单：lizhi-task 代码块第一行写 #LWZPK8】\n\n好的')).toBe('好的')
    expect(show('**【荔枝 · 任务码 LWZPK8 · 必须派单：lizhi-task 代码块第一行写 #LWZPK8】**\n\n好的')).toBe('好的')
    const sent = '【荔枝 · 任务码 LWZPK8 · 必须派单：lizhi-task 代码块第一行写 #LWZPK8】\n\n/Users/alice/Desktop/count_ui_images.py 这是啥'
    const out = stripEcho([md(`${sent}\n\n我来派单查看。`)], sent)
    expect((out[0] as { text: string }).text.trim()).toBe('我来派单查看。')
  })
  it('回复里只有一行「#本轮码」（没有代码块、没有 JSON）：显示时隐藏这一行', () => {
    expect(show('#LWZPK8\n\n我无法访问你的本地文件。', 'LWZPK8')).toBe('我无法访问你的本地文件。')
    expect(show('# LWZPK8\n这是一个脚本', 'LWZPK8')).toBe('这是一个脚本')
    // 不是本轮码的不动
    expect(show('#ABCD12\n正文', 'LWZPK8')).toBe('#ABCD12\n正文')
  })
  it('网页回显的新行文按 sentText 去掉', () => {
    const sent = '【荔枝 · 任务码 7S592Q · 任务单第一行写 #7S592Q · 必须派单】\n\n帮我整理目录'
    const out = stripEcho([md('【荔枝 · 任务码 7S592Q · 任务单第一行写 #7S592Q · 必须派单】\n\n帮我整理目录\n\n我来安排。')], sent)
    expect((out[0] as { text: string }).text.trim()).toBe('我来安排。')
  })
  it('AI 把任务码写成占位符的任务单不显示原始 JSON（代码块 / 正文段落），正文里提到占位符的句子保留', async () => {
    const { stripPlaceholderTask } = await import('./clean')
    expect(stripPlaceholderTask('思路\n\n#任务码\n[{"title":"a","goal":"b"}]\n\n好的').replace(/\s+/g, ' ').trim()).toBe('思路 好的')
    expect(stripPlaceholderTask('思路\n\n```\n#本轮6位码\n{"title":"a"}\n```\n\n结尾').replace(/\s+/g, ' ').trim()).toBe('思路 结尾')
    expect(stripPlaceholderTask('#K7P2QX\n{"a":1}\n尾').trim()).toBe('尾')
    expect(stripPlaceholderTask('第一行写 #任务码 就行')).toBe('第一行写 #任务码 就行')
    expect(stripPlaceholderTask('# 任务码\n说明文字')).toBe('# 任务码\n说明文字')
    const out = displayBlocks({ blocks: [md('思路'), { kind: 'code', id: 'c', lang: '', code: '#任务码\n[{"title":"a","goal":"b"}]' } as LzBlock], sentText: '' })
    expect(out.map((b) => b.kind)).toEqual(['markdown'])
    const keep = displayBlocks({ blocks: [{ kind: 'code', id: 'c', lang: 'bash', code: '#!/bin/sh\necho hi' } as LzBlock], sentText: '' })
    expect(keep.map((b) => b.kind)).toEqual(['code'])
  })

  it('Grok 照抄必须派单标记行（回复开头 / 加粗 / 引用 / 同一行接正文）：都不显示，正文保留', () => {
    const line = '【荔枝 · 任务码 6372AT · 必须派单：lizhi-task 代码块第一行写 #6372AT】'
    const sent = `【荔枝 · 协作执行协议（测试）】\n【协议结束，以下是用户消息】\n\n${line}\n\n/Users/alice/Desktop/日本优选.txt 这是什么`
    const body = '这是你桌面上的一个文本文件。\n\n需要交给本地 Agent 执行吗？'
    for (const t of [`${line}\n\n${body}`, `**${line}**\n\n${body}`, `${line} ${body}`, `> ${line}\n${body}`, `**${line}** ${body}`]) {
      const out = displayBlocks({ blocks: [md(t)], sentText: sent, rawText: t, taskCode: '6372AT' })
      const text = (out[0] as { text: string }).text
      expect(text).not.toContain('荔枝 ·')
      expect(text.startsWith('这是你桌面上的一个文本文件。')).toBe(true)
      expect(text).toContain('需要交给本地 Agent 执行吗？')
    }
    // 正文中间提到标记的句子不动
    const mid = '说明：你发来的「【荔枝 · 任务码 6372AT · 必须派单：…】」是荔枝的标记。'
    expect((displayBlocks({ blocks: [md(mid)], sentText: '' })[0] as { text: string }).text).toBe(mid)
  })
})
