#!/usr/bin/env node
/** 将本地 OpenAPI 模型及可选接口同步到 Apifox，默认只预览。 */
import { readFileSync } from "node:fs";
import { readConfig } from "./lib/config.mjs";
import { syncProjectOpenAPI } from "./lib/import.mjs";
import { showPreview } from "./lib/preview.mjs";

function parseArgs(argv) {
  const args = { schemaNames: [] };
  const flags = {
    "--project-id": "projectId",
    "--module-id": "moduleId",
    "--input": "input",
    "--work-dir": "workDir",
    "--schema": "schemaNames",
    "--preview-id": "previewId",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (
      [
        "-h",
        "--help",
        "--open",
        "--png",
        "--allow-write",
        "--include-endpoints",
      ].includes(flag)
    ) {
      if (inline !== undefined) throw new Error(`${flag} 不接受值`);
      args[
        {
          "-h": "help",
          "--help": "help",
          "--allow-write": "allowWrite",
          "--include-endpoints": "includeEndpoints",
          "--open": "open",
          "--png": "png",
        }[flag]
      ] = true;
      continue;
    }
    const key = flags[flag];
    if (!key) throw new Error(`未知参数：${flag}`);
    if (key === "moduleId" && args.moduleId !== undefined)
      throw new Error("--module-id 重复");
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 缺少值`);
    if (key === "schemaNames") args.schemaNames.push(value);
    else args[key] = value;
  }
  return args;
}

function help() {
  console.log(`同步 Apifox 公共数据模型与接口（Node.js >= 18，无额外依赖）。

Usage:
  node scripts/import-openapi.mjs --project-id=123 --input=models.openapi.json
  node scripts/import-openapi.mjs --project-id=123 --input=models.openapi.json --allow-write --preview-id=PREVIEW_ID

Options:
  --module-id=<id>            纯数字模块 ID，省略时选择 DEFAULT，预览与写入须一致
  --project-id=<id>           项目 ID，默认使用 APIFOX_PROJECT_ID
  --input=<file>              本地 OpenAPI 3 JSON；保留线上模型名称、title 和目录
  --schema=<name>             只选指定模型，可重复；自动包含引用依赖，默认所有模型
  --include-endpoints         同时覆盖输入中 Method + Path 匹配的接口；默认只同步模型
  --allow-write               用户已授权本次远端写入后使用；省略时只导出备份与预览
  --work-dir=<dir>            证据目录的父目录；每次运行生成独立子目录
  --open                      仅预览时打开本地 preview.html
  --png                       仅预览时生成首屏 preview.png，无需传入文件名
  --preview-id=<previewId>    确认后随 --allow-write 传入，目标、选定输入或基线变化时停止
  -h, --help                  显示帮助

预览返回 previewFile 和 previewId。确认后用该 previewId 替换示例中的 PREVIEW_ID。
单独传 --allow-write 不校验上次预览。写入时不能传 --open 或 --png。
打开或截图可通过进程环境变量 PREVIEW_BROWSER 指定浏览器绝对路径。截图失败保留 HTML 并返回 previewImageError。
连接配置先读取 APIFOX_API_KEY、APIFOX_PROJECT_ID、APIFOX_API_BASE_URL 环境变量，缺失时读取技能目录的 .env；不接受命令行 token。
目录优先级：--work-dir > APIFOX_WORK_DIR > AI_WORKDIR/skill/apifox-skill > 技能根目录/.output。
导入路径 /v1/projects/{id}/import-openapi，导出路径沿用 /api/v1/.../export-openapi。
导入 options.moduleId、备份和回读使用同一模块，未知 ID 列出可用模块。
不跟随导入重定向，不重试写请求，不删除未包含资源。统计和回读均通过才报告 verified。
私有部署遗漏 multipart 说明或具名示例时，按接口 ID 补写并验证，报告 multipart[].omitted。
已确认的多 Content-Type 合并差异按原生 additionalContent 修复，报告 multiContent；未知差异停止。
部分失败或回读差异会返回非零退出码；保留证据，检查后再处理，不自动回滚他人编辑。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    help();
    return;
  }
  if (!args.input) throw new Error("必须提供 --input");
  if (args.allowWrite && (args.open || args.png))
    throw new Error("预览参数 --open / --png 不能和 --allow-write 一起使用");
  const config = readConfig({ projectId: args.projectId });
  let spec;
  try {
    spec = JSON.parse(readFileSync(args.input, "utf8"));
  } catch {
    throw new Error("--input 必须是可读取的 JSON 文件");
  }
  const result = await syncProjectOpenAPI({
    ...args,
    spec,
    projectId: config.projectId,
    token: config.token,
    baseUrl: config.baseUrl,
  });
  await showPreview(result, args);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(`Apifox import failed: ${error.message}`);
  process.exitCode = 1;
});
