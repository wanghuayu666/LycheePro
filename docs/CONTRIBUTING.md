# 贡献指南

先读 [`ARCHITECTURE.md`](ARCHITECTURE.md)、`src/shared/*.ts`、`src/main/contracts.ts`、`src/main/ipc.ts` 和 [`src/engine/README.md`](../src/engine/README.md)。

## 约定

- **契约**：`src/shared/` 与 `src/main/contracts.ts` 是主进程、渲染进程、注入脚本共用的契约。修改时只做向后兼容的新增，并在 PR 里写明。
- **引用**：主进程用 `@shared/...`；渲染进程用 `@/...` 和 `@shared/...`。
- **文案与注释**：界面中文；代码注释中文。
- **安全**：不在日志、测试样例、PR 里放 cookie、token、API Key、账号邮箱或真实对话内容。抓取的流样例（`fixtures/`）提交前先脱敏。
- **依赖**：新增依赖请在 PR 里说明理由。
- **完整实现**：不留 TODO 占位实现。

## 提交前

```bash
npm run typecheck
npm test
```

解析器改动必须附上用样例流做的单测（`src/main/inject/parsers/__tests__/fixtures/`）。

## 新增平台 / 组件模板 / 节点类型

见 [`src/engine/README.md`](../src/engine/README.md) 的「扩展」一节。组件模板采集脚本 `tests/templates/harvest.mjs` 需要开启开发端口。
