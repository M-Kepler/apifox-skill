# Apifox 文档与模型同步

支持读取项目文档、单次调用和批量测试业务接口，以及新建或更新公共数据模型、枚举与接口定义，按 ID 删除接口定义。需要 Node.js 18 及以上，批量测试需 18.3.0 及以上，无新增依赖。

## 1. 使用入口

代理按 [SKILL.md](SKILL.md) 选择操作。参数和默认值以各脚本帮助为准：

```bash
node scripts/import-openapi.mjs -h
node scripts/delete-endpoint.mjs -h
node scripts/preview-changes.mjs -h
node scripts/fetch-project.mjs -h
node scripts/read-project.mjs -h
node scripts/refresh-project.mjs -h
node scripts/run-request.mjs -h
node scripts/run-suite.mjs -h
node scripts/resolve-doc-link.mjs -h
```

单次调用用 `run-request.mjs`。批量测试用 `run-suite.mjs`（Node.js 18.3.0 及以上）。两者均实时读取模块清单、模块文档和环境，用 `--environment` 指定唯一匹配的名称或 ID。若默认地址与模块 ID 对应的服务地址不同且均已配置，核对后传 `--server-id=default` 或 `--server-id=<当前模块 ID>`。结果中的 `moduleId` 和 `serverId` 标明实际选择。

| 业务操作 | 确认后的写入参数                                             | 结果                                                       |
| :------- | :----------------------------------------------------------- | :--------------------------------------------------------- |
| 单次调用 | `--allow-write`                                              | 终端返回单次响应，分享前检查脱敏                           |
| 批量测试 | 同时传入 `--allow-write` 和 `--preview-id`，移除 `--preview` | 含写操作默认整批预览。执行结束后按 `evidenceFile` 读取证据 |

参见[批量测试计划与证据](docs/api-testing.md)。批量证据的父目录用 `--out` 指定，默认是技能目录下的 `.output/`。下文的项目定义导入、删除和回读规则仅适用于对应的定义操作。

示例从技能目录运行，其他目录可用脚本绝对路径。连接配置优先读取进程环境变量，缺失时读取技能目录的 `.env`，参见 [`.env.example`](.env.example)。远端操作需要 `APIFOX_API_KEY`，导入和删除可传入 `--project-id` 或使用默认的 `APIFOX_PROJECT_ID`。`APIFOX_API_BASE_URL` 可选。`CLAUDE_SKILL_DIR` 可指定技能目录。

### 模块与缓存

- `fetch-project.mjs --modules` 实时列出模块，不写缓存。`read-project.mjs --modules` 读取上次成功拉取文档时保存的清单，清单中的模块可能尚未拉取。`--modules` 与 `--module-id` 互斥。
- 读取、调用、导入、删除和发布页核验省略 `--module-id` 时使用默认模块。显式 ID 必须为纯数字，空值会报错。查看全项目时逐模块拉取和读取。导入和删除的备份、预览与回读只覆盖所选模块。未知模块会列出可用模块。
- `fetch-project.mjs` 每次联网导出所选模块，写入 `data/cache/projects/<项目>/modules/<模块>/`。旧项目级缓存需重新拉取。`--refresh` 或 `refresh-project.mjs` 会先删除所选模块的缓存，拉取失败时该模块的旧缓存也无法再读取。
- `read-project.mjs` 支持按 `--folder` 和 `--tag` 筛选接口。同类多值取并集，两类同时指定取交集。筛选保留整个模块的模型，`--index` 分别给出路径数和 HTTP 接口数。

### 离线 Diff

导入和删除命令默认读取远端定义并生成本地预览，不写远端。返回的 `previewFile` 指向本轮证据目录的 `preview.html`，可反复打开。生成 HTML 只需 Node.js。两个命令的 `--open` 和 `--png` 仅限预览，不能与 `--allow-write` 同用。

| 命令                                        | 截取首屏                                                | 截图失败                                                  |
| :------------------------------------------ | :------------------------------------------------------ | :-------------------------------------------------------- |
| `import-openapi.mjs`、`delete-endpoint.mjs` | 加 `--png`，由 `previewImage` 返回 `preview.png` 的路径 | 保留 HTML，仍返回 `status=preview` 和 `previewImageError` |
| `preview-changes.mjs`                       | 加 `--png diff.png`，必须提供输出路径                   | 保留 HTML，返回非零退出码                                 |

