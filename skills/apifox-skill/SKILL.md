---
name: apifox-skill
description: "Use when the user requests Apifox API documentation, calls to documented endpoints, OpenAPI import, shared data models or enums, model references, or updates to Apifox interface definitions, including private deployments. 适用于读取接口文档、新建或更新数据模型、公共枚举及关联接口。"
disable-model-invocation: true
allowed-tools: Bash(node *)
argument-hint: "[--token=xxx] [--project-id=123] [--project-id=456] [--project-name=orders]"
---

# Apifox API Docs

## 执行入口

读取文档、调用业务接口、修改 Apifox 项目定义是三类操作。修改模型或接口定义使用内置 `scripts/import-openapi.mjs`，调用业务接口使用 `scripts/run-request.mjs`。

普通使用先执行目标脚本 `-h`，参数和默认值以帮助输出为准。读取配置使用 `read-config.mjs`。普通使用不读取 `scripts/` 源码；仅在修改脚本或诊断脚本故障时读取。通过 `node` 调用脚本。

用户明确要求创建模型、修改接口或关联引用，即授权对应写入范围；完成预览后可直接使用写入选项，无需重复索要确认。只读或预览请求不启用写入。

## 概览

本 skill **直接替代 apifox-mcp-server**：通过 Apifox Open API 拉取项目接口文档，缓存在 skill 本地，然后让 AI 读取、搜索、生成代码。不再需要单独注册 MCP server，也不需要用户手动执行 node 脚本。

核心设计：

- `config.json`：统一配置 token + 多个 projectId（已加入 `.gitignore`）
- `scripts/fetch-project.mjs`：拉取并缓存项目接口文档
- `scripts/read-project.mjs`：读取缓存的接口文档
- `scripts/refresh-project.mjs`：强制刷新缓存
- `scripts/run-request.mjs`：使用 Apifox 环境调用文档中的接口并输出响应
- `scripts/import-openapi.mjs`：预览或导入模型及可选接口，自动备份、检查统计并回读验证

## 斜杠命令 `/apifox-skill`

用户只需输入 `/apifox-skill`，AI 自动完成后续流程。

### 1. 检查配置

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-config.mjs"
```

- `status=ready`：已有配置或可用环境变量，跳到步骤 3。
- `status=not_ready`：先检查现有认证环境变量，避免重复询问。无配置时可使用 `APIFOX_API_KEY`、`APIFOX_API_BASE_URL`、`APIFOX_PROJECT_ID`；读取和导入命令也允许通过显式项目 ID 使用环境认证。两者均无可用认证时才进入步骤 2 初始化。脚本不会自动 source `.env`。

### 2. 初始化配置（自动）

解析 `$ARGUMENTS`：

- 如果已经是 `--token=... --project-id=...` 等标准参数格式，直接透传给 `init.mjs`。
- 如果是自然语言（例如「我的 token 是 afxp-xxx，新增项目：my-project id：123456」），必须先从文本中提取以下信息：
  1. **token**：匹配 `afxp_`、`afs-` 或私有化部署的 `afpp_` 开头的字符串。
  2. **项目 ID**：匹配纯数字。
  3. **项目名称**：提取「新增项目：」或「项目名」后面的名称；未提供时使用 `project-{id}`。
  4. 多个项目时，按同样的方式提取每一组 `id` 和 `name`。
- 提取完成后，拼成标准参数格式再运行 `init.mjs`。

私有化部署还需提取或询问 Apifox Open API 基址，并传给 `init.mjs --base-url=...`。若 `$ARGUMENTS` 为空，使用 `AskUserQuestion` 依次收集：

1. Apifox API 访问令牌
2. 项目 ID（纯数字，多个用逗号分隔）
3. 每个项目的名称（可选，用于区分多项目）
4. 私有化部署的 Apifox Open API 基址（可选，公有云无需提供）

然后拼成参数并运行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/init.mjs" $ARGUMENTS
```

示例参数：

```bash
--token=afxp-xxx \
  --project-id=123456 --project-name=orders \
  --project-id=789012 --project-name=payments \
  -y
```

自然语言示例及转换：

