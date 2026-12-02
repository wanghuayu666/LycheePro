<p align="center">
  <img src="docs/images/logo.png" width="96" alt="荔枝Pro LycheePro" />
</p>

<h1 align="center">荔枝Pro · LycheePro</h1>

<p align="center">多网页 AI 账号聚合 · 本地 Agent 执行 · 原样还原多模态回复的桌面应用（macOS / Windows）</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey" alt="macOS | Windows" />
  <img src="https://img.shields.io/badge/Electron-45-47848F" alt="Electron 45" />
</p>

**荔枝Pro** 是 [Web AI Router](https://github.com/wanghuayu666/Web-AI-Router) 的升级版：App界面是基于[BotArk](https://github.com/qybaihe/botark)魔改而来。它把你登录的多个网页版大模型（ChatGPT、Claude、Gemini、Grok、DeepSeek）汇聚到一个窗口里对话，并与本地或局域网里的执行 Agent 打通，实现 **「网页 AI 规划决策 → 执行 Agent 真实落地 → 网页 AI 自动验收交付」** 的完整闭环。不需要浏览器扩展，不需要 Python，没有第三方云端中转，所有数据留在本机。

![荔枝Pro 主界面](docs/images/screenshot.png)

## 一、核心功能

### 1. 多账号网页 AI 聚合与调度
- **五大平台开箱支持**：ChatGPT、Claude、Gemini、Grok、DeepSeek。每个账号一个独立的浏览器分区，同一平台可以登录多个账号，互不干扰。
- **在原网页里自己登录**：荔枝Pro 不保存、不代填密码；内置 Google 登录守卫，避免「此浏览器或应用可能不安全」。
- **路由**：自动轮询空闲账号、按分组发送，或用 `@` 点名某个账号；每个账号都可以随时一键切到「原网页」查看。
- **省内存**：账号页面按热 / 暖 / 冷分级常驻，冷账号休眠，同一出口只保留一个暖账号。

### 2. 统一消息引擎：原生转发五大平台的消息
- 直接转发 ChatGPT、Claude、Gemini、Grok、DeepSeek 原网页的回复，流式逐字输出，在同一个界面里显示。

### 3. 多 Agent 并行执行与自动验收
- **多 Agent 并行**：可以同时勾选多个执行 Agent，网页 AI 把任务拆开后分派给它们并行执行；无依赖的任务同时跑，每个 Agent 还可设置并发任务数。
- **自动派单与验收**：网页 AI 输出带本轮任务码的任务单，荔枝Pro 交给执行 Agent 执行，完成后把结果回传给网页 AI 验收汇报。
- **任务中心**：查看任务队列、执行进度和失败原因，支持一键重试。

### 4. 连接本地 Agent
- **Hermes**：通过 Hermes 的 API Server（本机或局域网的 HTTP 接口）连接，填写地址和 API Key 即可。
- **DeepSeek Harness 等 ACP Agent**：通过 ACP（Agent Client Protocol）连接，荔枝Pro 以子进程方式启动 Agent，用标准输入输出通信。
- 在 设置 → 执行 Agent 里添加，点「测试连接」确认在线。

## 二、相比 Web AI Router 的升级点

| | Web AI Router | 荔枝Pro |
|---|---|---|
| 形态 | Python 路由服务 + 浏览器扩展 + Web 控制台 | **独立桌面应用**（Electron），双击即用，有安装包 |
| 平台 | macOS 为主，Windows / Linux 仅命令行 | **macOS 与 Windows 安装包**（GitHub Actions 自动构建） |
| 网页 AI 接入 | 需在 Chrome 等浏览器里加载扩展、保持标签页 | **内置每账号独立分区**，无需扩展，不依赖外部浏览器 |
| 多账号 | 同账号多标签去重 | **同平台多账号并存**，分组、轮询、@ 点名、热 / 暖 / 冷分级常驻 |
| 回复显示 | 以文字为主，需跳回原窗口看完整内容 | **统一消息引擎**：原生转发五大平台的消息，流式输出 |
| 延迟 | 扩展 → 本地 HTTP → 控制台 | 全部在 Node 主进程内完成，流式增量 ≤50ms 一批 |
| 派单安全 | 任务单格式校验 | **每轮一次性任务码**：只有带本轮码的任务单才会派发，避免 AI 复读旧任务；危险命令确认 |
| 界面 | 原生 HTML 控制台 | 全新设计：可折叠的账号 / 执行 Agent / 会话分区，「对话 | 原网页」一键切换，任务中心可收起，面板宽度可拖拽 |
| 测试 | Python unittest | 89 个测试文件、970+ 用例（vitest），解析器用真实流样例做单测 |

## 三、下载与安装

到 [Releases](../../releases) 下载对应系统的安装包：

- **macOS**：`LycheePro-<版本>-mac-arm64.dmg`（Apple 芯片）或 `-mac-x64.dmg`（Intel）。目前未签名，首次打开请在「访达」里右键 →「打开」，或在 系统设置 → 隐私与安全性 里点「仍要打开」。
- **Windows**：`LycheePro-<版本>-win-x64.exe`（安装版）或 `-win-portable.exe`（免安装）。若 SmartScreen 拦截，点「更多信息」→「仍要运行」。

首次启动后：
1. 左侧「账号」里点平台旁的「＋」添加账号，在打开的原网页里登录。
2. 设置 → 执行 Agent 里添加 Hermes 或 DeepSeek Harness，点「测试连接」。
3. 回到对话，开始提问；需要动手的事，在输入框选择执行 Agent 后由 AI 派单。

## 四、从源码运行

需要 **Node.js 24**（见 `.nvmrc`）。

```bash
npm install
npm run dev          # 开发模式
npm run typecheck    # 类型检查（主进程 + 渲染进程）
npm test             # 单元测试
npm run build:mac    # 打包 macOS（dmg + zip，arm64 与 x64）
npm run build:win    # 打包 Windows（nsis 安装版 + 便携版）
```

### 开发控制端口（用的时候再开）

开发控制端口**默认关闭**。它只监听 `127.0.0.1`、没有鉴权，可以读取消息、截图，并能在账号页面里执行脚本，所以只在开发、回归测试或采集组件模板时临时打开：

```bash
npm run dev:port                                   # 开发模式 + 开启 17322 端口
LIZHI_DEV_PORT=17322 npm run dev                   # 同上（macOS / Linux）
LIZHI_USER_DATA=/tmp/lizhi-dev npm run dev         # 用独立数据目录，不影响日常使用的数据
```

也可以在 设置 → 常规 → 开发 里填入端口，用完点「关闭」。

端口打开后，`/send`、`/eval`、原网页截图默认仍**不能**作用于网页 AI 账号页（返回 403），需要再打开 设置 → 常规 → 开发 →「允许开发端口操作网页 AI 账号」，或临时设环境变量 `LIZHI_DEV_ACCOUNTS=1`。打开后开发端口发出的消息仍受全部风控规则约束（有风控记录的账号拒绝、国内平台敏感内容拦截、长度上限与发送节奏），测试完请关掉。

## 五、实现原理

```
用户输入 ─▶ ChatService 选账号 ─▶ 账号页面：在原生输入框填字、可信输入发送
                                        │
                     页面内 hook fetch / XHR / EventSource / WebSocket
                                        │  逐帧解码（平台适配器）
                                        ▼
            统一消息引擎（EngineNode 增量）─▶ 主进程 CaptureHub ─▶ 渲染进程 EngineMessage
                                        │
                 任务单（带本轮任务码）─▶ TaskService ─▶ 执行 Agent（Hermes / ACP）
                                        │
                           执行结果回传 ─▶ 网页 AI 验收汇报
```

更多见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 与 [`src/engine/README.md`](src/engine/README.md)。

## 六、目录结构

```text
荔枝Pro/
├── src/main/              # 主进程：账号宿主、页面注入与解析器、采集、对话服务、任务、执行 Agent、开发端口
├── src/preload/           # 预加载脚本
├── src/engine/            # 统一消息引擎（解码适配器、增量应用、平台组件模板）
├── src/renderer/          # React 界面
├── src/shared/            # 主进程 / 渲染进程 / 注入脚本共用的类型与协议
├── tests/                 # 组件模板采集、还原度回归、冒烟测试
├── build/                 # 应用图标
├── docs/                  # 架构、贡献指南、截图
├── .github/workflows/     # CI 与 macOS / Windows 构建
├── LICENSE
└── README.md
```

## 七、Roadmap

- [ ] 网页端 AI 作为本地标准 API（OpenAI 兼容接口）对外提供。
- [ ] 更多执行端：本机 CLI（Claude Code / Codex）、SSH、WebSocket 远端执行端。
- [ ] 深色主题。
- [ ] 更多平台组件模板（ChatGPT 组件改为平台模板还原）。
- [ ] macOS 签名公证、Windows 代码签名、自动更新。
- [ ] Linux 安装包。

## 八、隐私与安全

- **不采集凭据**：不读取、转发或上传 cookie、Session Token 或密码；登录状态只存在本机每个账号自己的分区里。
- **本地数据**：会话、账号分区与缓存都在本机（macOS：`~/Library/Application Support/荔枝Pro`；Windows：`%APPDATA%\荔枝Pro`），不在仓库目录内。
- **执行 Agent 密钥**：用系统安全存储（Electron `safeStorage`）加密，不会传到界面进程。
- **危险操作确认**：删除文件、修改系统配置等危险命令默认需要确认。
- **本地日志与发送账本**：日志按天保存在本机数据目录的 `lizhi/logs/`，发送账本在 `lizhi/ledger/`（只记长度、平台、结果与风控事件等元数据，不记消息正文），均保留 30 天。
- **开发端口**默认关闭，详见 [`SECURITY.md`](SECURITY.md)。

## 免责声明

荔枝Pro 通过自动操作各 AI 服务的**官方网页**工作，不是这些服务的官方客户端，与 OpenAI、Anthropic、Google、xAI、DeepSeek、Nous Research 没有任何关联。自动化使用网页可能违反相应服务的使用条款，并可能导致账号受限。请只使用本人合法登录的账号，自行评估风险，并遵守所在地区的法律和各平台条款。

## 与 Web AI Router 的关系

荔枝Pro 由 Web AI Router 的作者重写而来：保留了「网页 AI 规划 → 执行 Agent 落地 → 网页 AI 验收」的思路和执行 Agent 协议，把扩展 + Python 路由 + Web 控制台换成了一个独立桌面应用和全新的消息引擎。

## 作者与开源协议

作者：[wanghuayu666](https://github.com/wanghuayu666)

[MIT License](LICENSE) © 2026 wanghuayu666。欢迎通过 Issue 与 Pull Request 参与共建，贡献前请先读 [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)。

品牌图标来自 [LobeHub Icons](https://github.com/lobehub/lobe-icons)（MIT），相关商标归各自所有者所有，见 [`src/renderer/src/assets/brand/README.md`](src/renderer/src/assets/brand/README.md)。

## 友链

本项目积极参与并认可 [LINUX DO 社区](https://linux.do)，感谢佬友们的支持与反馈。
