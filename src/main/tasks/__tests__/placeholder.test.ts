import { describe, expect, it } from 'vitest'
import { buildCollabPreamble } from '../preamble'
import { isExampleEnvelopes, parseTaskEnvelopesDetailed } from '../envelope'
import { EXAMPLE_TASK_CODE, autoPlaceholderNotice, codeFromPlaceholderNotice, codeInNotice, isAutoPlaceholderNotice, isPlaceholderCode, newTaskCode, placeholderNotice, taskCodeLine } from '../../../shared/taskcode'

const AGENTS = [{ id: 'a', name: 'DeepSeek Harness', driver: 'acp' as const, role: '写代码', enabled: true, isDefault: true }]
const block = (first: string, json: string, lang = 'lizhi-task') => `思路\n\n\`\`\`${lang}\n${first}\n${json}\n\`\`\``
const AI_TASK = '[{"title":"分析目录","goal":"列出 ~/proj 的结构"}]'
const EXAMPLE = '[{"title":"初始化项目","goal":"在 ~/Lizhi/workspace/demo 创建 Vite + React 项目并能启动"},{"title":"添加首页","goal":"实现首页组件并通过构建","depends_on":["初始化项目"]}]'

describe('任务码行文（新）', () => {
  it('每轮那一行：「如需派单 / 必须派单：lizhi-task 代码块第一行写 #码」', () => {
    expect(taskCodeLine('7S592Q')).toBe('【荔枝 · 任务码 7S592Q · 如需派单：lizhi-task 代码块第一行写 #7S592Q】')
    expect(taskCodeLine('7S592Q', 'must')).toBe('【荔枝 · 任务码 7S592Q · 必须派单：lizhi-task 代码块第一行写 #7S592Q】')
  })
  it('示例码永不发放，且按占位符处理', () => {
    let i = 0
    const idx = (s: string) => [...s].map((ch) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'.indexOf(ch))
    // 先给出 K7P2QX（必须被跳过），再给出 7S592Q
    const seq = [...idx(EXAMPLE_TASK_CODE), ...idx('7S592Q')]
    const code = newTaskCode(() => seq[i++ % seq.length]!)
    expect(code).toBe('7S592Q')
    expect(isPlaceholderCode(EXAMPLE_TASK_CODE)).toBe(true)
    expect(isPlaceholderCode('任务码')).toBe(true)
    expect(isPlaceholderCode('本轮6位码')).toBe(true)
    expect(isPlaceholderCode('7S592Q')).toBe(false)
  })
  it('前言：说明里给示例码，示例代码块首行是占位符；示例本身无码时仍可解析', () => {
    const p = buildCollabPreamble(AGENTS)
    expect(p).toContain(`就写 #${EXAMPLE_TASK_CODE}`)
    expect(p).toContain('不要写『任务码』这几个字')
    expect(p).toContain('```lizhi-task\n#本轮6位码\n')
    expect(p).toContain('【荔枝 · 任务码 XXXXXX · 必须派单：lizhi-task 代码块第一行写 #XXXXXX】')
    expect(p).toContain('【荔枝 · 任务码 XXXXXX · 如需派单：lizhi-task 代码块第一行写 #XXXXXX】')
    expect(p).toContain('涉及用户电脑上的文件、项目、程序、系统状态或其他机器时，不能凭名字猜测或编造内容，必须派单')
    for (const c of ['本机路径', '本地文件引用', '改本地文件', '保存到本地', '分析本地项目', '改本地项目', '执行命令', '跨机操作', '本机状态与运维', '本机程序与账号']) expect(p).toContain(c)
  })
  it('提示文案能取回本轮码', () => {
    const t = placeholderNotice('7S592Q', 2)
    expect(t.startsWith('任务单把任务码写成了占位符，未派单')).toBe(true)
    expect(codeFromPlaceholderNotice(t)).toBe('7S592Q')
    expect(codeFromPlaceholderNotice('任务码不符（本轮是 7S592Q）')).toBeNull()
    expect(placeholderNotice('7S592Q', 1, '本机路径')).toContain('判定：本机路径')
    const auto = autoPlaceholderNotice('7S592Q', 2, '改本地项目')
    expect(isAutoPlaceholderNotice(auto)).toBe(true)
    expect(isAutoPlaceholderNotice(t)).toBe(false)
    expect(codeFromPlaceholderNotice(auto)).toBeNull()
    expect(codeInNotice(auto)).toBe('7S592Q')
    expect(auto).toContain('判定：改本地项目')
  })
  it('只有一行「#本轮码」、后面不是 JSON：不报错；紧跟坏 JSON 才报错', () => {
    const r = parseTaskEnvelopesDetailed('#7S592Q\n\n我无法访问你的本地文件。', { code: '7S592Q' })
    expect(r.errors).toEqual([])
    expect(r.envelopes).toHaveLength(0)
    expect(r.clean).toBe('我无法访问你的本地文件。')
    const bad = parseTaskEnvelopesDetailed('#7S592Q\n{"title": 坏', { code: '7S592Q' })
    expect(bad.errors).toHaveLength(1)
  })
})

describe('占位符任务单', () => {
  const code = '7S592Q'
  it('回显 / 照抄的前言示例：静默，不派、不计错', () => {
    for (const first of ['#任务码', '#本轮6位码', `#${EXAMPLE_TASK_CODE}`]) {
      const r = parseTaskEnvelopesDetailed(block(first, EXAMPLE), { code })
      expect(r.envelopes).toHaveLength(0)
      expect(r.placeholderCode).toBe(0)
      expect(r.echoExample).toBe(1)
      expect(r.wrongCode + r.missingCode).toBe(0)
    }
    // 整段前言原样回显（含示例代码块）
    const p = buildCollabPreamble(AGENTS)
    const r = parseTaskEnvelopesDetailed(p, { code })
    expect(r.envelopes).toHaveLength(0)
    expect(r.placeholderCode).toBe(0)
    expect(r.wrongCode).toBe(0)
    // 强制派单也不会派示例
    expect(parseTaskEnvelopesDetailed(p, { code, placeholderAsCode: true }).envelopes).toHaveLength(0)
  })
  it('AI 自写的占位符任务单：不自动派，记下任务，可强制派；正文里去掉', () => {
    for (const first of ['#任务码', '#本轮6位码', `#${EXAMPLE_TASK_CODE}`, '#XXXXXX']) {
      const r = parseTaskEnvelopesDetailed(block(first, AI_TASK), { code })
      expect(r.envelopes).toHaveLength(0)
      expect(r.placeholderCode).toBe(1)
      expect(r.placeholderEnvelopes.map((e) => e.title)).toEqual(['分析目录'])
      expect(r.wrongCode + r.missingCode).toBe(0)
      expect(r.clean).toBe('思路')
      const f = parseTaskEnvelopesDetailed(block(first, AI_TASK), { code, placeholderAsCode: true })
      expect(f.envelopes.map((e) => e.title)).toEqual(['分析目录'])
    }
  })
  it('语言标记丢了的代码块（无语言）里写占位符也认', () => {
    const r = parseTaskEnvelopesDetailed(block('#任务码', AI_TASK, ''), { code })
    expect(r.placeholderCode).toBe(1)
    expect(r.clean).toBe('思路')
  })
  it('码错 / 码对 行为不变', () => {
    const wrong = parseTaskEnvelopesDetailed(block('#ZZ99ZZ', AI_TASK), { code })
    expect(wrong.wrongCode).toBe(1)
    expect(wrong.placeholderCode).toBe(0)
    const ok = parseTaskEnvelopesDetailed(block(`#${code}`, AI_TASK), { code })
    expect(ok.envelopes.map((e) => e.title)).toEqual(['分析目录'])
    expect(ok.placeholderCode).toBe(0)
  })
  it('isExampleEnvelopes 只认示例', () => {
    expect(isExampleEnvelopes([{ title: '初始化项目', goal: 'x' }])).toBe(true)
    expect(isExampleEnvelopes([{ title: '初始化项目', goal: 'x' }, { title: '别的', goal: 'y' }])).toBe(false)
    expect(isExampleEnvelopes([])).toBe(false)
  })
})
