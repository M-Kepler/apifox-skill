---
name: apifox-skill
description: "Use for Apifox API documentation, individual requests, API test plans, OpenAPI import, shared models or enums, and interface management, including private deployments. 适用于读取接口文档、单次调用、批量测试与断言、新建或更新数据模型、公共枚举及关联接口，以及按 ID 删除接口定义、查找并核验已发布接口文档链接。"
disable-model-invocation: true
allowed-tools: Bash(node *)
argument-hint: "[--project-id=123] [--module-id=456]"
---

# Apifox API Docs

## 执行入口

读取文档、调用业务接口、修改 Apifox 项目定义是三类操作。新建或更新模型和接口定义使用 `scripts/import-openapi.mjs`，删除接口定义使用 `scripts/delete-endpoint.mjs`。

- **单次调用**。用户只想看返回时使用 `scripts/run-request.mjs`。
- **功能测试或验收**。用户说“测一下接口”时先读[批量测试说明](docs/api-testing.md)，按需求与契约组织用例，缺少覆盖时补充正常、边界和异常场景。用 `scripts/run-suite.mjs` 执行计划，逐例核验并交付结果、证据和未验证项。已有明确执行计划时按指定范围执行。

> **NOTICE** 含写请求的批量计划先预览整批，展示具体计划并取得用户明确确认后，才传入 `--allow-write` 和原 `--preview-id`。计划、目标或契约变化须重新预览并确认。

普通使用先执行目标脚本 `-h`，参数和默认值以帮助输出为准。检查环境变量使用 `read-config.mjs`。普通使用不读取 `scripts/` 源码；仅在修改脚本或诊断脚本故障时读取。通过 `node` 调用脚本。若 `CLAUDE_SKILL_DIR` 未设置，执行下文命令时将 `${CLAUDE_SKILL_DIR}` 替换为本文件所在目录的绝对路径。

用户只想对比两份本地完整快照时，直接执行 `node "${CLAUDE_SKILL_DIR}/scripts/preview-changes.mjs" before.json after.json -o diff.html`，从标准输出中取 HTML 路径并交付链接。跳过项目配置检查和远端调用。要生成图片可加 `--png diff.png`。截图失败时命令返回非零退出码，仍可交付已生成的 HTML。

## 写入前的 Diff 与确认

只读查询和预览无需确认。模型或接口导入、接口删除及业务接口的 `POST`、`PUT`、`PATCH`、`DELETE` 都要先核对目标，预览具体计划，再等待用户明确确认。用户最初提出修改、打开或关闭视图、脚本退出、等待超时都不能视为确认。

1. **预览定义变更**。运行导入或删除脚本，不加 `--allow-write`。桌面环境用 `--open` 打开持久离线双栏 Diff，远程或无浏览器时省略。默认不截图，用户要求图片时才加 `--png`。脚本已按实际选择的模型、引用依赖和启用的接口合成预览，不要拿整份线上项目直接对比局部导入文件。
2. **先展示计划**。检查 `status=preview`，在聊天中给出 `previewFile` 的可再次打开的绝对路径链接，结合 `plan` 用简表列出目标、改动前后和影响范围。区分直接覆盖与引用影响。保留这条消息和 HTML，不依赖临时弹窗。有 `previewImage` 时它只是首屏。浏览器打不开仍交付链接，用户无法访问时在聊天中补充脱敏 Diff。未生成完整预览或无内容差异时说明情况，停止写入流程。
3. **交互式确认**。展示计划后，调用当前 Agent 提供的交互式提问工具，不能只在聊天里列出选项。问题写明目标和操作，例如“是否按本次预览更新项目 123456 的 Book 模型？”提供“暂不执行”和“确认执行”两个选项，默认不执行。仅当环境没有可用的交互式提问工具时，才在聊天中明确询问并等待回复。
4. **按答复处理**。等待用户明确确认本次计划后才执行。工具返回“提问已发送”不代表用户已确认。选择暂不执行、取消、未答复、答复含糊或工具调用失败时，保留预览，不写入。用户要求调整，或目标、输入、远端快照发生变化时，更新预览和计划并再次提问。
5. **执行定义变更**。确认后沿用相同目标、输入及范围，去掉 `--open`、`--png`，传入 `--allow-write` 和本次返回的 `--preview-id=<previewId>`。标识仅用于核对版本，不能代替确认。标识不匹配时重新预览并确认，不得去掉标识强行重试。