```text
用户：/apifox-skill 我的 token 是 afxp-xxx，新增项目：my-project id：123456
AI 转换后：--token=afxp-xxx --project-id=123456 --project-name=my-project -y
```

> 若 `${CLAUDE_SKILL_DIR}` 未设置，脚本会从自身位置推导 skill 根目录；命令中也可替换为 skill 安装路径。

### 3. 配置就绪后

读取 `config.json`，向用户展示可用项目，并提供提示词示例：

- 「根据 orders 项目生成 User 模型代码」
- 「列出 payments 项目的所有接口」
- 「读取 orders 项目 /users 路径的接口定义」
- 「刷新 orders 项目的接口文档缓存」
- 「用开发环境调用 orders 项目的 GET /users 接口」

## AI 自动驱动流程

当用户用自然语言请求 API 文档相关操作时，AI 自动调用脚本，**不要让用户手动执行 node 命令**。

### 示例 1：生成模型代码

用户：「根据 orders 项目生成 Product 模型代码」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs" --project-name=orders
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-name=orders
```

然后基于返回的 OpenAPI spec 生成代码。

### 示例 2：只读索引，快速了解项目

用户：「orders 项目有哪些接口？」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-name=orders --index
```

### 示例 3：读取具体路径

用户：「orders 项目 /users 接口是怎么定义的？」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --project-name=orders --path=/users
```

### 示例 4：刷新缓存

用户：「刷新 orders 项目的接口文档」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/refresh-project.mjs" --project-name=orders
```

### 示例 5：使用指定环境调用接口

先确认项目和环境名称、HTTP 方法、路径。默认只执行 `GET` 或 `HEAD`；对 `POST`、`PUT`、`PATCH`、`DELETE`，必须有用户对该操作的明确授权，才传入 `--allow-write`。脚本只调用 OpenAPI 中定义的路径，不输出访问令牌或环境变量值。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-request.mjs" \
  --project-id=345162 --environment="Jason.Huang 开发环境" \
  --method=GET --path=/ugreen/v1/ebook/fonts
```

路径参数用 `--path-param=book_id=123`，查询参数用可重复的 `--query=name=value`。JSON 请求体从 `--body-file` 读取，避免在命令行传入敏感内容。返回 HTTP 状态、耗时、内容类型及响应体；非文本响应不输出字节内容。不要把令牌、请求头变量或敏感请求体粘贴到回复或日志。

私有化部署在 `config.json` 中配置 `baseUrl`，例如 `http://apifox.example.com`；也可用 `APIFOX_API_BASE_URL` 临时覆盖。此地址是 **Apifox Open API 地址**，业务请求地址从所选环境读取。Git Bash 中以 `/` 开头的 `--path` 可能被 MSYS 改写，使用 `MSYS_NO_PATHCONV=1`。

## 项目匹配规则

`--project-name` 支持：

1. 完整项目名（如 `orders`）
2. 项目名前缀（如 `ord` 匹配 `orders`）
3. 项目 ID（如 `123456`）

如果用户没有指定项目，默认使用 `config.json` 中的第一个项目。

## 新建模型、公共枚举与关联接口

1. 执行 `node "${CLAUDE_SKILL_DIR}/scripts/import-openapi.mjs" -h`，从帮助了解输入、模型选择、输出目录和写入选项。
2. 通过 `fetch-project` 的刷新选项实时读取当前线上模型和接口引用。无 config 但已有认证环境变量时，使用显式项目 ID 拉取即可，无需初始化。准备最小 OpenAPI 3 JSON：使用线上已有模型的完整定义，只修改授权字段，保持 schema key、title 和目录名称；新建公共枚举放在 `components.schemas`。
3. 字段以 `$ref` 引用公共模型。数组引用放在 `items` 内。需要保留字段说明或额外校验时用 `allOf`；例如共享格式枚举可以包含未指定值，但入库规则用 `not` 排除它。所有引用依赖须包含在输入文件中。
4. 运行内置导入命令预览。默认仅同步模型，即使输入包含 `paths` 也不导入接口；选择模型时会自动包含依赖。检查计划中的新增、更新模型和间接受影响接口是否符合用户范围。
5. 用户已授权写入时，使用同一输入启用写入。只有确实需要修改接口自身定义时才启用接口导入；既有接口已引用模型时，更新模型即可自动生效。
6. 检查结果：仅 `status=verified` 表示导入统计及回读均通过。报告新增/更新模型、直接写入接口、经引用生效的接口，以及证据目录；“读取通过 skill、另写临时请求完成写入”必须据实说明，不能称全程由内置命令完成。

