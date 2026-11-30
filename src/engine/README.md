# 消息显示引擎（荔枝Pro）

所有平台的回复只经这一个引擎：**网络流 → 平台适配器解码 → 统一引擎节点 → 增量应用 → `<EngineMessage>` 渲染（荔枝自己的样式）**。
不做镜像、不复制网页 DOM、不截屏；只有网络流完全没拿到正文时，页面侧才用 DOM 纯文本兜底。

```
src/engine/
  README.md
  core/                         主进程 / 渲染进程 / 页面注入脚本共用（无 DOM、无 Node 依赖）
    index.ts                    对外：类型 + 增量应用（渲染进程只用这一层，不打包解码器）
    types.ts                    统一消息结构：EngineNode / EngineMessage / EngineDelta / WidgetNode / EngineRawRef …
    apply.ts                    增量应用（唯一实现）：applyDeltas / applyFinal / mergeNode / appendText / textKeyOf / assetOf
    decode.ts                   解码侧：平台适配器注册表 registerAdapter / adapterFor / platformOf / classifyRequest / createDecoder
    adapters/<platform>.ts      每个平台一个适配器，包住 src/main/inject/parsers/<platform>.ts 的流解码器
    __tests__/
  templates/                    平台组件模板（渲染进程用，含 ?raw 资产；无 DOM 依赖，可单测）
    types.ts                    WidgetTemplate：id / match / html 骨架 / css / initialState / view(data,state,env) / interactions
    render.ts                   绑定器：{{路径}}、{{#each}}、{{#if}}/{{else}}、{{#unless}}，值一律转义
    interactions.ts             交互声明（set / clear / toggle）与 data-lz-on 解析（纯函数）
    registry.ts                 registerTemplate / findTemplate(节点) / listTemplates
    css.ts                      样式拆分：@font-face / @property 挂文档级，其余进 Shadow DOM
    <platform>/<type>.{html,css,ts}  骨架（手工标注占位）、采集的裁剪样式、数据→显示值
    __tests__/
src/renderer/src/engine/        渲染侧（渲染进程）
  index.ts                      对外：EngineMessage / EngineUserContent / WidgetHost / registerWidgetTemplate / widgetRoute / applyDeltas / EngineGallery
  EngineMessage.tsx             唯一的回复渲染入口（对话框只调用它）
  WidgetHost.tsx                组件节点的唯一入口（沙盒代码 / 平台模板 + 数据 / 过渡期重画 / 原始数据卡）
  widgetRoute.ts                组件分路（纯函数）
  nodes/                        各类节点的渲染器（引擎内部，外部不要直接引用）
```

## 统一消息结构

`EngineNode` 就是全应用存盘、IPC、渲染用的那一个结构（历史名字 `LzBlock`，定义暂在 `src/shared/types.ts`，`core/types.ts` 是它的引擎类型面；只有一套，没有映射层）。

| 节点 kind | 内容 |
|---|---|
| `markdown` | 段落；**公式、表格保留在平台原文的 Markdown 里**（各平台方言原样，渲染器统一处理） |
| `code` | 代码块（语言、文件名） |
| `thinking` | 思考（秒数、标题） |
| `tool` | 工具调用（输入、输出、状态） |
| `search` / `citations` | 搜索结果 / 引用来源 |
| `image` / `gallery` / `file` / `video` / `audio` | 图片 / 文件（资源由主进程下载到 `lizhi-asset://`） |
| `chart` / `diagram` / `artifact` | 图表、架构图、可运行产物（沙盒） |
| `widget` | 平台组件：`platform` + `widget` + `data`（流里的原始数据原样保留） |
| `error` / `task` | 错误 / 额度提示卡、派单卡（荔枝自己的节点） |
| `snapshot` / `screenshot` | 只存在于旧会话（Pro 不再产生）：前者显示一行占位，后者按图片显示 |

