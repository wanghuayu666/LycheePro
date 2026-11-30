# 荔枝Pro · 工程架构

独立的 Electron 应用。账号登录体系（每账号独立分区 WebContentsView、登录检测、Google OAuth UA 守卫、弹窗处理）与执行 Agent（Hermes API、DeepSeek Harness ACP）参考了作者早先的 WebAI router 工程。
- 全部在 Node 主进程内完成，不依赖 Python sidecar 或浏览器扩展，降低延迟。

## 技术栈
Electron 45 · electron-vite 6 · React 19 · Tailwind 4 · zustand · lucide-react。
渲染：react-markdown + remark-gfm + remark-math + rehype-katex + shiki + mermaid + echarts；artifact 用沙箱 iframe。
存储：JSON 文件（`app.getPath('userData')/lizhi/*.json`，原子写入），资源缓存 `userData/lizhi/assets/<sha256>.<ext>`，通过自定义协议 `lizhi-asset://` 提供。
机密（Hermes API Key）：Electron `safeStorage` 加密后存盘，绝不回传渲染进程。

## 目录与归属
```
src/shared/        types.ts（LzBlock 等）、api.ts（window.lizhi 接口）、capture.ts（页面↔主进程协议）  ← 契约，改动需同步
src/main/
  index.ts         应用入口、窗口、协议注册、ipc 装配                         [shell]
  ipc.ts           把 LizhiApi 每个方法注册为 ipcMain.handle('lz:<group>:<method>')   [shell]
  store/           jsonStore、settings、conversations/messages 存储              [shell]
  accounts/        AccountHost（每账号 WebContentsView, partition persist:lz-<id>）、loginDetect、googleOAuth 守卫、代理  [accounts]
  capture/         CaptureHub（接收页面 CapUp、合成 LzMessage、资源下载、截图）、assets（缓存+协议）       [capture]
  inject/          页面 MAIN world 注入脚本（按平台：hook fetch/XHR/SSE/WS、解析器→LzDelta、DOM 观察与 L2 快照、发送自动化） [capture]
  chat/            ChatService：send / stop / regenerate / 路由（auto 选空闲账号）/ 协作前言 / 任务单解析  [capture]
  agents/          Executor 接口、HermesExecutor、AcpExecutor（DeepSeek Harness）、AgentManager            [agents]
  tasks/           TaskService：任务队列、依赖、闭环回灌、护栏                                           [agents]
  dev/             开发控制端口（127.0.0.1:devPort）：发送提示词、读取消息块、窗口截图，用于还原度回归  [capture]
src/preload/
  index.ts         contextBridge 暴露 window.lizhi                                                    [shell]
  worker.ts        账号页面 preload：转发 CapUp/CapDown；在 document-start 注入 MAIN world 脚本          [capture]
src/renderer/src/
  App.tsx / layout  三栏：左账号栏、中对话、右任务中心；设置页                                        [ui]
  chat/            对话视图、消息头、调度提示、输入区（网页 AI / 执行 Agent 选择胶囊、@点名、/命令、附件） [ui]
  engine/          统一消息引擎的渲染侧（EngineMessage、WidgetHost、各节点渲染器）            [engine]
  settings/        执行 Agent / 网页 AI 账号 / 代理池 / 常规与安全 / 关于                               [ui]
  taskcenter/      右侧任务中心                                                                       [ui]
  store/           zustand：accounts、agents、chat、tasks、settings                                   [ui]
```

## 对话层要点（capture + blocks 必读）
1. 用户发送 → ChatService 选账号 → 通过 CapDown.send 让页面在**原生输入框**填字、贴附件、点发送。
2. 页面注入脚本 hook fetch/XHR/EventSource，识别生成请求，**逐帧解析**为 LzDelta（markdown 追加、thinking、code、image 资源指针、artifact 源码、搜索引用、工具调用…）→ 节流 ≤50ms 一批上报（低延迟是硬指标）。
3. 流结束 → 发出 turn_final。只有网络流完全没拿到正文时，页面侧才用 DOM 纯文本兜底（不做镜像、不截屏）。
4. 主进程 CaptureHub 合成 LzMessage，资源下载走该账号 session（带 cookie），存入缓存后把块里的 asset.url 改成 lizhi-asset://。
5. 渲染进程经统一消息引擎（src/engine）按节点渲染，统一用荔枝样式。

## 平台网络端点（来自参考工程实测，2026-11）
- ChatGPT: POST `/backend-api/(f/)?conversation`（SSE，delta 编码 v1：add/append/patch，省略 p 时续写上一路径；parts 中含 image_asset_pointer；content_type: text/multimodal_text/code/execution_output/thoughts/reasoning_recap；`/backend-api/conversation/<id>` 可取全量；文件下载 `/backend-api/files/download/<id>`；鉴权头 authorization 可从页面请求中记忆或 `/api/auth/session` 取）
- Claude: POST `/api/organizations/<org>/chat_conversations/<id>/completion`（SSE：content_block_start/delta/stop，type text/thinking/tool_use；artifacts 通过 tool_use name=artifacts 的 input_json_delta 流式给出 {id,type,title,content,command}）
- Gemini: XHR POST `.../StreamGenerate`（`)]}'` + 长度前缀分块，`[["wrb.fr",null,"<json>"]]`，内层 [4][0][1][0] 为累计正文，[4][0][37] 思考；生成图片在候选的 [12] 附近，具体以 DOM 复核兜底）
- Grok: POST `/rest/app-chat/conversations/...`（NDJSON `{"result":{"response":{"token","isThinking","modelResponse"}}}`，生成图片见 `generatedImageUrls` / `streamingImageGenerationResponse`）
- DeepSeek: POST `/api/v0/chat/completion`（SSE：`{"p":"response/fragments/-1/content","o":"APPEND","v":".."}`，fragments 类型 THINK/RESPONSE/SEARCH）

## 约定
- 所有 id 用 `crypto.randomUUID()`；时间用 `Date.now()`。
- 中文 UI 文案；代码注释中文。
- 不得在日志里打印 cookie / token / API Key。
- 每个模块自带 vitest 单测（解析器必须有用样例流做的单测）。