内置流程固定为：导出备份 → 保存输入和计划 → 写前重新读取检查并发变化 → 单次导入 → 检查统计 → 导出回读 → 比较目标内容与非目标字段。写入失败、重定向、HTML 响应、失败统计或回读不一致均返回非零退出码；尽力保存失败响应与远端实际状态，不自动重试或回滚。

模型按覆盖匹配方式导入，未包含资源不删除。官方未明确模型匹配按 key 还是 title，不能只看 HTTP 200；须验证新增/更新数量、模型集合和引用是否符合预期。接口按 Method + Path 匹配。

接口导入目前只支持 `schemas` 组件及内联参数/响应，不支持 security 或其它组件引用；遇到不支持结构会在写入前报错。完整输入中的无关模型也会被覆盖，应准备最小输入或使用帮助中的模型选择功能。

### 部署差异与依据

- 导入使用 `/v1/projects/{projectId}/import-openapi`，版本头 `X-Apifox-Api-Version: 2024-03-28`。该路径在公有云文档和实际私有化部署中均有依据。
- 当前导出客户端沿用 `/api/v1/projects/{projectId}/export-openapi`；不能把导出路径的 `/api` 前缀套给导入。
- 导入不跟随重定向，不猜测备用写入路径，不自动重发写请求。失败后先查看证据和部署版本；脚本缺陷应修复在 skill 内，避免每次临时拼请求。
- 官方参考：[导入 API](https://apifox-openapi.apifox.cn/api-173409873.md)、[数据模型引用](https://docs.apifox.com/build-data-schemas.md)、[公共枚举](https://docs.apifox.com/5837930m0.md)。官方文档中的请求示例与字段枚举冲突时，以字段 schema 为准。

详细使用说明见 [README.md](README.md)。

## 常用提示词示例

把这些示例在 `/apifox-skill` 初始化完成后展示给用户：

```text
根据 orders 项目生成所有数据模型的 TypeScript 定义
根据 payments 项目生成 /transactions 接口的 MVC 代码
orders 项目 /users GET 接口的响应字段是什么
对比 orders 和 payments 两个项目的 User 模型差异
刷新 orders 项目的接口文档缓存
orders 项目有哪些 POST 接口
```

## 前置条件

- Node.js >= 18
- Apifox API 访问令牌（Apifox 头像 → 账号设置 → API 访问令牌 → 新建）
- 至少一个 Apifox 项目 ID（Apifox 项目 → 项目设置 → 基本设置，纯数字）

## 文件结构

安装后的 skill 目录结构：

```text
~/.claude/skills/apifox-skill/
├── SKILL.md                # 本文件
├── config.template.json    # 配置模板
├── .gitignore              # 忽略 config.json / data/cache
└── scripts/
    ├── init.mjs            # 初始化 / 更新 config.json
    ├── read-config.mjs     # 读取并校验 config.json
    ├── fetch-project.mjs   # 拉取项目接口文档并缓存
    ├── read-project.mjs    # 读取缓存的接口文档
    ├── refresh-project.mjs # 刷新缓存
    ├── run-request.mjs     # 按环境调用接口
    ├── import-openapi.mjs  # 预览、导入、备份与回读验证
    ├── lib/
    │   ├── config.mjs      # config.json 读写校验
    │   ├── apifox.mjs      # Apifox Open API 客户端
    │   └── cache.mjs       # 本地缓存管理
    └── test/
        └── e2e.mjs         # 端到端测试
```

## 完成检查

- [ ] 使用持久化配置时，初始化成功且 `read-config.mjs` 返回 `status=ready`；使用已有环境认证时，目标项目读取成功
- [ ] 用自然语言请求时，AI 自动调用 `fetch-project` / `read-project`
- [ ] AI 能基于接口文档生成代码
- [ ] 模型或接口写入通过内置导入命令执行，检查 verified 结果及间接引用范围
