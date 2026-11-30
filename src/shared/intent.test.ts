import { describe, expect, it } from 'vitest'
import { aiAsksToDispatch, classifyTaskIntent, classifyTaskIntentDetailed, hasLocalPath } from './intent'

const names = ['Hermes', 'DeepSeek Harness']
const why = (t: string, recent: string[] = []) => classifyTaskIntentDetailed(t, names, recent)
const reasonOf = (t: string, recent: string[] = []) => {
  const r = why(t, recent)
  return r.intent === 'must' ? r.reason : r.intent
}

describe('派单意图（原有用例）', () => {
  it('明确要 Agent → must', () => {
    expect(classifyTaskIntent('让 agent 帮我画一个水果销量柱状图', names)).toBe('must')
    expect(classifyTaskIntent('@Hermes 查一下今天的新闻', names)).toBe('must')
    expect(classifyTaskIntent('交给 Hermes 联网搜一下', names)).toBe('must')
    // 规则扩充后：消息里有本机路径 → 必须派单（原先是 judge）
    expect(classifyTaskIntent('看一下执行机器上 /Users/bob 有哪些文件夹', names)).toBe('must')
    expect(classifyTaskIntent('在我的电脑上建一个 demo 目录', names)).toBe('must')
    expect(classifyTaskIntent('派单：生成一份报告', names)).toBe('must')
  })
  it('明确要 AI 直接答 → never', () => {
    expect(classifyTaskIntent('你直接画一个柱状图就行', names)).toBe('never')
    expect(classifyTaskIntent('不用派单，解释一下这个公式', names)).toBe('never')
  })
  it('没说 → judge', () => {
    expect(classifyTaskIntent('给我一个水果销量柱状图', names)).toBe('judge')
    expect(classifyTaskIntent('今天天气如何', names)).toBe('judge')
    expect(classifyTaskIntent('用 Python 写个快排', names)).toBe('judge')
  })
  it('判定原因', () => {
    expect(why('@Hermes 查一下今天的新闻')).toEqual({ intent: 'must', reason: '点名 Agent' })
    expect(why('派单：生成一份报告')).toEqual({ intent: 'must', reason: '派单' })
    expect(why('你直接回答')).toEqual({ intent: 'never', reason: '要求直接回答' })
    expect(why('今天天气如何')).toEqual({ intent: 'judge' })
  })
})

describe('NEVER 最优先', () => {
  it('有路径也听用户的', () => {
    expect(reasonOf('/Users/alice/a.py 你直接回答就行，不用派单')).toBe('never')
    expect(reasonOf('不用派单，看看 ~/a.txt 是什么')).toBe('never')
  })
})

describe('本机路径', () => {
  it('正例', () => {
    expect(reasonOf('/Users/alice/Desktop/count_ui_images.py 这是啥')).toBe('本机路径')
    expect(reasonOf('~/Downloads/report.pdf 讲了什么')).toBe('本机路径')
    expect(reasonOf('/Volumes/Data/备份 里面有啥')).toBe('本机路径')
    expect(reasonOf('C:\\Users\\me\\a.txt 是什么内容')).toBe('本机路径')
    expect(reasonOf('file:///tmp/x.html 打不开')).toBe('本机路径')
    expect(reasonOf('./scripts/build.sh 是干嘛的')).toBe('本机路径')
  })
  it('请教句带路径也判 must', () => {
    expect(classifyTaskIntent('/etc/hosts 为什么不生效', names)).toBe('must')
  })
  it('反例：网址不算', () => {
    expect(hasLocalPath('https://example.com/Users/a')).toBe(false)
    expect(reasonOf('https://github.com/etc/tmp 这个仓库怎么样')).toBe('judge')
    expect(reasonOf('and/or 是什么意思')).toBe('judge')
  })
})

