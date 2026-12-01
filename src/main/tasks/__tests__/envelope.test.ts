import { describe, expect, it } from 'vitest'
import { looseToJson, messageToMarkdown, parseLooseJson, parseTaskEnvelopes, parseTaskEnvelopesDetailed, stripTaskEnvelopes } from '../envelope'
import { buildCollabPreamble } from '../preamble'

describe('parseTaskEnvelopes', () => {
  it('lizhi-task 单个对象', () => {
    const md = '好的，我来安排：\n\n```lizhi-task\n{"title":"建目录","goal":"创建 ~/x","steps":["mkdir -p ~/x"],"agent":"DeepSeek Harness"}\n```\n完成后告诉我。'
    expect(parseTaskEnvelopes(md)).toEqual([{ title: '建目录', goal: '创建 ~/x', steps: ['mkdir -p ~/x'], agent: 'DeepSeek Harness' }])
    expect(stripTaskEnvelopes(md)).toBe('好的，我来安排：\n\n完成后告诉我。')
  })

  it('数组 + depends_on + 多个代码块', () => {
    const md = [
      '```lizhi-task',
      '[{"title":"A","goal":"做 A"},{"title":"B","goal":"做 B","depends_on":["A"]}]',
      '```',
      '再来一个：',
      '```lizhi-task',
      '{"title":"C","goal":"做 C","depends_on":"A, B"}',
      '```'
    ].join('\n')
    const r = parseTaskEnvelopes(md)
    expect(r.map((e) => e.title)).toEqual(['A', 'B', 'C'])
    expect(r[1].depends_on).toEqual(['A'])
    expect(r[2].depends_on).toEqual(['A', 'B'])
  })

  it('尾逗号、注释、单引号、未加引号的键、裸换行', () => {
    const md = "```lizhi-task\n{\n  // 注释\n  title: '修复 bug',\n  goal: \"第一行\n第二行\",\n  steps: ['a', 'b',],\n  /* 块注释 */\n  acceptance: ['测试通过', '无报错'],\n}\n```"
    const r = parseTaskEnvelopes(md)
    expect(r).toEqual([{ title: '修复 bug', goal: '第一行\n第二行', steps: ['a', 'b'], acceptance: '测试通过；无报错' }])
  })

  it('json / js 代码块：像任务单才认，普通 JSON 不误判', () => {
    const md = '```json\n{"name":"pkg","version":"1.0.0"}\n```\n```json\n{"title":"T","goal":"G","steps":["s"]}\n```\n```js\nconst a = {title: "x"}\n```'
    const r = parseTaskEnvelopesDetailed(md)
    expect(r.envelopes).toEqual([{ title: 'T', goal: 'G', steps: ['s'] }])
    expect(r.clean).toContain('"name":"pkg"')
    expect(r.errors).toEqual([])
  })

  it('{ tasks: [...] } 包装、objective/workdir 别名、步骤对象', () => {
    const md = '```lizhi-task\n{"tasks":[{"title":"X","objective":"目标","workdir":"/tmp/w","steps":[{"id":"s1","action":"列目录","command":"ls"}]}]}\n```'
    expect(parseTaskEnvelopes(md)).toEqual([{ title: 'X', goal: '目标', cwd: '/tmp/w', steps: ['列目录（命令：ls）'] }])
  })

  it('围栏未闭合（流被截断）也能解析', () => {
    const md = '说明\n```lizhi-task\n{"title":"T","goal":"G"}\n'
    expect(parseTaskEnvelopes(md)).toEqual([{ title: 'T', goal: 'G' }])
  })

  it('~~~ 围栏与更长的反引号围栏', () => {
    expect(parseTaskEnvelopes('~~~lizhi-task\n{"title":"T","goal":"G"}\n~~~')).toHaveLength(1)
    expect(parseTaskEnvelopes('````lizhi-task\n{"title":"T","goal":"```inner```"}\n````')[0].goal).toBe('```inner```')
  })

  it('没有围栏：lizhi-task 一行后跟 JSON', () => {
    const md = '计划如下\nlizhi-task\n{"title":"T","goal":"G"}\n以上'
    const r = parseTaskEnvelopesDetailed(md)
    expect(r.envelopes).toEqual([{ title: 'T', goal: 'G' }])
    expect(r.clean).toBe('计划如下\n\n以上')
  })

  it('只有 goal 时自动生成 title；只有 title 时 goal=title', () => {
    expect(parseTaskEnvelopes('```lizhi-task\n{"goal":"把项目构建一下"}\n```')).toEqual([{ title: '把项目构建一下', goal: '把项目构建一下' }])
    expect(parseTaskEnvelopes('```lizhi-task\n{"title":"构建"}\n```')).toEqual([{ title: '构建', goal: '构建' }])
  })

  it('解析失败的 lizhi-task 报错', () => {
    const r = parseTaskEnvelopesDetailed('```lizhi-task\n这不是 JSON\n```')
    expect(r.envelopes).toEqual([])
    expect(r.errors).toHaveLength(1)
  })

  it('字符串里未转义的双引号、中文引号', () => {
    expect(parseTaskEnvelopes('```lizhi-task\n{"title":"T","goal":"输出 "hello" 到文件"}\n```')[0].goal).toBe('输出 "hello" 到文件')
    expect(parseTaskEnvelopes('```lizhi-task\n{“title”:“T”,“goal”:“G”}\n```')[0]).toEqual({ title: 'T', goal: 'G' })
  })

  it('普通回复没有任务单', () => {
    expect(parseTaskEnvelopes('你好！这是一个普通回答。\n```python\nprint(1)\n```')).toEqual([])
  })
})