三个命令均可加 `--open` 打开报告。打开和截图可使用 Chrome、Edge 或 Chromium。若找不到浏览器，在**进程环境**中将 `PREVIEW_BROWSER` 设为浏览器程序的绝对路径，该变量不从 `.env` 读取。

页面按变更分组，支持 YAML / JSON 对照、字段定位、仅看变更和展开本地组件的引用接口。对象忽略键顺序，数组按下标比较。右栏是预计写入内容，实际结果以回读为准。预览只展示变更分组和引用位置，会遮蔽已知凭据和敏感示例；自定义业务数据仍需自行核对，完整备份和预览均只应保存在受控目录。

已有两份**完整** OpenAPI 3 JSON 快照时可以独立比较，无需项目配置。普通 JSON 也可使用。默认将报告写入当前目录的 `api-diff.html`，可用 `-o` 或 `--out` 指定其他 HTML 文件。同名报告会被覆盖。不要把只包含待导入资源的文件当成完整的新项目，否则省略的资源会显示为删除。

```bash
node scripts/preview-changes.mjs before.json after.json -o diff.html --open
```

### 写入确认

仅查看本地快照无需确认。准备写入时，Agent 先在聊天中交付 Diff 链接和影响摘要表，再调用当前环境的交互式提问工具，提供“暂不执行”和“确认执行”两个选项。没有可用的交互式提问工具时，在聊天中明确询问并等待回复。关闭预览、取消、未明确答复或提问失败都不会触发写入。业务接口写请求展示请求计划表后沿用同一确认方式。

用户明确确认本次定义变更后，将下文的 `PREVIEW_ID` 替换为预览返回的 `previewId`。脚本重新读取远端，核对服务地址、项目 ID、模块 ID 和所选模块的导出快照。导入时还核对筛选后的输入与是否导入接口，删除时还核对接口 ID 和完整详情。标识不匹配时停止，须重新预览并确认。

交互式确认由 Agent 发起。直接运行定义导入或删除命令时，单独传入 `--allow-write` 也能写入，且不会核对上一次预览。Skill 执行导入或删除必须同时携带 `--preview-id`。批量测试命令自身强制核对写入标识。

## 2. 公共模型同步示例

在一个本地 OpenAPI 3 JSON 中定义公共格式枚举，并将已有模型的目标字段改为引用它。已有模型须保留线上完整定义、名称及目录，避免覆盖时丢失其它字段。数组的引用位置为 `allowedFormats.items`。

```bash
node scripts/import-openapi.mjs --project-id=123456 --module-id=456 --input=models.openapi.json
```

预览中的 `plan` 列出新增或覆盖的模型、直接导入的接口，以及所选模块中引用这些模型的接口。覆盖清单包括同名但内容未变的模型，HTML 只展示实际差异。用户已明确授权同步后，执行：

```bash
node scripts/import-openapi.mjs --project-id=123456 --module-id=456 --input=models.openapi.json --allow-write --preview-id=PREVIEW_ID
```

默认仅同步模型，既有接口引用会自动生效。需要修改接口请求或响应本身时，按帮助显式启用接口导入。普通 JSON Schema 不支持直接作为输入，需包装为 OpenAPI 3 文档；外部引用、security 及非 schema 组件暂不支持接口导入。

## 3. 按 ID 删除接口示例

先核对接口 ID 与 Method + Path，预览不写远端：

```bash
node scripts/delete-endpoint.mjs --project-id=123456 --module-id=456 --endpoint-id=789 --expected-method=POST --expected-path=/old
```

用户已授权删除该接口后，用同样的目标参数启用写入：

```bash
node scripts/delete-endpoint.mjs --project-id=123456 --module-id=456 --endpoint-id=789 --expected-method=POST --expected-path=/old --allow-write --preview-id=PREVIEW_ID
```

命令保存完整接口详情与所选模块的 OpenAPI，写前再次检查原生接口的模块归属、身份、详情及所选模块的导出变化，DELETE 只调用一次。Windows 上保存前收紧证据目录 ACL，仅保留当前用户；失败则停止。回读必须确认仅目标 operation 消失，同路径的其它方法也须保留。不要用导入时删除未匹配资源的选项代替定点删除。Git Bash 可用 `MSYS_NO_PATHCONV=1` 防止路径参数被改写。

## 4. 结果与恢复

每次导入或删除命令都创建独立的 `workDir`。父目录依次取 `--work-dir`、`APIFOX_WORK_DIR`、`AI_WORKDIR/skill/apifox-skill`、技能目录下的 `.output`。

