# Apifox 文档与模型同步

支持读取项目文档、调用指定环境的业务接口，以及新建或更新公共数据模型、枚举与接口定义。运行环境为 Node.js 18 及以上，无新增依赖。

## 1. 使用入口

代理按 [SKILL.md](SKILL.md) 选择操作。参数和默认值以各脚本帮助为准：

```bash
node scripts/import-openapi.mjs -h
node scripts/fetch-project.mjs -h
node scripts/run-request.mjs -h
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

## 3. 结果与恢复

预览返回 `status=preview`；写入只有在统计和回读校验通过后才返回 `status=verified`。证据保存在独立工作目录中，包括 `before.json`、`input.json`、`plan.json`，以及写入后的结果、回读和报告。失败时保留错误与尽可能取得的回读证据。

重定向、HTML、部分失败、统计不符和回读差异都会使命令失败。此时先读取证据和线上状态，再决定补救；命令不自动重试写入，也不会用旧备份覆盖其他人的编辑。写前复核可以检测准备期间的变化，但 Apifox 没有在此流程提供条件写入，仍应避免多人同时编辑相同资源。

私有化部署中，导出走 `/api/v1/.../export-openapi`，导入走 `/v1/.../import-openapi`；不要根据导出路径猜导入路径。官方依据已链接在 SKILL.md。

## 4. 验证

```bash
node --test scripts/test/import.test.mjs
node scripts/test/e2e.mjs
```

测试使用本地 HTTP 服务，覆盖预览、模型和接口导入、引用依赖、部分失败、重定向、并发修改及非目标变更，不修改真实项目。
