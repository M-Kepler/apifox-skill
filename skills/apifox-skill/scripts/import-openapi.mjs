#!/usr/bin/env node
/** 将本地 OpenAPI 模型及可选接口同步到 Apifox，默认只预览。 */
import { existsSync, readFileSync } from "node:fs";
import {
  CONFIG_PATH,
  readConfig,
  validateConfig,
  findProject,
} from "./lib/config.mjs";
import { syncProjectOpenAPI } from "./lib/import.mjs";

function parseArgs(argv) {
  const args = { schemaNames: [] };
  const flags = {
    "--project-id": "projectId",
    "--project-name": "projectName",
    "--input": "input",
    "--work-dir": "workDir",
    "--schema": "schemaNames",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (
      ["-h", "--help", "--allow-write", "--include-endpoints"].includes(flag)
    ) {
      if (inline !== undefined) throw new Error(`${flag} 不接受值`);
      args[
        {
          "-h": "help",
          "--help": "help",
          "--allow-write": "allowWrite",
          "--include-endpoints": "includeEndpoints",
        }[flag]
      ] = true;
      continue;
    }
    const key = flags[flag];
    if (!key) throw new Error(`未知参数：${flag}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 缺少值`);
    if (key === "schemaNames") args.schemaNames.push(value);
    else args[key] = value;
  }
  if (args.projectId && args.projectName)
    throw new Error("--project-id 与 --project-name 不能同时使用");
  return args;
}

function help() {
  console.log(`同步 Apifox 公共数据模型与接口（Node.js >= 18，无额外依赖）。

Usage:
  node scripts/import-openapi.mjs --project-id=123 --input=models.openapi.json
  node scripts/import-openapi.mjs --project-name=demo --input=models.openapi.json --allow-write

Options:
  --project-id/--project-name  配置中的项目；无配置时须显式指定 ID 或 APIFOX_PROJECT_ID
  --input=<file>              本地 OpenAPI 3 JSON；保留线上模型名称、title 和目录
  --schema=<name>             只选指定模型，可重复；自动包含引用依赖，默认所有模型
  --include-endpoints         同时覆盖输入中 Method + Path 匹配的接口；默认只同步模型
  --allow-write               用户已授权本次远端写入后使用；省略时只导出备份与预览
  --work-dir=<dir>            证据目录的父目录；每次运行生成独立子目录
  -h, --help                 显示帮助

配置：优先读取 config.json；APIFOX_API_KEY、APIFOX_API_BASE_URL 可覆盖连接设置。
无配置时使用 APIFOX_API_KEY 和显式项目 ID，不会持久化凭据。不接受命令行 token。
目录优先级：--work-dir > APIFOX_WORK_DIR > AI_WORKDIR/skill/apifox-skill > 技能根目录/.output。
导入路径 /v1/projects/{id}/import-openapi，导出路径沿用 /api/v1/.../export-openapi。
不跟随导入重定向，不重试写请求，不删除未包含资源。统计和回读均通过才报告 verified。
部分失败或回读差异会返回非零退出码；保留证据，检查后再处理，不自动回滚他人编辑。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    help();
    return;
  }
  if (!args.input) throw new Error("必须提供 --input");
  let config;
  if (existsSync(CONFIG_PATH)) config = readConfig();
  else
    config = {
      token: process.env.APIFOX_API_KEY,
      projects: [
        {
          id: args.projectId || process.env.APIFOX_PROJECT_ID,
          name: "environment",
        },
      ],
    };
  config = validateConfig({
    ...config,
    token: process.env.APIFOX_API_KEY || config.token,
    baseUrl: process.env.APIFOX_API_BASE_URL || config.baseUrl,
  });
  const project = findProject(config, args.projectId || args.projectName);
  let spec;
  try {
    spec = JSON.parse(readFileSync(args.input, "utf8"));
  } catch {
    throw new Error("--input 必须是可读取的 JSON 文件");
  }
  const result = await syncProjectOpenAPI({
    ...args,
    spec,
    projectId: project.id,
    token: config.token,
    baseUrl: config.baseUrl,
  });
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(`Apifox import failed: ${error.message}`);
  process.exitCode = 1;
});
