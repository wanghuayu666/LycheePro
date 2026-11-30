/**
 * 本轮派单意图（荔枝在本地判定，不靠网页 AI 猜）：
 *   must  —— 用户明确要交给执行 Agent，或要用到只有执行 Agent 才能碰的东西（本机路径 / 本地文件 / 本地项目 /
 *            运行命令 / 其他机器 / 本机状态 / 本机程序与账号）：本轮必须输出任务单
 *   never —— 用户明确要 AI 直接回答（你直接画 / 不用派单…）：本轮不发任务码，派不出去
 *   judge —— 都不是：由 AI 按「是否要用到只有执行 Agent 才有的能力」判断，拿不准就问用户
 * 规则表见 FIXPLAN 第 15 节；NEVER 最优先；「怎么 / 如何 / 是什么…」这类请教句（没有路径、没有「帮我 / 你去…」）不判 must。纯函数。
 */
export type TaskIntent = 'must' | 'never' | 'judge'

export interface TaskIntentDetail {
  intent: TaskIntent
  /** 判定类别（中文名），如「本机路径」「改本地项目」「要求直接回答」；judge 时没有 */
  reason?: string
}

const NEVER_RE =
  /(你|ai|AI)\s*(就|来)?\s*直接(回答|回复|画|写|做|给|说|生成|算|告诉)|不(用|要|需要|必)\s*(派单|派任务|下发|交给\s*(agent|Agent|执行|本地))|别\s*(派单|派任务|交给\s*(agent|Agent|执行))|不(用|要)\s*(agent|Agent)|不要让\s*(agent|Agent)/

/** 让 / 交给 / 用 Agent（不点具体名字） */
const AGENT_RE = /(让|叫|请|交给|派给|发给|用|安排|调用)\s*(本地\s*|执行\s*)?(agent|Agent|AGENT|执行\s*端|执行\s*机器?|执行器)/
const DISPATCH_RE = /派单|派个?任务|下发任务/
/** 在我的电脑 / 本机 / 服务器上…（原有规则） */
const ON_MY_MACHINE_RE = /(在|到|去)\s*(我的?|本地|这台|那台|执行)\s*(电脑|本机|mac|Mac|服务器|机器|执行机器?|终端)\s*(上|里)/

/* ---------------------------------------------------------------- 路径与本地标记 */

/** 本机路径（网址里的 /etc/… 等不算：前面紧挨字母数字、点、斜杠、冒号的不认） */
const LOCAL_PATH_RE = new RegExp(
  [
    String.raw`(?<![\w.\-/:%])~\/`,
    String.raw`(?<![\w.\-/:%])\$HOME\/`,
    String.raw`(?<![\w.\-/:%])\/(?:Users|Volumes|opt|etc|var|tmp|private|home|usr|Library|Applications|System|srv|mnt|root)(?:\/|(?=[\s，。,;；:：)）"'”’]|$))`,
    String.raw`(?<![A-Za-z])[A-Za-z]:\\`,
    String.raw`file:\/\/`,
    String.raw`(?<![\w/.])\.\/[\w\-.\u4e00-\u9fa5/]*\.[A-Za-z0-9]{1,8}\b`,
    String.raw`(?<![\w/.])\.\.\/`
  ].join('|')
)

/** 本地标记：我的电脑 / 本机 / 本地 / 桌面上 / 下载里 …（「本地化」「本地时间」之类不算） */
const LOCAL_SRC = String.raw`(?:(?:我的?|这台|那台)\s*(?:电脑|mac|Mac|MacBook|笔记本|主机|机器)|电脑(?:上|里)|本机|本地(?!化|时间|时区|人|生活|新闻|美食|特色|菜|口味|天气|部署大模型)|桌面(?:上|里|的)|(?:在|到|放|存)\s*桌面|下载(?:文件夹|目录|里)|文稿(?:文件夹|目录|里))`
const LOCAL_RE = new RegExp(LOCAL_SRC, 'i')

const FILE_NOUN = String.raw`(?:文件夹|文件|目录|脚本|图片|照片|截图|文档|表格|代码|日志|压缩包|视频|txt|pdf|csv|json|log|py|md|xlsx?|docx?|pptx?|zip)`