describe('本地文件引用', () => {
  it('正例', () => {
    expect(reasonOf('看看桌面上那个 txt')).toBe('本地文件引用')
    expect(reasonOf('我电脑上的下载文件夹里有什么')).toBe('本地文件引用')
    expect(reasonOf('总结一下本地那份 pdf 文档')).toBe('本地文件引用')
  })
  it('反例', () => {
    expect(reasonOf('推荐几张好看的壁纸图片')).toBe('judge')
    expect(reasonOf('文件夹一般怎么命名比较好')).toBe('judge')
  })
})

describe('改本地文件', () => {
  it('正例', () => {
    expect(reasonOf('把 ~/a.txt 里的端口改成 8080')).toBe('改本地文件')
    expect(reasonOf('在桌面新建一个文件夹')).toBe('改本地文件')
    expect(reasonOf('把桌面上的截图都删掉')).toBe('改本地文件')
    expect(reasonOf('重命名本地的 notes 文件')).toBe('改本地文件')
  })
  it('反例', () => {
    expect(reasonOf('这段代码怎么改')).toBe('judge')
    expect(reasonOf('帮我把这段文案改得正式一点：今天开会')).toBe('judge')
    expect(reasonOf('帮我把 UTC 时间改成本地时间')).toBe('judge')
  })
})

describe('保存到本地', () => {
  it('正例', () => {
    expect(reasonOf('生成一张图保存到桌面')).toBe('保存到本地')
    expect(reasonOf('把这个视频下载到本地')).toBe('保存到本地')
    expect(reasonOf('导出成表格存到电脑上')).toBe('保存到本地')
  })
  it('反例', () => {
    expect(reasonOf('生成一张图')).toBe('judge')
    expect(reasonOf('写一份周报')).toBe('judge')
  })
})

describe('分析本地项目', () => {
  it('正例', () => {
    expect(reasonOf('分析一下我本地的荔枝项目')).toBe('分析本地项目')
    expect(reasonOf('review 我这个仓库')).toBe('分析本地项目')
    expect(reasonOf('梳理一下桌面上的工程结构')).toBe('分析本地项目')
  })
  it('「这个项目」：上文有本机路径才算本地', () => {
    const recent = ['看看 /Users/alice/Desktop/lizhi', '好的，这是一个 Electron 项目。']
    expect(reasonOf('统计一下这个项目有多少行代码', recent)).toBe('分析本地项目')
    expect(reasonOf('统计一下这个项目有多少行代码')).toBe('judge')
  })
  it('反例', () => {
    expect(reasonOf('分析这段代码\n```js\nconst a = 1\n```')).toBe('judge')
    expect(reasonOf('我的项目经理很难沟通，帮我分析一下')).toBe('judge')
  })
})

describe('改本地项目', () => {
  it('正例', () => {
    expect(reasonOf('帮我修一下荔枝项目的 bug')).toBe('改本地项目')
    expect(reasonOf('把依赖升级到最新')).toBe('改本地项目')
    expect(reasonOf('重构我的项目里的路由模块')).toBe('改本地项目')
    expect(reasonOf('帮我把这个服务部署一下')).toBe('改本地项目')
  })
  it('反例', () => {
    expect(reasonOf('React 项目一般怎么组织')).toBe('judge')
    expect(reasonOf('帮我实现一个排序程序')).toBe('judge')
    expect(reasonOf('推荐几个开源项目')).toBe('judge')
  })
})

describe('执行命令', () => {
  it('正例', () => {
    expect(reasonOf('跑一下 npm test')).toBe('执行命令')
    expect(reasonOf('执行 git pull')).toBe('执行命令')
    expect(reasonOf('帮我运行一下这个脚本')).toBe('执行命令')
    expect(reasonOf('运行 docker ps 看看')).toBe('执行命令')
  })
  it('反例', () => {
    expect(reasonOf('git rebase 是什么意思')).toBe('judge')
    expect(reasonOf('npm 和 yarn 有什么区别')).toBe('judge')
    expect(reasonOf('用 python 写一个爬虫')).toBe('judge')
  })
})

