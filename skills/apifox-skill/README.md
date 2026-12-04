# Apifox 文档与模型同步

支持读取项目文档、调用指定环境的业务接口，以及新建或更新公共数据模型、枚举与接口定义，按 ID 删除接口定义。运行环境为 Node.js 18 及以上，无新增依赖。

## 1. 使用入口

代理按 [SKILL.md](SKILL.md) 选择操作。参数和默认值以各脚本帮助为准：

```bash
node scripts/import-openapi.mjs -h
node scripts/delete-endpoint.mjs -h
node scripts/fetch-project.mjs -h
node scripts/run-request.mjs -h
node scripts/resolve-doc-link.mjs -h
```

脚本可从任意目录通过绝对路径运行。连接设置先从进程环境变量读取，缺失时读取技能目录的 `.env`：`APIFOX_API_KEY` 与 `APIFOX_PROJECT_ID` 必填，`APIFOX_API_BASE_URL` 可选。可参考 [.env.example](.env.example) 准备 `.env`；`--project-id` 可覆盖默认项目 ID。`CLAUDE_SKILL_DIR` 可指定技能目录。

## 2. 公共模型同步示例

在一个本地 OpenAPI 3 JSON 中定义公共格式枚举，并将已有模型的目标字段改为引用它。已有模型须保留线上完整定义、名称及目录，避免覆盖时丢失其它字段。数组的引用位置为 `allowedFormats.items`。

```bash
node scripts/import-openapi.mjs --project-id=123456 --input=models.openapi.json
```

命令默认只导出备份和预览，不写远端。计划列出将新增/覆盖的模型，以及通过引用受影响的接口。用户已明确授权同步后，执行：

```bash
node scripts/import-openapi.mjs --project-id=123456 --input=models.openapi.json --allow-write
```

默认仅同步模型，既有接口引用会自动生效。需要修改接口请求或响应本身时，按帮助显式启用接口导入。普通 JSON Schema 不支持直接作为输入，需包装为 OpenAPI 3 文档；外部引用、security 及非 schema 组件暂不支持接口导入。

## 3. 按 ID 删除接口示例

先核对接口 ID 与 Method + Path，预览不写远端：

```bash
node scripts/delete-endpoint.mjs --project-id=123456 --endpoint-id=789 --expected-method=POST --expected-path=/old
```

用户已授权删除该接口后，用同样的目标参数启用写入：

```bash
node scripts/delete-endpoint.mjs --project-id=123456 --endpoint-id=789 --expected-method=POST --expected-path=/old --allow-write
```

命令保存完整接口详情与项目 OpenAPI，写前再次检查身份、详情及项目变化，DELETE 只调用一次。Windows 上保存前收紧证据目录 ACL，仅保留当前用户；失败则停止。回读必须确认仅目标 operation 消失，同路径的其它方法也须保留。不要用导入时删除未匹配资源的选项代替定点删除。Git Bash 可用 `MSYS_NO_PATHCONV=1` 防止路径参数被改写。

## 4. 结果与恢复

预览返回 `status=preview`；写入只有在统计和回读校验通过后才返回 `status=verified`。证据保存在独立工作目录中，包括 `before.json`、`input.json`、`plan.json`，以及写入后的结果、回读和报告。删除流程另保存 `endpoint-before.json` 完整接口详情，`plan.json` 记录目标身份。失败时保留错误与尽可能取得的回读证据。

导入仅规范化目标接口的已知 OpenAPI 默认值、自动示例标题和有历史证据的可选公共头；schema 约束、示例业务数据和非目标资源不会因此放宽。详细条件见 [SKILL.md](SKILL.md)。

重定向、HTML、部分失败、统计不符和回读差异都会使命令失败。此时先读取证据和线上状态，再决定补救；命令不自动重试写入，也不会用旧备份覆盖其他人的编辑。写前复核可以检测准备期间的变化，但 Apifox 没有在此流程提供条件写入或条件删除，仍应避免多人同时编辑相同资源。

私有化部署中，导出走 `/api/v1/.../export-openapi`，导入走 `/v1/.../import-openapi`；不要根据导出路径猜导入路径。官方依据已链接在 SKILL.md。

multipart 接口沿用同一导入命令。私有部署导出的表单说明或具名示例有缺项时，查看返回的 `multipart[].omitted` 和线上接口说明中的“上传约定”。脚本保留示例名称和值，核对原生详情后再从 OpenAPI 回读。重复同步复用同一说明区段。[详细规则](SKILL.md#multipart-表单说明与请求示例)

同一响应有图片、文件及 JSON 错误等多种 Content-Type 时，保留标准 OpenAPI `content` 定义。对已确认的“首媒体类型保留、末尾 schema 合并”部署差异，内置流程核对整个项目和原生接口后，通过 `additionalContent` 补齐响应，再严格回读；不会用错误 JSON 替代二进制响应。报告的 `multiContent` 给出实际修复的状态码和媒体类型。支持范围与停止条件见 [多种 Content-Type](SKILL.md#同一响应的多种-content-type)。

## 5. 验证

```bash
node --test scripts/test/*.test.mjs
node scripts/test/e2e.mjs
```

测试使用本地 HTTP 服务，覆盖预览、模型和接口导入、引用依赖、部分失败、重定向、并发修改、按 ID 删除的身份和范围检查、默认值规范化与非目标变更，不修改真实项目。

## 6. 发布接口文档链接

用 `resolve-doc-link.mjs` 查询指定项目、方法和路径的发布页。脚本先读取项目导出确认接口存在，再读取项目文档站列表、发布目录和目标页。只有页面标题、项目与站点、接口 ID、方法和路径核验通过才输出 `status=verified` 与 `url`。

发布目录提供实际页面地址，适用于不同项目采用不同页面命名的情况。运行页字段 `x-run-in-apifox` 不能替代发布文档地址。多个发布站点返回待选择状态，接口未发布返回 `unpublished`，两种状态均非零退出且不输出交付 URL。

脚本无新增依赖，使用 Node.js 内置 fetch 读取 HTML，解析 SSR 的 JSON 数据而不执行页面 JavaScript。已验证私有部署的项目文档站列表路由来自同机 Apifox CLI 的 `listDocsSites`，项目目录及正文使用站点实际输出的数据；不依赖 `export-mcp-data`。其他部署、自定义域名或多版本入口可按帮助指定站点 URL。站点需要单独访问授权或 SSR 布局未知时报告核验失败，不能保证对所有部署自动发现。

文档页请求不携带 Apifox API 令牌，不跟随跳转。回归覆盖两种页面格式、目录重复节点、站点选择、接口未发布、登录/重定向、页面身份及内容不匹配。真实项目验证仅执行项目导出与页面读取，不执行接口业务请求。