/** 请教句：怎么 / 如何 / 是什么 … */
const ASK_RE = /怎么|如何|怎样|教我|是什么|什么是|为什么|原理|区别|啥意思|什么意思/
/** 祈使：帮我 / 你去 / 给我 / 替我（以及「查一下 / 帮忙 / 麻烦」这类明确让人动手的说法） */
const IMPERATIVE_RE = /帮我|你去|给我|替我|帮忙|麻烦你?|查一下|查下|查查/

/* ---------------------------------------------------------------- 各类别 */

/** 本地文件引用：本地标记 + 文件类名词 */
const LOCAL_FILE_RE = new RegExp(`${LOCAL_SRC}[^。！？!?\\n]{0,12}?${FILE_NOUN}`, 'i')

/** 改本地文件：改动类动词（与本地标记或路径同时出现） */
const EDIT_VERB_RE = /改|修改|编辑|重命名|删除|删掉|移动|挪到|复制|拷贝|新建|创建|建一个|建个|写入|覆盖|替换|追加|合并/

/** 保存到本地 */
const SAVE_RE = new RegExp(
  String.raw`(?:保存|另存|下载|导出|存|放|写)(?:一份|下来|起来|成文件)?\s*(?:到|在|至|进)\s*(?:我的?)?\s*(?:桌面|本地|电脑|本机|mac|Mac|下载|文稿|~\/|\/(?:Users|Volumes|tmp|opt)\b)`
)

/** 项目类名词（「代码」单独出现时要有本地标记才算） */
const PROJ_NOUN = String.raw`(?:项目(?!经理|管理|组)|仓库|repo|代码库|工程|源码|codebase|目录)`
const ANALYZE_VERB_RE = /分析|看看|看一下|看下|检查|审查|review|梳理|解读|统计|扫描|排查|找\s*bug|找问题|读一下|读读/i
const FIX_VERB_RE = /改|修|修复|重构|升级|实现|加(?:个|一个)?功能|接入|部署|构建|编译|打包|运行|跑|测试|安装|卸载|更新|build|deploy|install/i
const FIX_NOUN_RE = /项目(?!经理|管理|组)|仓库|repo|代码库|工程|源码|codebase|目录|服务|程序|依赖/i
/** 「帮我实现一个 xx 程序」是让 AI 写新东西，不是改本地已有的 */
const CREATE_NEW_RE = /(?<![这那哪])(?:一个|一款|一套|个)[^，。,\n]{0,8}?(?:项目|程序|服务|工程|仓库)/

/** 执行命令 */
const CMD_TOOL = String.raw`(?:npm|pnpm|yarn|npx|pip3?|brew|git|docker|kubectl|ssh|scp|rsync|launchctl|systemctl|python3?|node|make|cargo|bun|deno|ls|grep|curl|chmod|chown|kill|pkill|lsof|df|du)`
const RUN_CMD_RE = new RegExp(String.raw`(?:运行|执行|跑一下|跑下|跑|run)\s*(?:一下|下)?\s*[\`'"“]?${CMD_TOOL}\b`, 'i')
const RUN_ASK_RE = /(?:帮我|你去|给我|替我|麻烦你?)\s*.{0,6}?(?:运行|执行|跑)\s*.{0,8}?(?:命令|脚本|测试|一下)/

/** 跨机操作：到 / 在 / 连 / 同步到 … + 其他机器，或 机器名 + 上 / 里 */
const REMOTE = String.raw`(?:VPS|vps|云主机|服务器|NAS|nas|树莓派|MacBook|Mac\s*mini|macmini|内网机器?|另一台(?:电脑|机器|mac|Mac)?|那台(?:电脑|机器|mac|Mac)?|\d{1,3}(?:\.\d{1,3}){3}|[\w-]+\.local\b)`
const REMOTE_PLACE_RE = new RegExp(
  String.raw`(?:到|在|去|连|连上|登录|登陆|上传到|同步到|传到|拷到|部署到|ssh\s*到?)\s*(?:我的|那台|另一台)?\s*${REMOTE}|${REMOTE}\s*(?:上|里)|\b(?:ssh|scp|rsync)\b|tailscale|另一台(?:电脑|机器|mac|Mac)|那台(?:电脑|机器|mac|Mac)`,
  'i'
)
const REMOTE_ACT_RE = /登录|登陆|连|部署|同步|拷贝|复制|传|上传|下载|查看|看一下|看看|看下|重启|检查|执行|安装|跑|运行|查|拉取|推送/