业务接口写请求先展示具体请求计划表，标明项目、模块、环境、服务 ID、方法、路径、数据和副作用，再按第 3、4 步提问并处理答复。确认后单次调用传 `--allow-write`，批量测试还必须传入本次 `--preview-id`。批量预览核对计划和接口契约，不生成项目定义变更的 HTML Diff，也不预测业务结果。所有展示材料都须检查脱敏，不展示令牌、敏感请求体或请求头变量值。

表格按实际预览结果填写，逐项对比字段或媒体类型；以下内容仅示范格式，不能当成真实接口变更：

| 对象                            | 当前内容         | 准备改为                                                | 影响范围              |
| :------------------------------ | :--------------- | :------------------------------------------------------ | :-------------------- |
| `GET /files/{id}` 的 `200` 响应 | 只有 `image/png` | 保留 `image/png`，新增 `image/jpeg`，两者均为二进制响应 | 仅该接口的 `200` 响应 |

## 概览

本 skill **直接替代 apifox-mcp-server**：通过 Apifox Open API 拉取项目接口文档，缓存在 skill 本地，然后让 AI 读取、搜索、生成代码。不再需要单独注册 MCP server，也不需要用户手动执行 node 脚本。

核心设计：

- 环境变量：`APIFOX_API_KEY`、`APIFOX_PROJECT_ID`，以及可选的 `APIFOX_API_BASE_URL`
- `scripts/fetch-project.mjs`：按模块拉取并缓存项目接口文档，`--modules` 列出模块
- `scripts/read-project.mjs`：读取缓存的模块接口文档，`--modules` 读取上次拉取时的项目模块清单，各模块文档需分别拉取
- `scripts/refresh-project.mjs`：强制刷新缓存
- `scripts/run-request.mjs`：使用 Apifox 环境调用文档中的接口并输出响应
- `scripts/run-suite.mjs`：执行批量计划，按依赖传值、校验响应并保存脱敏证据
- `scripts/preview-changes.mjs`：纯本地比较两份完整 JSON 快照，生成离线 HTML，不访问远端
- `scripts/import-openapi.mjs`：预览或导入模型及可选接口，自动备份、检查统计并回读验证
- `scripts/delete-endpoint.mjs`：按 ID 定点删除接口，默认预览，核对身份并验证只删除目标
- `scripts/resolve-doc-link.mjs`：按项目、HTTP 方法和路径查找发布目录中的实际链接，核验目标页面

## 斜杠命令 `/apifox-skill`

用户输入 `/apifox-skill` 后，AI 按目标选择操作。下列配置检查适用于使用默认项目的远端操作。

### 1. 检查配置

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-config.mjs"
```

- `status=ready`：环境变量可用，继续执行目标操作。
- `status=not_ready`：检查进程环境变量及技能目录的 `.env` 是否提供 `APIFOX_API_KEY` 和 `APIFOX_PROJECT_ID`。进程环境变量优先，缺失时脚本读取 `.env`。

### 2. 环境变量就绪后

按 [.env.example](.env.example) 设置 `APIFOX_API_KEY` 和默认项目 `APIFOX_PROJECT_ID`。私有化部署还需设置 `APIFOX_API_BASE_URL`。脚本先读取进程环境变量，缺失时读取技能目录的 `.env`；不要将令牌作为命令行参数传入，也不要打印令牌。若 `${CLAUDE_SKILL_DIR}` 未设置，脚本会从自身位置推导 skill 根目录。

使用 `--project-id` 可覆盖默认项目。项目 ID 必须为纯数字。提示词示例：

- 「根据默认项目生成 User 模型代码」
- 「列出项目 123456 的所有接口」
- 「读取项目 123456 的 /users 路径接口定义」
- 「刷新默认项目的接口文档缓存」
- 「用开发环境调用项目 123456 的 GET /users 接口」

## AI 自动驱动流程

当用户用自然语言请求 API 文档相关操作时，AI 自动调用脚本，**不要让用户手动执行 node 命令**。

### 示例 1：生成模型代码

用户：「根据默认项目生成 Product 模型代码」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs"
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs"
```

然后基于返回的 OpenAPI spec 生成代码。

### 示例 2：只读索引，快速了解项目

用户：「默认项目有哪些接口？」