describe('宽松 JSON', () => {
  it('looseToJson', () => {
    expect(JSON.parse(looseToJson("{a: 1, 'b': True, c: None, d: [1,2,],}"))).toEqual({ a: 1, b: true, c: null, d: [1, 2] })
  })
  it('parseLooseJson 截取 + 补括号', () => {
    expect(parseLooseJson('前缀 {"a": [1, 2] } 后缀')).toEqual({ a: [1, 2] })
    expect(parseLooseJson('[{"a": 1}, {"b": 2')).toEqual([{ a: 1 }, { b: 2 }])
  })
})

describe('messageToMarkdown / 前言', () => {
  it('code 块拼回围栏', () => {
    const md = messageToMarkdown({
      blocks: [
        { kind: 'markdown', id: '1', text: '计划' },
        { kind: 'code', id: '2', lang: 'lizhi-task', code: '{"title":"T","goal":"G"}' }
      ]
    })
    expect(parseTaskEnvelopes(md)).toEqual([{ title: 'T', goal: 'G' }])
  })
  it('buildCollabPreamble 列出启用的 Agent 与默认', () => {
    const p = buildCollabPreamble(
      [
        { id: 'a', name: 'DeepSeek Harness', driver: 'acp', role: '写代码', enabled: true, isDefault: true },
        { id: 'b', name: 'Hermes', driver: 'hermes-api', role: '运维', enabled: true, isDefault: false },
        { id: 'c', name: '停用的', driver: 'acp', role: 'x', enabled: false, isDefault: false }
      ],
      [{ id: 'b', online: false, text: '' }]
    )
    expect(p).toContain('「DeepSeek Harness」（默认）')
    expect(p).toContain('当前离线')
    expect(p).not.toContain('停用的')
    expect(p).toContain('lizhi-task')
    expect(p.length).toBeLessThanOrEqual(400)
    // 前言里没有示例任务单，回显也不会被派单
    expect(parseTaskEnvelopes(p)).toHaveLength(0)
  })
})