/** 本机状态与运维 */
const OPS_VERB_RE = /查看|查一下|查下|查|检查|诊断|清理|重启|杀掉|杀死|关掉|看看|看一下|看下|排查|结束掉?/
const OPS_TARGET_RE = /CPU|cpu|内存|磁盘|硬盘|存储空间|空间|进程|端口|日志|网络|网速|卡顿|卡|温度|电量|电池|启动项|服务|风扇/
const MACHINE_RE = /本机|这台|我的?\s*(?:Mac|mac|电脑|笔记本|MacBook)|Mac\s*mini|电脑|系统/
const PORT_NUM_RE = /\d{2,5}\s*端口|端口\s*\d{2,5}/

/** 本机程序与账号 */
const APP_VERB_RE = /打开|操作|登录|登陆|启动|关闭|点开|截图|截个图|用/
const APP_LOCAL_RE =
  /(?:我|本机|电脑|mac|Mac)\s*(?:上|里)?\s*的?\s*(?:App|app|应用|浏览器|Chrome|chrome|Safari|Finder|访达|微信|终端|Terminal|VS\s*Code|Xcode|程序|软件|备忘录|日历|邮件|Mail)/
const PERSONAL_DATA_RE = /(?:读取|读一下|看看|看一下|查看|查一下|整理|翻一下|搜一下)\s*我的?\s*(?:邮件|邮箱|日历|备忘录|照片|相册|通讯录|钥匙串|聊天记录|浏览记录|书签)/

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 文本里有没有本机路径 */
export function hasLocalPath(text: string): boolean {
  return LOCAL_PATH_RE.test(text || '')
}

