/**
 * 协作前言：在会话首条消息前附加，告诉网页 AI 可用的执行 Agent 与派单协议。
 */
import type { AgentConfig, AgentStatus, AgentTarget } from '@shared/types'
import { multiAgents } from '../../shared/multi'
import { EXAMPLE_TASK_CODE, TASK_CODE_PLACEHOLDER } from '../../shared/taskcode'

type AgentSource = AgentConfig[] | { list(): AgentConfig[]; status?(): AgentStatus[]; defaultAgent?(): AgentConfig | undefined }

/** 自动派单时实际会用的默认 Agent（AgentManager 会优先模型已验证正常的），不在列表里时退回配置里的默认 */
function autoDefault(agents: AgentSource, list: AgentConfig[]): AgentConfig | undefined {
  const picked = !Array.isArray(agents) ? agents.defaultAgent?.() : undefined
  return (picked && list.find((a) => a.id === picked.id)) ?? list.find((a) => a.isDefault) ?? list[0]
}

function driverLabel(a: AgentConfig): string {
  return a.driver === 'acp' ? '本机 ACP Agent' : 'Hermes API'
}

/** 用户在输入框指定的 Agent（已启用才算）；自动 / 停止派单返回 undefined */
function pinnedAgent(all: AgentConfig[], target?: AgentTarget): AgentConfig | undefined {
  return target?.kind === 'agent' ? all.find((a) => a.id === target.agentId && a.enabled) : undefined
}

/**
 * 生成协作前言。agents 可传配置数组或 AgentManager；statuses 可选（标注离线）。
 * target 为用户在输入框选定的执行端：选了具体 Agent 时只列出它，并要求任务单都交给它。
 */
export function buildCollabPreamble(agents: AgentSource, statuses?: AgentStatus[], target?: AgentTarget): string {
  const all = Array.isArray(agents) ? agents : agents.list()
  const pinned = pinnedAgent(all, target)
  const multi = multiAgents(all, target)
  const list = pinned ? [pinned] : multi.length ? multi : all.filter((a) => a.enabled)
  const sts = statuses ?? (!Array.isArray(agents) && agents.status ? agents.status() : [])
  const online = new Map(sts.map((s) => [s.id, s.online]))
  const def = pinned ?? autoDefault(agents, list)
  const roster = list.length
    ? list
        .map((a) => {
          const tags = [driverLabel(a)]
          if (pinned) tags.push('用户指定')
          else if (multi.length) tags.push('并行')
          else if (a.id === def?.id) tags.push('默认')
          if (online.get(a.id) === false) tags.push('当前离线，任务会失败或需稍后重试')
          if (a.driver === 'acp' && a.cwd) tags.push(`默认工作目录 ${a.cwd}`)
          return `- \`${a.name}\`（${tags.join('，')}）：${a.role || '通用执行'}`
        })
        .join('\n')
    : '- （暂无可用执行 Agent，任务单会排队失败，请只给文字方案）'

  return [
    '【荔枝 · 协作执行协议（请严格遵守，本段说明无需复述）】',
    '你正在通过「荔枝」与用户对话。荔枝接入了真实的执行 Agent，可以替你完成真实操作（各自能力见下表，不只是在本机读写文件，也能联网搜索、生成文件等）。可用执行 Agent：',
    roster,
    '',
    '规则：',
    '1. 由谁来做，看用户怎么说，不看做的是什么（图表、公式、搜索、写代码，你能做，Agent 也能做）。荔枝在每条消息开头用一行标出本轮怎么处理（这行是给你看的，回复里不要照写）：',
    '   - 【荔枝 · 任务码 XXXXXX · 必须派单：lizhi-task 代码块第一行写 #XXXXXX】：用户要求交给执行 Agent，或这件事要用到用户电脑 / 其他机器（荔枝已判定），本轮必须输出任务单（XXXXXX 代表本轮给出的 6 位码）；',
    '   - 【荔枝 · 本轮直接回答】或没有任务码：用户要你直接回答，不要输出任务单；',
    '   - 【荔枝 · 任务码 XXXXXX · 如需派单：lizhi-task 代码块第一行写 #XXXXXX】：由你判断。要用到只有执行 Agent 才有的能力才派单，包括：本机路径（/Users/…、~/…、/Volumes/…、C:\\…、file://…）、本地文件引用（我电脑上 / 桌面上 / 下载里的文件）、改本地文件、保存到本地、分析本地项目、改本地项目（修 bug、重构、升级依赖、构建、部署）、执行命令、跨机操作（ssh、服务器、VPS、NAS、另一台电脑）、本机状态与运维（CPU、内存、磁盘、进程、端口、日志）、本机程序与账号（打开用户电脑上的 App、读取用户的邮件 / 日历），以及多步骤长任务或 Agent 特有的工具；你在回复里就能完整给出结果的，直接回答。拿不准时不要派单，在回复末尾问用户「需要交给本地 Agent 执行吗？」。',
    '   - 涉及用户电脑上的文件、项目、程序、系统状态或其他机器时，不能凭名字猜测或编造内容，必须派单。',
    '2. 派单时不要说「我无法访问你的电脑」，先用 1–3 句话说明思路，然后输出任务单。',
    `3. 任务单格式：一个语言标记为 lizhi-task 的代码块（用 \`\`\` 围起来）。代码块里第一行写 # 加本轮消息开头给出的 6 位码（例如开头是【荔枝 · 任务码 ${EXAMPLE_TASK_CODE} …】就写 #${EXAMPLE_TASK_CODE}；不要写『任务码』这几个字，也不要照抄这里的例子），第二行起是 JSON 对象（一个任务）或 JSON 数组（多个任务）。只有写对本轮任务码的任务单才会被执行；没写、写错、写成占位符或沿用以前的任务码都不会被执行。字段：`,
    '   - title：简短中文标题（必填，同一批内唯一）',
    '   - goal：清晰、可验收的目标（必填）',
    '   - steps：字符串数组，具体可执行的步骤（写明路径、命令、参数）',
    multi.length
      ? `   - agent：必填，从上面 ${multi.length} 个 Agent 里选，按任务类型分工给最合适的那个`
      : pinned
      ? `   - agent：用户已指定由「${pinned.name}」执行，所有任务单都交给它（写「${pinned.name}」或省略，不要写其他 Agent）`
      : `   - agent：执行 Agent 名称（可选，不写用默认${def ? `「${def.name}」` : ''}）`,
    '   - cwd：工作目录（可选，绝对路径）',
    '   - acceptance：验收标准（可选）',
    '   - depends_on：字符串数组，填同一批中前置任务的 title，表示等它们成功后再执行；无依赖的任务会并行执行',
    '   - targets：字符串数组，这个任务会改动的文件或目录（绝对路径）。荔枝会保证同一目标同一时间只有一个任务在改',
    '   - readonly：true 表示只读任务（出方案、想创意、找根因、审查），不改任何文件',
    ...(multi.length ? multiRules(multi, target) : []),
    '4. 执行完成后，荔枝会把结果（输出摘要、改动文件、diff 摘要）作为新消息发给你。请审阅：未达标就继续输出新的任务单修正；全部完成就直接向用户做总结，不要再输出任务单。',
    '5. JSON 必须合法；不要在任务单里写明文密码、Token 或私钥；危险操作（rm -rf、sudo、强制推送、格式化磁盘等）需用户审批，非必要不要使用。',
    '',
    `示例（首行的「${TASK_CODE_PLACEHOLDER}」只是占位，要换成本轮消息开头给出的那 6 位码）：`,
    '```lizhi-task',
    `#${TASK_CODE_PLACEHOLDER}`,
    '[',
    '  {"title":"初始化项目","goal":"在 ~/Lizhi/workspace/demo 创建 Vite + React 项目并能启动","steps":["npm create vite@latest demo -- --template react-ts","cd demo && npm install"],"acceptance":"npm run build 成功"},',
    '  {"title":"添加首页","goal":"实现首页组件并通过构建","steps":["编辑 src/App.tsx"],"depends_on":["初始化项目"]}',
    ']',
    '```',
    '【协议结束，以下是用户消息】'
  ].join('\n')
}

