---
name: apifox-skill
description: "Use when the user wants to read Apifox API documentation or call a documented endpoint using a named Apifox environment. Fetches OpenAPI specs, exposes endpoints and schemas, and runs requests. Trigger on Apifox, 接口文档, API文档, 调用接口, or generating models/code from Apifox."
disable-model-invocation: true
allowed-tools: Bash(node *)
argument-hint: "[--project-id=123456]"
---

# Apifox API Docs

## 概览

本 skill **直接替代 apifox-mcp-server**：通过 Apifox Open API 拉取项目接口文档，缓存在 skill 本地，然后让 AI 读取、搜索、生成代码。不再需要单独注册 MCP server，也不需要用户手动执行 node 脚本。

核心设计：

- 环境变量：`APIFOX_API_KEY`、`APIFOX_EBOOK_PROJECT_ID` 和可选的 `APIFOX_API_BASE_URL`
- `scripts/fetch-project.mjs`：拉取并缓存项目接口文档
- `scripts/read-project.mjs`：读取缓存的接口文档
- `scripts/refresh-project.mjs`：强制刷新缓存
- `scripts/run-request.mjs`：使用 Apifox 环境调用文档中的接口并输出响应

## 斜杠命令 `/apifox-skill`

用户只需输入 `/apifox-skill`，AI 自动完成后续流程。

### 1. 检查配置

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-config.mjs"
```

- `status=ready`：环境变量就绪，跳到步骤 3。
- `status=not_ready`：进入步骤 2 设置环境变量。

### 2. 设置环境变量

`status=not_ready` 时，按错误提示告知用户缺少的变量。运行技能的进程必须设置 `APIFOX_API_KEY` 和 `APIFOX_EBOOK_PROJECT_ID`；私有化部署还需设置 `APIFOX_API_BASE_URL` 为实际可达的 Apifox Open API 基址。脚本不自动加载 `.env` 文件，也不把密钥写入 `config.json`。可参考技能根目录的 `.env.example`。不要在回复、日志或命令参数中输出真实密钥。

> 若 `${CLAUDE_SKILL_DIR}` 未设置，脚本会从自身位置推导 skill 根目录；命令中也可替换为 skill 安装路径。

### 3. 配置就绪后

读取环境变量配置，向用户展示当前项目，并提供提示词示例：

- 「根据当前项目生成 User 模型代码」
- 「列出当前项目的所有接口」
- 「读取当前项目 /users 路径的接口定义」
- 「刷新当前项目的接口文档缓存」
- 「用开发环境调用当前项目的 GET /users 接口」

## AI 自动驱动流程

当用户用自然语言请求 API 文档相关操作时，AI 自动调用脚本，**不要让用户手动执行 node 命令**。

### 示例 1：生成模型代码

用户：「根据当前项目生成 Product 模型代码」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/fetch-project.mjs"
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs"
```

然后基于返回的 OpenAPI spec 生成代码。

### 示例 2：只读索引，快速了解项目

用户：「当前项目有哪些接口？」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --index
```

### 示例 3：读取具体路径

用户：「当前项目 /users 接口是怎么定义的？」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/read-project.mjs" --path=/users
```

### 示例 4：刷新缓存

用户：「刷新当前项目的接口文档」

AI 自动执行：

```bash
node "${CLAUDE_SKILL_DIR}/scripts/refresh-project.mjs"
```

### 示例 5：使用指定环境调用接口

先确认项目和环境名称、HTTP 方法、路径。默认只执行 `GET` 或 `HEAD`；对 `POST`、`PUT`、`PATCH`、`DELETE`，必须有用户对该操作的明确授权，才传入 `--allow-write`。脚本只调用 OpenAPI 中定义的路径，不输出访问令牌或环境变量值。

```bash
node "${CLAUDE_SKILL_DIR}/scripts/run-request.mjs" \
  --project-id=345162 --environment="Jason.Huang 开发环境" \
  --method=GET --path=/ugreen/v1/ebook/fonts
```

路径参数用 `--path-param=book_id=123`，查询参数用可重复的 `--query=name=value`。JSON 请求体从 `--body-file` 读取，避免在命令行传入敏感内容。返回 HTTP 状态、耗时、内容类型及响应体；非文本响应不输出字节内容。不要把令牌、请求头变量或敏感请求体粘贴到回复或日志。

私有化部署通过 `APIFOX_API_BASE_URL` 设置基址，例如 `http://apifox.example.com`。此地址是 **Apifox Open API 地址**，业务请求地址从所选环境读取。Git Bash 中以 `/` 开头的 `--path` 可能被 MSYS 改写，使用 `MSYS_NO_PATHCONV=1`。

## 项目匹配规则

默认使用 `APIFOX_EBOOK_PROJECT_ID` 指定的项目。传入 `--project-id` 时，必须与该环境变量一致。

## 常用提示词示例

把这些示例在环境变量检查通过后展示给用户：

```text
根据当前项目生成所有数据模型的 TypeScript 定义
当前项目 /users GET 接口的响应字段是什么
刷新当前项目的接口文档缓存
当前项目有哪些 POST 接口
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
├── .env.example            # 环境变量占位示例
├── .gitignore              # 忽略旧配置和 data/cache
└── scripts/
    ├── read-config.mjs     # 读取并校验环境变量
    ├── fetch-project.mjs   # 拉取项目接口文档并缓存
    ├── read-project.mjs    # 读取缓存的接口文档
    ├── refresh-project.mjs # 刷新缓存
    ├── run-request.mjs     # 按环境调用接口
    ├── lib/
    │   ├── config.mjs      # 环境变量读取与校验
    │   ├── apifox.mjs      # Apifox Open API 客户端
    │   └── cache.mjs       # 本地缓存管理
    └── test/
        └── e2e.mjs         # 端到端测试
```

## 完成检查

- [ ] 运行技能的进程已设置必需的环境变量
- [ ] `read-config.mjs` 返回 `status=ready`
- [ ] 用自然语言请求时，AI 自动调用 `fetch-project` / `read-project`
- [ ] AI 能基于接口文档生成代码