/** 用户贴了代码（```）：此时「代码 / 项目」这类词多半指贴的内容 */
function pastedCode(t: string): boolean {
  return /```/.test(t)
}

/**
 * 判定本轮派单意图并给出类别。recentTexts：本会话最近几条消息的文字（新的在后，最多看 6 条），
 * 上文出现过本机路径时「这个 / 那个项目」视为本地项目。
 */
export function classifyTaskIntentDetailed(text: string, agentNames: string[] = [], recentTexts: string[] = []): TaskIntentDetail {
  const t = (text || '').trim()
  if (!t) return { intent: 'judge' }
  if (NEVER_RE.test(t)) return { intent: 'never', reason: '要求直接回答' }

  // 点名 Agent / 派单（最明确，请教句也算）
  for (const n of agentNames) {
    const name = n.trim()
    if (!name) continue
    const e = escapeRe(name)
    if (new RegExp(`@\\s*${e}`, 'i').test(t) || new RegExp(`(让|叫|请|交给|派给|发给|用|安排|调用)\\s*${e}`, 'i').test(t)) {
      return { intent: 'must', reason: '点名 Agent' }
    }
  }
  if (AGENT_RE.test(t)) return { intent: 'must', reason: '点名 Agent' }
  if (DISPATCH_RE.test(t)) return { intent: 'must', reason: '派单' }

  const path = hasLocalPath(t)
  // 请教句：问知识，不是让人动手
  if (!path && ASK_RE.test(t) && !IMPERATIVE_RE.test(t)) return { intent: 'judge' }

  const local = LOCAL_RE.test(t)
  const pasted = pastedCode(t)
  const recentPath = recentTexts.slice(-6).some((x) => hasLocalPath(x))
  // 本地项目的指代：本地 / 我的 / 桌面上的 / 电脑上的；上文有本机路径时「这个 / 那个」也算
  const projOwner = recentPath ? String.raw`(?:本地|我的?|我这个|桌面上?的?|电脑上的?|这个|那个)` : String.raw`(?:本地|我的?|我这个|桌面上?的?|电脑上的?)`
  const localProj = new RegExp(`${projOwner}\\s*[^。！？!?\\n]{0,10}?${PROJ_NOUN}`, 'i').test(t) || (local && /代码|项目|仓库|工程/.test(t))
  const imperative = IMPERATIVE_RE.test(t) || /(^|[\s，,。])把/.test(t)
  const must = (reason: string): TaskIntentDetail => ({ intent: 'must', reason })

  // 跨机操作
  if (REMOTE_PLACE_RE.test(t) && REMOTE_ACT_RE.test(t)) return must('跨机操作')
  // 执行命令
  if (RUN_CMD_RE.test(t) || RUN_ASK_RE.test(t)) return must('执行命令')
  // 本机状态与运维
  if (OPS_VERB_RE.test(t) && OPS_TARGET_RE.test(t) && (MACHINE_RE.test(t) || PORT_NUM_RE.test(t))) return must('本机状态与运维')
  // 本机程序与账号
  if ((APP_VERB_RE.test(t) && APP_LOCAL_RE.test(t)) || PERSONAL_DATA_RE.test(t)) return must('本机程序与账号')
  // 改本地项目
  const fixNoun = FIX_NOUN_RE.test(t)
  if (FIX_VERB_RE.test(t) && (localProj || (path && fixNoun) || (!pasted && imperative && fixNoun && !CREATE_NEW_RE.test(t)))) return must('改本地项目')
  // 分析本地项目
  if (ANALYZE_VERB_RE.test(t) && (localProj || (path && new RegExp(PROJ_NOUN, 'i').test(t))) && (!pasted || local || path)) return must('分析本地项目')
  // 保存到本地
  if (SAVE_RE.test(t)) return must('保存到本地')
  // 改本地文件
  if (EDIT_VERB_RE.test(t) && (path || local)) return must('改本地文件')
  // 本地文件引用
  if (LOCAL_FILE_RE.test(t)) return must('本地文件引用')
  // 本机路径
  if (path) return must('本机路径')
  // 在我的电脑 / 服务器上…（原有规则）
  if (ON_MY_MACHINE_RE.test(t)) return must('在我电脑上')
  return { intent: 'judge' }
}

export function classifyTaskIntent(text: string, agentNames: string[] = [], recentTexts: string[] = []): TaskIntent {
  return classifyTaskIntentDetailed(text, agentNames, recentTexts).intent
}

/* ---------------------------------------------------------------- AI 反问「要不要交给 Agent」 */

/** 反问的开头：需要 / 要不要 / 是否 / 要我 / 可以 / 让我 … */
const ASKBACK_LEAD = String.raw`(?:是否需要|需不需要|需要|要不要|是否|要我|让我|我可以|可以|你希望|你想|您希望|您想|您需要|你需要)`
/** 交给 / 派给 / 让 / 用 … */
const ASKBACK_VERB = String.raw`(?:交给|交由|派给|派单给|发给|转给|让|用|安排|调用)`
/** 通用的执行端说法 */
const ASKBACK_AGENT = String.raw`(?:执行\s*Agent|本地\s*Agent|Agent|agent|AGENT|执行端|执行器|执行\s*机器?)`
/** 结尾：执行 / 处理 / 跑 / 吗 / ？ */
const ASKBACK_TAIL = String.raw`(?:执行|处理|跑|运行|操作|读取|查看|吗|么|呢|？|\?)`
/** 这一句确实是在问：有问号 / 吗么呢 / 要不要 / 是否 / 需不需要 */
const QUESTION_RE = /[？?]|[吗么呢]\s*$|要不要|需不需要|是否/

/**
 * AI 在回复末尾是不是在反问用户「要不要交给（本地）Agent 执行」（「由你判断」档时荔枝据此挂派单确认卡）。
 * 只看最后 300 字、按句子判断；只描述打算（「我会交给 Agent」）或问别的事（「需要我展开讲讲吗」）不算。纯函数。
 */
export function aiAsksToDispatch(text: string, agentNames: string[] = []): boolean {
  if (!text) return false
  // 去掉代码块（任务单 / 示例代码里的字不算）
  const plain = text.replace(/```[\s\S]*?(```|$)/g, '\n')
  const tail = plain.slice(-300)
  const names = agentNames.map((n) => n.trim()).filter(Boolean).map(escapeRe)
  const agent = names.length ? `(?:${ASKBACK_AGENT}|${names.join('|')})` : ASKBACK_AGENT
  const re = new RegExp(`${ASKBACK_LEAD}[^。！？!?\\n]{0,30}?${ASKBACK_VERB}\\s*(?:本地|你电脑上的|你的)?\\s*(?:的\\s*)?${agent}[^。！？!?\\n]{0,24}?${ASKBACK_TAIL}`, 'i')
  // 按句子切（保留句末标点），只看真正的问句
  const sentences = tail.match(/[^。！？!?\n]+[。！？!?]*/g) ?? []
  return sentences.some((s) => re.test(s) && QUESTION_RE.test(s.trim()))
}
