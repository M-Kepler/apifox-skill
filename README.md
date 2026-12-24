# apifox-skill

一个遵循 [Agent Skills](https://github.com/vercel-labs/skills) 开放标准的 Agent 技能：通过 Apifox Open API 读取接口文档，并使用项目中配置的环境调用接口。无需另行注册 MCP server；AI 可代为执行脚本。

## 设计要点

- **连接配置**：从进程环境读取 API 密钥、Apifox Open API 基址和默认项目 ID，缺失的值从技能目录的 `.env` 补充
- **任意终端**：通过 `npx skills add` 安装后，在 AI 终端的进程环境中设置相同变量
- **斜杠命令驱动**：用户输入 `/apifox-skill`，AI 自动检查配置、拉取、读取
- **本地缓存**：`fetch-project.mjs` 每次联网拉取一个模块，`read-project.mjs` 从本地缓存读取
- **差异预览**：导入模型、接口或删除接口前，Agent 读取远端定义，生成可离线查看的双栏 HTML，展示影响并询问是否执行。比较两份本地 JSON 快照无需连接 Apifox。[预览与确认流程](skills/apifox-skill/README.md#离线-diff)
- **接口调用**：使用指定 Apifox 环境调用文档中的接口，返回状态码和响应；默认只允许只读方法
- **安全**：密钥不写入仓库文件，缓存已加入 `.gitignore`

## 安装

### 方式一：`npx skills add`（推荐）

```bash
npx skills add M-Kepler/apifox-skill
```

安装完成后重启 AI 终端，即可使用 `/apifox-skill` 命令。

### 方式二：手动克隆（备选）

如果无法使用 `npx skills add`，可以手动把 `skills/apifox-skill/` 里的内容复制到 AI 终端的 skills 目录：

**Claude Code：**

```bash
git clone --depth 1 https://github.com/M-Kepler/apifox-skill.git /tmp/apifox-skill && \
  cp -R /tmp/apifox-skill/skills/apifox-skill ~/.claude/skills/apifox-skill && \
  rm -rf /tmp/apifox-skill
```

**Codex CLI：**

```bash
git clone --depth 1 https://github.com/M-Kepler/apifox-skill.git /tmp/apifox-skill && \
  cp -R /tmp/apifox-skill/skills/apifox-skill ~/.codex/skills/apifox-skill && \
  rm -rf /tmp/apifox-skill
```

完成后重启 AI 终端。

## 配置教程

首次连接远端项目时，准备 Apifox 访问令牌和项目 ID。安装 skill 并重启 AI 终端后，输入：

```
/apifox-skill
```

AI 会检查环境变量。如果你希望提前准备好信息，按下面步骤获取：

### 1. 获取 Apifox API 访问令牌

1. 打开 [Apifox](https://www.apifox.cn/)
2. 点击右上角头像 → **账号设置**
3. 左侧选择 **API 访问令牌**
4. 点击 **新建令牌**，填写名称后复制生成的 token

公有云令牌通常以 `afxp_` 或 `afs-` 开头，私有化部署令牌可以以 `afpp_` 开头，例如：

```text
afxp_xxxxxxxxxxxxxxxxxxxx
```

### 2. 获取 Apifox 项目 ID

1. 打开目标 Apifox 项目
2. 左侧边栏点击 **项目设置** → **基本设置**
3. 复制页面上的 **项目 ID**（纯数字）

### 3. 设置环境变量

设置 `APIFOX_API_KEY` 和默认项目 `APIFOX_PROJECT_ID`，私有化部署再设置 `APIFOX_API_BASE_URL`。变量名和占位示例见 [`.env.example`](skills/apifox-skill/.env.example)。在仓库根目录运行 `node skills/apifox-skill/scripts/read-config.mjs` 可检查默认配置。导入和删除命令也可直接传入 `--project-id` 指定项目。读取、调用、导入、删除和文档链接核验均可传 `--module-id`，省略时使用默认模块。查看整个项目时，先列出模块，再逐个拉取并汇总。

## 快速开始

环境变量就绪后，直接说：

```text
根据电子书项目生成 Product 模型代码
```

AI 会自动拉取、读取接口文档，然后生成代码。

### 按模块读取文档

在仓库根目录运行以下命令。将示例中的项目 ID、模块 ID、目录和标签替换为实际值。

```bash
node skills/apifox-skill/scripts/fetch-project.mjs --project-id=345162 --modules
node skills/apifox-skill/scripts/fetch-project.mjs --project-id=345162 --module-id=300368
node skills/apifox-skill/scripts/read-project.mjs --project-id=345162 --module-id=300368 --index --folder=阅读器 --tag=字体包管理
```

`--modules` 只查询清单。省略 `--module-id` 时选择默认模块，显式空值会报错。索引中 `pathCount` 统计路径，`operationCount` 统计 HTTP 接口。详见[模块与缓存](skills/apifox-skill/README.md#模块与缓存)。

导入、删除和发布页核验示例见[技能说明](skills/apifox-skill/README.md)。预览和写入必须选择同一模块，切换模块后需重新预览并确认。

### 私有化部署

设置 `APIFOX_API_BASE_URL` 为 Apifox Open API 的基址。如果部署只提供 HTTP，请显式使用 `http://`。该地址用于读取 Apifox 文档和环境，实际业务请求地址由所选环境决定。

### 调用接口

例如让 AI「用 Jason.Huang 开发环境调用 345162 项目的查询阅读器字体列表接口」，或直接运行：

```bash
node skills/apifox-skill/scripts/run-request.mjs --project-id=345162 --environment="Jason.Huang 开发环境" --method=GET --path=/ugreen/v1/ebook/fonts
```

单次调用和批量测试都会实时读取模块清单、所选模块的 OpenAPI 和环境配置。若默认地址和模块 ID 对应的服务地址均已配置且不同，核对目标后传 `--server-id=default` 或 `--server-id=<当前模块 ID>`。

只能调用所选模块文档中定义的方法和路径。`GET`、`HEAD` 可直接调用；`POST`、`PUT`、`PATCH`、`DELETE` 还需显式传入 `--allow-write`。路径参数可用 `--path-param=book_id=123`，查询参数可重复使用 `--query=name=value`，JSON 请求体从 `--body-file=body.json` 读取。非文本响应不会在终端输出字节内容。

在 Windows Git Bash 下，`--path=/...` 可能被 MSYS 改写；可在命令前加 `MSYS_NO_PATHCONV=1`。

### 批量测试接口

使用 Node.js 18.3.0 及以上版本。将[计划示例](skills/apifox-skill/docs/api-testing.md)保存为 `plan.json`，按目标项目替换接口和字段，然后在仓库根目录预览。

```bash
node skills/apifox-skill/scripts/run-suite.mjs --plan plan.json --environment dev --preview
```

预览会读取项目文档和环境，不发送业务请求。纯只读计划去掉 `--preview` 后按序执行。含写操作时默认整批预览，用户确认后去掉 `--preview`，同时传入 `--allow-write` 和匹配的 `--preview-id`。切换模块或服务后需要重新预览和确认。请区分预览与实际通过，两者退出码均为 0。

批量脚本支持响应断言和步骤间传值。执行结束后按 `evidenceFile` 查看逐步结果，`failed` 或 `blocked` 时也会返回证据路径。分享前复核脱敏，不要提交本地计划或执行证据。

## 常用提示词示例

```text
根据当前项目生成所有数据模型的 TypeScript 定义
当前项目 /users GET 接口的响应字段是什么
列出当前项目的所有 POST 接口
刷新当前项目的接口文档缓存
```

## 凭据安全

- `APIFOX_API_KEY` 优先从进程环境读取，缺失时读取技能目录的 `.env`。请勿提交密钥、项目备份或预览文件
- 拉取的接口文档缓存位于 `data/cache/`，**已加入 `.gitignore`**
- token 过期或泄漏时，回 Apifox 重新生成，再更新运行环境中的 `APIFOX_API_KEY`

## 目录结构

```text
apifox-skill/
├── README.md                       # 本文件
├── LICENSE                         # 许可证
├── package.json                    # 包信息
├── .gitignore                      # 根目录忽略规则
└── skills/
    └── apifox-skill/               # 实际 skill 目录
        ├── SKILL.md                # 斜杠命令工作流
        ├── .env.example            # 环境变量占位示例
        ├── .gitignore              # 忽略 .env、.output 和 data/cache
        ├── docs/api-testing.md     # 批量测试计划与证据
        └── scripts/
            ├── read-config.mjs     # 读取并校验环境变量
            ├── fetch-project.mjs   # 拉取项目接口文档并缓存
            ├── read-project.mjs    # 读取缓存的接口文档
            ├── refresh-project.mjs # 刷新缓存
            ├── run-request.mjs     # 按环境调用接口
            ├── run-suite.mjs       # 批量测试入口
            ├── preview-changes.mjs # 本地 JSON 快照对比
            ├── import-openapi.mjs  # 预览或导入模型和接口
            ├── delete-endpoint.mjs # 预览或删除指定接口
            ├── lib/
            │   ├── diff/           # 通用 JSON 比较与离线 HTML 渲染
            │   ├── openapi-diff.mjs # 按模型、接口和引用关系组织变更
            │   ├── openapi-refs.mjs # 导入与预览共用的引用规则
            │   ├── filter.mjs      # 按 Apifox 目录与标签筛选接口
            │   ├── preview.mjs     # 保存预览和核对预览标识
            │   ├── config.mjs      # 环境变量读取与校验
            │   ├── apifox.mjs      # Apifox Open API 客户端
            │   ├── request.mjs     # 业务请求准备与发送
            │   ├── suite.mjs       # 步骤执行与结果汇总
            │   ├── suite-plan.mjs  # 预检、依赖与变量
            │   ├── suite-checks.mjs # 断言与模型检查
            │   ├── suite-evidence.mjs # 脱敏与证据存储
            │   └── cache.mjs       # 本地缓存管理
            └── test/
                ├── diff.test.mjs   # 离线预览测试
                ├── module.test.mjs # 模块选择、服务地址与预览标识
                ├── read-project.test.mjs # 模块缓存、目录与标签筛选
                ├── suite.test.mjs  # 批量计划及文档示例回归
                └── e2e.mjs         # 端到端测试
```

## 兼容性

遵循 [Agent Skills](https://github.com/vercel-labs/skills) 开放标准，支持通过 `npx skills add` 安装到任意 AI 终端。

## 作者与许可证

- **Author**: wangzl
- **License**: [MIT](./LICENSE)
- **Repository**: https://github.com/M-Kepler/apifox-skill