describe('跨机操作', () => {
  it('正例', () => {
    expect(reasonOf('到 MacBook 上看一下 Hermes 日志')).toBe('跨机操作')
    expect(reasonOf('把构建产物同步到 VPS')).toBe('跨机操作')
    expect(reasonOf('ssh 到 192.168.1.5 重启 nginx')).toBe('跨机操作')
    expect(reasonOf('在那台机器上安装 node')).toBe('跨机操作')
  })
  it('反例', () => {
    expect(reasonOf('VPS 怎么选')).toBe('judge')
    expect(reasonOf('看看这款 MacBook 值不值得买')).toBe('judge')
    expect(reasonOf('服务器价格一般多少')).toBe('judge')
  })
})

describe('本机状态与运维', () => {
  it('正例', () => {
    expect(reasonOf('Mac mini 为什么卡，查一下')).toBe('本机状态与运维')
    expect(reasonOf('看看 8080 端口被谁占了')).toBe('本机状态与运维')
    expect(reasonOf('清理一下我的 Mac 磁盘空间')).toBe('本机状态与运维')
  })
  it('反例', () => {
    expect(reasonOf('内存压力是什么')).toBe('judge')
    expect(reasonOf('怎么查看端口占用')).toBe('judge')
    expect(reasonOf('查一下明天天气')).toBe('judge')
  })
})

describe('本机程序与账号', () => {
  it('正例', () => {
    expect(reasonOf('用我电脑上的 Chrome 打开 example.com 并截图')).toBe('本机程序与账号')
    expect(reasonOf('打开我 Mac 上的微信')).toBe('本机程序与账号')
    expect(reasonOf('看看我的邮件有没有新消息')).toBe('本机程序与账号')
  })
  it('反例', () => {
    expect(reasonOf('Chrome 和 Safari 哪个好')).toBe('judge')
    expect(reasonOf('帮我写一封请假邮件')).toBe('judge')
    expect(reasonOf('微信怎么截长图')).toBe('judge')
  })
})

describe('请教句', () => {
  it('没有路径、没有「帮我」→ 不判 must', () => {
    expect(reasonOf('怎么在 Mac 上清理磁盘')).toBe('judge')
    expect(reasonOf('如何把文件保存到桌面')).toBe('judge')
  })
  it('有「帮我」仍按规则', () => {
    expect(reasonOf('帮我看看为什么我的 Mac 内存这么高，查一下进程')).toBe('本机状态与运维')
  })
})

describe('aiAsksToDispatch：AI 反问是否交给 Agent', () => {
  const GROK =
    '【荔枝 · 任务码 6372AT · 必须派单：lizhi-task 代码块第一行写 #6372AT】\n\n这是你桌面上的一个文本文件，文件名是「日本优选.txt」。我目前看不到它的内容。\n\n请确认是否需要我将文件内容完整展示给你？如果要读取，需要交给本地 Agent 执行吗？'
  it('正例', () => {
    expect(aiAsksToDispatch(GROK)).toBe(true)
    expect(aiAsksToDispatch('需要我交给本地 Agent 执行吗')).toBe(true)
    expect(aiAsksToDispatch('要不要让 Hermes 跑一下', ['Hermes'])).toBe(true)
    expect(aiAsksToDispatch('这个脚本我看不到。是否交给执行端处理？')).toBe(true)
    expect(aiAsksToDispatch('我可以派给执行 Agent 去读取，要我这样做吗？')).toBe(true)
  })
  it('反例', () => {
    expect(aiAsksToDispatch('我会交给 Agent 执行，稍等。')).toBe(false)
    expect(aiAsksToDispatch('需要我展开讲讲吗？')).toBe(false)
    expect(aiAsksToDispatch('已经派给 Hermes 执行。', ['Hermes'])).toBe(false)
    expect(aiAsksToDispatch('')).toBe(false)
    // 反问不在末尾 300 字内
    expect(aiAsksToDispatch('需要交给本地 Agent 执行吗？\n' + '正文。'.repeat(120))).toBe(false)
    // 代码块里的字不算
    expect(aiAsksToDispatch('示例：\n```\n需要交给 Agent 执行吗？\n```\n就这样。')).toBe(false)
  })
})
