# 安全说明

## 报告漏洞

请不要在公开 issue 里报告安全问题。请通过 GitHub Security Advisories 私下报告，并附上复现步骤：
https://github.com/wanghuayu666/LycheePro/security/advisories/new

## 需要注意的设计

- **开发控制端口（`devPort`，默认 `0` 即关闭，可用 `LIZHI_DEV_PORT` 或设置临时打开）**：只监听 `127.0.0.1`，但没有鉴权。它可以列出账号与消息、截图，并通过 `POST /eval` 在已登录的账号页面里执行任意 JavaScript；`POST /send` 会真实发送消息并可能触发派单。本机上的任何进程都能调用它。端口打开后，`/send`、`/eval` 与原网页截图要作用于网页 AI 账号页，还需打开设置里的「允许开发端口操作网页 AI 账号」或设环境变量 `LIZHI_DEV_ACCOUNTS=1`（否则返回 403）。不用时请在设置里设回 `0`。
- **执行 Agent**：派单会让本地或局域网里的 Agent 真实执行命令。危险操作有确认护栏（`src/main/tasks/danger.ts`），但请只连接你信任的 Agent。
- **账号分区**：每个账号的 cookie 与本地存储保存在 `~/Library/Application Support/荔枝Pro/Partitions/lz-<id>`。拷贝这个目录等于拷贝登录状态。
- 日志与汇报里不会输出 cookie、token、API Key。如发现泄露，请按上面的方式报告。