describe('任务码', () => {
  const one = (code: string) => `说明\n\n\`\`\`lizhi-task\n#${code}\n{"title":"分析","goal":"分析目录"}\n\`\`\``
  it('只接受本轮任务码', () => {
    expect(parseTaskEnvelopesDetailed(one('7F3K2Q'), { code: '7F3K2Q' }).envelopes.length).toBe(1)
    const wrong = parseTaskEnvelopesDetailed(one('ZZ99ZZ'), { code: '7F3K2Q' })
    expect(wrong.envelopes.length).toBe(0)
    expect(wrong.wrongCode).toBe(1)
  })
  it('协议示例的占位符与没写码的任务单都不派', () => {
    const ex = parseTaskEnvelopesDetailed(one('任务码'), { code: '7F3K2Q' })
    expect(ex.envelopes.length).toBe(0)
    expect(ex.wrongCode + ex.missingCode).toBe(0)
    const miss = parseTaskEnvelopesDetailed('```lizhi-task\n{"title":"a","goal":"b"}\n```', { code: '7F3K2Q' })
    expect(miss.envelopes.length).toBe(0)
    expect(miss.missingCode).toBe(1)
  })
  it('网页渲染后无围栏、夹着反引号和码行也能认', () => {
    const md = '思路\n\nlizhi-task\n\n`#7F3K2Q\n{\n  "title": "分析",\n  "goal": "分析目录"\n}`'
    expect(parseTaskEnvelopesDetailed(md, { code: '7f3k2q' }).envelopes.map((e) => e.title)).toEqual(['分析'])
    expect(parseTaskEnvelopesDetailed(md, { code: 'AAAA22' }).envelopes.length).toBe(0)
  })
  it('没指定任务码时行为不变', () => {
    expect(parseTaskEnvelopesDetailed('```lizhi-task\n{"title":"a","goal":"b"}\n```').envelopes.length).toBe(1)
  })
})

describe('任务码锚点（围栏 / 语言标记被网页渲染丢了）', () => {
  it('Grok：#码 + JSON 写成正文段落', () => {
    const md = '#PGW974\n\n[\n\n{\n\n"title": "水果销量柱状图",\n\n"goal": "生成柱状图",\n\n"steps": [\n\n"cd ~/Desktop"\n\n]\n\n}\n\n]\n\n好的'
    const r = parseTaskEnvelopesDetailed(md, { code: 'PGW974' })
    expect(r.envelopes.length).toBe(1)
    expect(r.envelopes[0]!.title).toBe('水果销量柱状图')
    expect(r.clean).toBe('好的')
  })
  it('Gemini：无语言代码块 + 标题行', () => {
    const md = '先说明一下。\n\n代码段\n\n```\n#QWX82K\n{"title":"查目录","goal":"列出目录"}\n```\n\n完成后汇报。'
    const r = parseTaskEnvelopesDetailed(md, { code: 'QWX82K' })
    expect(r.envelopes.length).toBe(1)
    expect(r.clean).not.toContain('QWX82K')
  })
  it('别的码 / 普通 #标题 不认', () => {
    expect(parseTaskEnvelopesDetailed('#ABCD12\n{"title":"x","goal":"y"}', { code: 'QWX82K' }).envelopes.length).toBe(0)
    expect(parseTaskEnvelopesDetailed('# 标题\n{"a":1}', { code: 'QWX82K' }).envelopes.length).toBe(0)
  })
  it('只写了一行码、后面没有 JSON：不报错（码行从正文去掉）；码后紧跟坏 JSON 才报原因', () => {
    const r = parseTaskEnvelopesDetailed('#QWX82K\n我来做', { code: 'QWX82K' })
    expect(r.envelopes.length).toBe(0)
    expect(r.errors.length).toBe(0)
    expect(r.clean).toBe('我来做')
    const bad = parseTaskEnvelopesDetailed('#QWX82K\n{"title": 坏', { code: 'QWX82K' })
    expect(bad.errors.length).toBe(1)
  })
})

describe('空任务单', () => {
  it('[] 静默忽略并从正文去掉', () => {
    const r = parseTaskEnvelopesDetailed('```lizhi-task\n#YSJ9LW\n[]\n```\n\n好的', { code: 'YSJ9LW' })
    expect(r.envelopes.length).toBe(0)
    expect(r.errors.length).toBe(0)
    expect(r.clean).toBe('好的')
  })
})