用户问整个项目的接口、完整目录树或全部模型时，先运行 `fetch-project.mjs --modules`，对返回的每个模块分别拉取和读取。以下以其中一个模块为例。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs" --modules
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs" --module-id=300416
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --module-id=300416 --index
```

按模块 ID 和名称汇总，保留空模块、同名路径和失败项。模块读取不全时说明缺失范围。离线时用 `read-project.mjs --modules` 获取上次清单，区分未拉取和空文档。只问默认模块时直接用 `read-project.mjs --index`。在默认模块找不到接口时提示其他模块，不自动切换模块发送业务请求。

### 示例 3：读取具体路径

用户：「项目 123456 的 /users 接口是怎么定义的？」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-id=123456 --path=/users
```

`--folder` 匹配接口的 `x-apifox-folder`，接口未声明时使用路径级目录。`--tag` 匹配接口 `tags`。两者都按 `/` 分层，父级包含子级，同类多值取并集，不同类取交集。筛选只裁剪 `paths`，保留模块内全部模型。无接口命中时列出可用目录和标签并返回非零退出码。

`--index` 和 `--path` 都在筛选后生效，同时传入时优先输出索引。若筛选有结果但指定路径不在其中，错误提示只列出筛选后的可用路径。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-id=345162 --folder=阅读器
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-id=345162 --index --folder=阅读器/字体管理
```

`--index` 分别返回路径数 `pathCount` 和 HTTP 接口数 `operationCount`，方法条目带 `folder` 和 `tags`。旧版项目级缓存需重新拉取。已有模块缓存缺少接口数时，读取时从原文档重算索引。

按模块查看时先列出模块，再按 ID 拉取与读取；不传 `--module-id` 使用默认模块（`type=DEFAULT`）。缓存按项目和模块分开存放，拉取一个模块不会覆盖其他模块。未知模块 ID 返回非零并列出可用模块。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs" --project-id=345162 --modules
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs" --project-id=345162 --module-id=300416
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-id=345162 --module-id=300416 --index
```

### 示例 4：刷新缓存

用户：「刷新默认项目的默认模块」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/refresh-project.mjs"
```

`fetch-project.mjs` 拉取文档时始终联网。`refresh-project.mjs` 等同于加上 `--refresh`，在导出前清除所选模块的缓存，导出失败时不会恢复旧缓存。刷新其他模块需传 `--module-id=<id>`。

### 示例 5：使用指定环境调用接口

单次调用先核对项目、环境名称或 ID、HTTP 方法和路径。环境必须唯一匹配，脚本只调用 OpenAPI 已定义的方法和路径。默认只执行 `GET` 或 `HEAD`。对 `POST`、`PUT`、`PATCH`、`DELETE`，按上述规则展示具体计划并取得确认后，才给 `run-request.mjs` 传入 `--allow-write`。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-request.mjs" \
  --project-id=345162 --environment="Jason.Huang 开发环境" \
  --method=GET --path=/ugreen/v1/ebook/fonts
```

路径参数用 `--path-param=book_id=123`，查询参数用可重复的 `--query=name=value`。JSON 请求体从 `--body-file` 读取，避免在命令行传入敏感内容。返回 HTTP 状态、耗时、内容类型及响应体，非文本响应不输出字节内容。单次调用的响应正文没有批量证据的脱敏处理，服务端可能回显敏感值。分享或记录前先检查脱敏。接口不在默认模块时传 `--module-id=<id>`；未知模块会列出可用模块。

私有化部署用 `APIFOX_API_BASE_URL` 配置 Apifox Open API 地址；业务请求地址从所选环境读取。Git Bash 中以 `/` 开头的 `--path` 可能被 MSYS 改写，使用 `MSYS_NO_PATHCONV=1`。

### 示例 6：批量测试接口