每个节点可带 `raw?: { platform, path?, type? }`：平台原始结构的可选引用（只追溯，不存原始数据）。

增量 `EngineDelta`：`upsert`（整节点，同 id 覆盖并保留已就绪资源）/ `append`（追加到主文本字段，见 `textKeyOf`）/ `remove` / `meta`（模型、原网页地址、首字）。

## 对外 API（少量）

- 解码（页面注入脚本）：`registerAdapter(adapter)`、`adapterFor(platformOrUrl)`、`platformOf(urlOrHost)`、`classifyRequest(platform, method, url)`、`createDecoder(platform, ctx)` → `decoder.feed(text) / feedJson(obj) / end()`，`decoder.sink.drain()` 得到增量。
- 增量：`applyDeltas(nodes, deltas)`（就地改数组、不改节点对象；要不可变语义先 `slice()`）、`applyFinal(nodes, deltas)`（定稿重排）。
- 渲染：`<EngineMessage message={{ platform }} nodes={...} streaming renderTask? onRetryAsset? card? />`、`<EngineUserContent text attachments />`；组件模板 `registerWidgetTemplate('平台/组件', View)`。

## 组件（WidgetHost）

| 路 | 条件 | 显示 |
|---|---|---|
| sandbox | `widget === 'app'`（网页给了组件代码，如 Gemini mini-app） | 沙盒 iframe 原样运行（`nodes/AppFrameBlock`），外壳是荔枝卡片 |
| template | `engine/templates` 有模板命中该节点（`gemini/weather`、`claude/weather`、`claude/chart`），或 `registerWidgetTemplate` 注册了 React 视图 | 平台模板 + 流里的数据：Shadow DOM 里用平台骨架 + 裁剪样式（每模板一份共享 CSSStyleSheet），交互按模板声明在荔枝侧运行（`TemplateWidget`） |
| rebuilt | ChatGPT `genui`；Claude 天气 / 图表在模板数据不够时（如饼图） | 过渡期：荔枝按流里数据重画（可交互） |
| raw | 其它 | 折叠的原始数据卡（点开看 JSON，不丢内容） |

## 扩展

- **新增平台**：在 `src/main/inject/parsers/` 写该平台的流解码器（实现 `StreamParser`，输出引擎节点），在 `core/adapters/<platform>.ts` 写 `PlatformAdapter`（`platform`、`hosts` 域名正则、`classify`、`createDecoder`），在 `core/decode.ts` 末尾注册。`Platform` 联合类型与平台名 / 首页（`src/shared/types.ts`）、页面操作选择器（`src/main/inject/page/sites.ts`）也要各加一项。
- **新增组件模板**：解码侧把组件数据放进 `widget` 节点的 `data`；在平台页面上得到该组件后运行 `node tests/templates/harvest.mjs <平台>/<组件>`（先在 harvest.mjs 的 TARGETS 里写根元素与各交互状态），
  它经开发端口 /eval 采出裁剪样式到 `templates/<平台>/<组件>.css`、各状态骨架快照到 `tests/templates/snapshots/`；照快照写 `<组件>.html`（{{}} 占位、`data-lz-on` 交互）与 `view()`，在 `templates/index.ts` 注册。WidgetHost 自动切到模板，入口不变。
  （只是想用荔枝代码接管某个组件时，也可 `registerWidgetTemplate('<平台>/<组件>', View)` 注册 React 视图，优先于采集模板。）
- **新增节点类型**：在统一结构里加 kind → `nodes/` 写渲染器并在 `nodes/MessageBlocks.tsx` 的分发里登记；若有可追加的文本字段，加到 `core/apply.ts` 的 `textKeyOf`。

## 下一步（未做）

- 统一结构的定义目前仍在 `src/shared/types.ts`（解码侧另一子任务正在改同一文件，这一期不搬）；解析器源码仍在 `src/main/inject/parsers/`，由 `core/adapters` 包装。
- 适配器还没有填 `raw` 引用。