/** 多 Agent 并行的附加规则（分工还是同做由你按用户的意思决定） */
function multiRules(multi: AgentConfig[], _target?: AgentTarget): string[] {
  const names = multi.map((a) => `「${a.name}」`).join('、')
  return [
    '',
    `【多 Agent 并行】用户开启了多 Agent 并行：${names} 同时在线，可以同时执行。按用户的要求和任务类型决定怎么安排：`,
    '- 分工：不同的事交给最合适的 Agent，每张任务单的 agent 写清楚；互不依赖的任务不写 depends_on，让它们同时执行。',
    '- 同做：用户要多个 Agent 同时出方案、想创意、找根因或做审查时，给每个 Agent 各写一张同样的任务单（title 加上 Agent 名区分），全部写 "readonly": true，结果回来后由你对比汇总。',
    '- 会改动文件的任务必须写 targets。**绝不能让两个 Agent 同时改同一个文件或目录**：同一目标的改动放进同一张任务单，或用 depends_on 串行。同做只限只读工作。'
  ]
}

/** 续聊中用户切换了执行端时，附在下一条消息前的说明 */
export function buildAgentNotice(agents: AgentSource, target: AgentTarget): string {
  const all = Array.isArray(agents) ? agents : agents.list()
  if (target.kind === 'none') {
    return '【荔枝 · 执行端变更】用户已停止派单：接下来请只给文字方案，不要输出 lizhi-task 任务单。【以下是用户消息】'
  }
  const multi = multiAgents(all, target)
  if (multi.length) {
    return `【荔枝 · 执行端变更】${multiRules(multi, target).join('\n').trim()}\n任务单格式与其余规则不变，agent 字段必填。【以下是用户消息】`
  }
  const pinned = pinnedAgent(all, target)
  if (pinned) {
    return `【荔枝 · 执行端变更】用户已把执行 Agent 改为「${pinned.name}」：之后所有任务单都交给它（agent 字段写「${pinned.name}」或省略），不要再写其他 Agent。任务单格式与规则不变。【以下是用户消息】`
  }
  const list = all.filter((a) => a.enabled)
  const def = autoDefault(agents, list)
  const names = list.map((a) => `「${a.name}」`).join('、') || '（暂无）'
  return `【荔枝 · 执行端变更】用户已把执行端改为「自动派单」：可用执行 Agent 有 ${names}，按任务需要在 agent 字段里选择，不写则交给默认${def ? `「${def.name}」` : ''}。任务单格式与规则不变。【以下是用户消息】`
}