使用 Node.js 18.3.0 及以上版本，按[计划示例](docs/api-testing.md)准备 `plan.json`。以下命令仅预览，需连接 Apifox 读取文档和环境。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-suite.mjs" --environment=dev --plan=plan.json --preview
```

纯只读计划去掉 `--preview` 后执行。含写入的计划在确认后去掉 `--preview`，同时传入 `--allow-write` 和匹配的 `--preview-id`。预览返回计划摘要，执行结束才返回 `evidenceFile`。收到 `failed` 或 `blocked` 时仍要读取证据，不能只看退出码。计划涉及非默认模块时给 `run-suite.mjs` 传 `--module-id=<id>`。

## 交付接口文档链接

`resolve-doc-link.mjs` 使用 `--module-id` 选择模块。核验同步结果时沿用导入所选的模块 ID，不能用另一模块的同名接口代替。

用户查看接口或完成接口同步后，执行 `node scripts/resolve-doc-link.mjs -h`，按帮助传入项目、HTTP 方法和 OpenAPI 路径。同步回读和文档链接核验分别报告结果；同步成功后仍需核验发布页。

- 先从所选模块导出的 `x-run-in-apifox` 提取同项目接口 ID，再从发布目录按接口 ID 和 Method + Path 取实际链接。若导出不含运行链接，必须有唯一候选页且正文明确给出匹配的模块 ID。无法确认归属或同一 ID 匹配多个页面时停止交付。脚本核对目标页的项目、站点、接口 ID、方法、路径和页面标题。
- 仅 `status=verified` 中的 `url` 可以作为用户查看接口文档的链接。输出中同时保留项目 ID、模块 ID、站点 ID、接口 ID 和方法、路径，便于追溯。
- `x-run-in-apifox` 是项目运行页，不能作为文档交付链接。不能硬编码另一项目的站点 ID，也不能根据接口 ID 猜测 `e0` 或 `api-` 等页面格式。
- 多个已发布站点时，脚本返回 `site_selection_required` 及站点元信息。按用户指定的站点选择；无明确目标时询问一次。接口尚未进入发布目录时，返回 `unpublished`，明确说明后停止链接交付。
- 默认入口适用于已验证的 `/apidoc/docs-site/{siteId}` 私有部署路由。自定义域名、其他部署或多版本文档用帮助中的站点入口参数指定，随后按同样流程核验。入口不兼容、站点要求登录或页面身份不匹配时报告原因。
- API 令牌仅发送到配置的 Apifox API 地址；获取文档页不发送该令牌，不跟随页面重定向。站点访问授权与 API 令牌分别处理。
- 跨项目实测已观察到同一部署同时使用 `.../{endpointId}e0` 和 `.../api-{endpointId}` 两种链接。此事实用于回归验证，不是拼接规则。

## 项目与模块选择

默认使用 `APIFOX_PROJECT_ID`。指定其他项目时传入 `--project-id=123456`。

仅省略 `--module-id` 时取项目的 `DEFAULT` 模块。显式空值、纯空格或非数字 ID 会报错。项目有多个模块时，`fetch-project.mjs`、`read-project.mjs`、`refresh-project.mjs`、`run-request.mjs`、`run-suite.mjs`、`import-openapi.mjs`、`delete-endpoint.mjs` 和 `resolve-doc-link.mjs` 都可传 `--module-id=<id>`。不带 `moduleId` 的导出只包含默认模块，其他模块的接口不会出现在结果中；未知 ID 返回非零并列出可用模块。`--modules` 与 `--module-id` 互斥。`fetch-project.mjs --modules` 实时查询清单，不写缓存。`read-project.mjs --modules` 读取上次拉取文档时保存的清单。多模块项目省略模块 ID 读取文档时，标准错误提示默认模块范围，标准输出仍为 JSON。缓存按 `data/cache/projects/<项目>/modules/<模块>/` 存放，模块列表在项目目录的 `modules.json`。

单次调用和批量预览、执行均先查询模块，返回实际的 `moduleId` 和 `serverId`。脚本检查所选环境的默认地址和模块 ID 对应的服务地址。省略 `--server-id` 时，只有一个地址就用该地址，两者相同则选 `default`。两者均已配置且不同时，先核对目标，让用户选择 `--server-id=default` 或 `--server-id=<当前模块 ID>`，不要根据模块 ID 猜测服务。更换模块或服务后重新预览、确认写请求。

导入与删除的预览、写入和回读使用同一模块。核对 `plan.moduleId`，更换模块后重新预览并确认。导入通过 `options.moduleId` 指定模块，导出在请求体顶层传 `moduleId`。删除与导入后的定点补写按接口 ID 发起，原生详情缺少模块 ID 或归属不符时停止。

## 新建模型、公共枚举与关联接口

1. 执行 `node "${CLAUDE_SKILL_DIR}/scripts/import-openapi.mjs" -h`，从帮助了解输入、模型选择、输出目录和写入选项。
2. 用 `fetch-project.mjs` 拉取目标模块，再用 `read-project.mjs` 读取模型和接口引用。准备最小 OpenAPI 3 JSON：使用线上已有模型的完整定义，只修改授权字段，保持 schema key、title 和目录名称；新建公共枚举放在 `components.schemas`。
3. 字段以 `$ref` 引用公共模型。数组引用放在 `items` 内。需要保留字段说明或额外校验时用 `allOf`；例如共享格式枚举可以包含未指定值，但入库规则用 `not` 排除它。所有引用依赖须包含在输入文件中。
4. 运行内置导入命令预览。默认仅同步模型，即使输入包含 `paths` 也不导入接口。选择模型时会自动包含依赖。`plan.schemas.updated` 按模型名匹配，可能包含内容未变的模型。`plan.affectedEndpoints` 列出已有引用，`plan.endpoints` 列出直接导入的接口。结合 HTML 核对实际差异与影响范围。
5. 按“写入前的 Diff 与确认”交付链接和摘要表，确认后带上同一预览标识执行。只有确实需要修改接口自身定义时才启用接口导入；既有接口已引用模型时，更新模型即可自动生效。
6. 检查结果：仅 `status=verified` 表示导入统计及回读均通过。报告新增/更新模型、直接写入接口、经引用生效的接口，以及证据目录；“读取通过 skill、另写临时请求完成写入”必须据实说明，不能称全程由内置命令完成。

预览与写入各自导出备份并保存输入和计划。预览生成 HTML 后返回。确认后再次运行，核对预览标识并重新导出所选模块检查并发变化，再单次导入、检查统计并回读验证目标内容与非目标字段。写入失败、重定向、HTML 响应、失败统计或回读不一致均返回非零退出码。脚本尽力保存失败响应与远端实际状态，不自动重试或回滚。

模型按覆盖匹配方式导入，未包含资源不删除。官方未明确模型匹配按 key 还是 title，不能只看 HTTP 200；须验证新增/更新数量、模型集合和引用是否符合预期。接口按 Method + Path 匹配。

接口导入目前只支持 `schemas` 组件及内联参数/响应，不支持 security 或其它组件引用；遇到不支持结构会在写入前报错。完整输入中的无关模型也会被覆盖，应准备最小输入或使用帮助中的模型选择功能。

### multipart 表单说明与请求示例

使用现有的 `--include-endpoints` 同步。若部署能完整导出表单说明和示例，直接核对标准 OpenAPI 字段。若私有部署遗漏 `requestBody.description`、表单 schema 的说明或具名请求示例，脚本先校验原导出的字段类型、必填项、模型引用、编码及仍存在的示例，再按项目、模块、接口 ID、方法和路径核对原生详情。授权写入后，脚本在接口说明的标记区段内保存上传约定及完整的具名示例，随后重新导出所选模块并逐项验证。源 OpenAPI 应继续保留结构化字段，供代码生成工具使用。

重复导入更新同一区段，保留区段外的人工备注。旧版无标记说明只有在与源输入能逐字核对时才迁移。报告中的 `multipart[].omitted` 列出本次导出遗漏的字段。备份、补写计划和回读结果可在证据目录查看。若发现部署为数组字段自动填入字符串示例 `""`，脚本仅在源字段未提供示例且原生表单值也吻合时清理该占位。其它契约差异按导入失败报告。

### 同一响应的多种 Content-Type

图片或文件读取接口可以在同一 HTTP 状态下返回多种二进制媒体类型，并以 `application/json` 返回公共错误模型。继续用标准 OpenAPI `responses[状态码].content` 描述全部媒体类型，通过同一内置导入命令同步，不拆分路由或把图片响应改为错误 JSON。

已验证的私有部署可能在导入时只保留首个媒体类型，却把末尾媒体的 schema 合并到其中。脚本仅在回读准确符合这一形态、媒体对象仅有 schema 时启用兼容修复；完整导出无需补写。先验证所选模块的导出，再核对原生接口的项目、模块、ID、方法、路径和正文，使用原生响应的 `additionalContent` 恢复附加媒体。当前安全映射范围为二进制 string/binary 及末尾媒体保留的直接公共模型引用；无法证明的 schema、媒体示例或其他变化仍报失败，不丢弃内容以通过校验。

补写保留原响应 ID、状态码、响应头、其他状态响应及私有字段，写入前再次核对项目与原生详情，单次补写后验证完整详情及 OpenAPI 回读。报告 `multiContent` 列出修复的状态码和媒体类型，证据目录保留计划、原生前后快照和补写内容。未知差异、并发变化或写入失败时停止，不自动重试或回滚。

### 回读等价差异

目标接口回读允许 Apifox 已知的等价变化：缺省的 `deprecated:false`、无根级认证时的 `security:[]`、空响应头对象、请求体及非路径参数的 `required:false`、媒体或参数示例中与示例 key 同名的自动标题，以及响应显示名和顺序等展示字段。规范化限定于 OpenAPI 对应位置，示例 `value` 和 schema 的 `required` 保持完整比较。

模块已有至少两个接口时，自动继承的请求头须在所有接口均有同名头，且至少两个接口的可选定义相同。模块只有零个或一个接口时，回读遇到额外头会查询项目 `common-parameters`，只接纳默认启用、同名唯一、可选且与导出逐项吻合的字符串头。输入或路径级已声明的同名参数不会被当作自动继承忽略。未知头、必填头、参数 schema 变化或认证变化仍报错。非目标接口、模型和项目字段保持严格比较；证据不足时保留差异并停止，不猜测放行。

## 按 ID 删除接口定义

1. 执行 `node "${CLAUDE_SKILL_DIR}/scripts/delete-endpoint.mjs" -h`，按帮助准备项目 ID、模块 ID、接口 ID 和预期 Method + Path。核对当前接口身份，不能只凭接口名称猜 ID。
2. 默认运行预览：保存完整接口详情和所选模块的 OpenAPI，核对目标项目、模块、接口、方法、路径及所在目录。目标不存在或身份不符时停止。
3. 按“写入前的 Diff 与确认”交付链接和删除影响表，确认后携带同一预览标识执行。内置流程重新读取完整接口详情和所选模块的导出，发现并发变化即停止；仅发送一次 DELETE，不使用导入的 `deleteUnmatchedResources` 删除单个接口。
4. 只有 `status=verified` 才报告完成：回读确认准确的 Method + Path 消失，其它接口、模型、项目字段保持不变。报告模块 ID、删除的接口 ID、方法、路径和证据目录。

备份含完整接口详情，OpenAPI 本身不能恢复全部 Apifox 私有字段。Windows 上写备份前收紧证据目录 ACL，仅保留当前用户；权限设置失败则停止。写入请求失败、重定向、非 JSON、身份变化或回读差异均停止并保留证据；远端可能已经删除，必须先检查回读状态，不自动重发或恢复。写前复核不能消除检查与删除之间的并发窗口，替换接口也不构成原子事务。

### 部署差异与依据

- 导入使用 `/v1/projects/{projectId}/import-openapi`，版本头 `X-Apifox-Api-Version: 2024-03-28`。该路径在公有云文档和实际私有化部署中均有依据。
- 接口详情与定点删除使用 `GET/DELETE /api/v1/projects/{projectId}/http-apis/{endpointId}`，附带 `X-Project-Id`，沿用 `2024-03-28` 版本头。本地 Apifox CLI 2.2.12 路由定义及已完成的私有部署操作已验证该路径；CLI 的较新默认版本头在该部署返回参数错误，无需额外安装或登录 CLI。
- 当前导出客户端沿用 `/api/v1/projects/{projectId}/export-openapi`；不能把导出路径的 `/api` 前缀套给导入。
- 导入不跟随重定向，不猜测备用写入路径，不自动重发写请求。失败后先查看证据和部署版本；脚本缺陷应修复在 skill 内，避免每次临时拼请求。
- 官方参考：[导入 API](https://apifox-openapi.apifox.cn/api-173409873.md)、[数据模型引用](https://docs.apifox.com/build-data-schemas.md)、[公共枚举](https://docs.apifox.com/5837930m0.md)。官方文档中的请求示例与字段枚举冲突时，以字段 schema 为准。

详细使用说明见 [README.md](README.md)。

## 常用提示词示例

把这些示例在配置检查通过后展示给用户：

```text
根据默认项目生成所有数据模型的 TypeScript 定义
根据项目 123456 生成 /transactions 接口的 MVC 代码
项目 123456 的 /users GET 接口响应字段是什么
刷新默认项目的接口文档缓存
默认项目有哪些 POST 接口
```

## 前置条件

- Node.js >= 18，批量测试需 18.3.0 及以上。本地快照对比无需 Apifox 配置。
- 使用 `--open` 或 `--png` 时需要本机浏览器，可用进程环境变量 `PREVIEW_BROWSER` 指定浏览器程序的绝对路径。
- 远端操作需要 Apifox API 访问令牌（Apifox 头像 → 账号设置 → API 访问令牌 → 新建）和项目 ID（Apifox 项目 → 项目设置 → 基本设置，纯数字）。

## 文件结构

安装后的 skill 目录结构：

```text
~/.claude/skills/apifox-skill/
├── SKILL.md                # 本文件
├── .env.example            # 环境变量示例
├── docs/api-testing.md     # 批量计划、断言和证据格式
├── .gitignore              # 忽略 .env、.output 和 data/cache
└── scripts/
    ├── read-config.mjs     # 检查环境变量
    ├── fetch-project.mjs   # 拉取项目接口文档并缓存
    ├── read-project.mjs    # 读取缓存的接口文档
    ├── refresh-project.mjs # 刷新缓存
    ├── run-request.mjs     # 按环境调用接口
    ├── run-suite.mjs       # 批量测试、断言与证据
    ├── preview-changes.mjs # 完整 JSON 快照离线对比
    ├── import-openapi.mjs  # 预览、导入、备份与回读验证
    ├── delete-endpoint.mjs # 按 ID 删除、身份核对与回读验证
    ├── resolve-doc-link.mjs # 查找并核验发布页链接
    ├── lib/
    │   ├── config.mjs      # 环境变量读取与校验
    │   ├── apifox.mjs      # Apifox Open API 客户端
    │   ├── request.mjs     # 单次与批量共用的请求准备和发送
    │   ├── suite.mjs       # 执行顺序与步骤结果
    │   ├── suite-plan.mjs  # 预检、依赖、变量和预览标识
    │   ├── suite-checks.mjs # 响应断言与模型检查
    │   ├── suite-evidence.mjs # 脱敏、事件与汇总文件
    │   ├── import.mjs      # 导入及目标内容验证
    │   ├── diff/           # 通用 JSON 比较、模板、渲染与本地查看
    │   ├── openapi-diff.mjs # 按变更范围合成、分组、识别引用
    │   ├── openapi-refs.mjs # 共用引用规则
    │   ├── filter.mjs      # 按目录与标签筛选接口
    │   ├── preview.mjs     # 保存预览及核对确认版本
    │   ├── delete.mjs      # 定点删除及变更范围验证
    │   ├── docs-link.mjs   # 发布站点发现、目录取链及页面身份核验
    │   └── cache.mjs       # 本地缓存管理
    └── test/
        ├── suite.test.mjs  # 批量计划及文档示例回归
        ├── import.test.mjs # 导入离线回归
        ├── diff.test.mjs   # 离线 Diff 与脱敏回归
        ├── delete.test.mjs # 删除离线回归
        ├── docs-link.test.mjs # 多项目链接及失败分支回归
        ├── read-project.test.mjs # 目录与标签筛选回归
        ├── module.test.mjs # 模块选择、服务地址与预览标识回归
        └── e2e.mjs         # 端到端测试
```

## 完成检查

- [ ] 使用默认项目时，`read-config.mjs` 返回 `status=ready`，目标项目读取成功
- [ ] 读取缓存文档时按需使用 `fetch-project` / `read-project`。单次请求和批量测试直接读取当前项目文档及环境
- [ ] 批量预览只交付计划。实际测试按 `steps` 核对判定，按 `requests` 核对已尝试的请求和响应或错误，说明未执行的步骤
- [ ] AI 能基于接口文档生成代码
- [ ] 写入前已展示计划并调用交互式提问工具，只有工具不可用时才改用聊天提问。已取得用户对本次计划的明确确认
- [ ] 写入项目定义前已交付持久 Diff 链接和简表，执行时带上同一 `previewId`
- [ ] 模型或接口写入通过内置导入命令执行，检查 verified 结果及间接引用范围
- [ ] 接口定义删除通过内置删除命令执行，核对目标身份、verified 结果及非目标不变证据

- [ ] 交付的接口文档链接来自 `resolve-doc-link.mjs` 的 `verified` 结果；未发布、访问受限或多站点待选择时明确说明。