两种操作都保存 `before.json` 和 `plan.json`。导入另存筛选后的 `input.json`，删除另存完整接口详情 `endpoint-before.json`。预览返回 `status=preview` 并生成 `preview.html`。写入后，导入校验统计与回读，删除校验仅目标接口消失。通过后返回 `status=verified`，保存回读 `after.json` 和报告 `report.json`。失败时保留错误与尽可能取得的回读证据。

导入仅规范化目标接口的已知 OpenAPI 默认值、自动示例标题和有历史证据的可选公共头；schema 约束、示例业务数据和非目标资源不会因此放宽。详细条件见 [SKILL.md](SKILL.md)。

重定向、HTML、部分失败、统计不符和回读差异都会使命令失败。此时先读取证据和线上状态，再决定补救；命令不自动重试写入，也不会用旧备份覆盖其他人的编辑。写前复核可以检测准备期间的变化，但 Apifox 没有在此流程提供条件写入或条件删除，仍应避免多人同时编辑相同资源。

私有化部署中，导出走 `/api/v1/.../export-openapi`，导入走 `/v1/.../import-openapi`；不要根据导出路径猜导入路径。官方依据已链接在 SKILL.md。

multipart 接口沿用同一导入命令。私有部署导出的表单说明或具名示例有缺项时，查看返回的 `multipart[].omitted` 和线上接口说明中的“上传约定”。脚本保留示例名称和值，核对原生详情后再从 OpenAPI 回读。重复同步复用同一说明区段。[详细规则](SKILL.md#multipart-表单说明与请求示例)

同一响应有图片、文件及 JSON 错误等多种 Content-Type 时，保留标准 OpenAPI `content` 定义。对已确认的“首媒体类型保留、末尾 schema 合并”部署差异，内置流程核对所选模块的导出和原生接口后，通过 `additionalContent` 补齐响应，再严格回读；不会用错误 JSON 替代二进制响应。报告的 `multiContent` 给出实际修复的状态码和媒体类型。支持范围与停止条件见 [多种 Content-Type](SKILL.md#同一响应的多种-content-type)。

## 5. 验证

单独验证批量测试可运行 `node --test scripts/test/suite.test.mjs`。用例通过本地模拟服务检查文档示例、写入确认标识、依赖阻塞、传值、断言和证据脱敏。`module.test.mjs` 覆盖模块和服务切换后的预览校验，`read-project.test.mjs` 覆盖缓存、索引和目录标签筛选。完整离线检查还包括以下命令。

```bash
node --test scripts/test/*.test.mjs
node scripts/test/e2e.mjs
```

测试使用本地快照和模拟 HTTP 服务，覆盖离线 Diff、敏感示例脱敏、截图失败、预览标识失效、模型和接口导入、引用依赖、部分失败、重定向、并发修改、按 ID 删除的身份和范围检查、默认值规范化与非目标变更，不修改真实项目。

## 6. 发布接口文档链接

用 `resolve-doc-link.mjs` 查询指定项目、方法和路径的发布页。传入 `--module-id` 后，脚本从所选模块的导出中取得接口 ID，再按 ID、方法和路径匹配发布目录。若导出没有运行链接，唯一候选页须提供匹配的模块 ID。只有页面标题、项目与站点、接口 ID、方法和路径核验通过才输出 `status=verified` 与 `url`。

```bash
node scripts/resolve-doc-link.mjs --project-id=123456 --module-id=456 --method=GET --path=/users
```

发布目录提供实际页面地址，适用于不同项目采用不同页面命名的情况。运行页字段 `x-run-in-apifox` 不能替代发布文档地址。多个发布站点返回待选择状态，接口未发布返回 `unpublished`，两种状态均非零退出且不输出交付 URL。

脚本无新增依赖，使用 Node.js 内置 fetch 读取 HTML，解析 SSR 的 JSON 数据而不执行页面 JavaScript。已验证私有部署的项目文档站列表路由来自同机 Apifox CLI 的 `listDocsSites`，项目目录及正文使用站点实际输出的数据；不依赖 `export-mcp-data`。其他部署、自定义域名或多版本入口可按帮助指定站点 URL。站点需要单独访问授权或 SSR 布局未知时报告核验失败，不能保证对所有部署自动发现。

文档页请求不携带 Apifox API 令牌，不跟随跳转。回归覆盖两种页面格式、目录重复节点、站点选择、接口未发布、登录/重定向、页面身份及内容不匹配。链接核验只查询模块、导出和文档站，不执行接口业务请求。
