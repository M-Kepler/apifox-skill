#!/usr/bin/env node
/** 按接口 ID 删除一个接口，默认只保存备份和预览。 */
import { readConfig } from "./lib/config.mjs";
import { deleteProjectEndpoint } from "./lib/delete.mjs";

function parseArgs(argv) {
  const args = {};
  const flags = {
    "--project-id": "projectId",
    "--endpoint-id": "endpointId",
    "--expected-method": "expectedMethod",
    "--expected-path": "expectedPath",
    "--work-dir": "workDir",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (["-h", "--help", "--allow-write"].includes(flag)) {
      if (inline !== undefined) throw new Error(`${flag} 不接受值`);
      args[flag === "--allow-write" ? "allowWrite" : "help"] = true;
      continue;
    }
    const key = flags[flag];
    if (!key) throw new Error(`未知参数：${flag}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 缺少值`);
    args[key] = value;
  }
  return args;
}

function help() {
  console.log(`按 ID 定点删除 Apifox 接口（Node.js >= 18，无额外依赖）。

Usage:
  node scripts/delete-endpoint.mjs --project-id=123 --endpoint-id=456 --expected-method=post --expected-path=/old
  node scripts/delete-endpoint.mjs --project-id=123 --endpoint-id=456 --expected-method=post --expected-path=/old --allow-write

Options:
  --project-id=<id>           项目 ID，默认使用 APIFOX_PROJECT_ID
  --endpoint-id=<id>          必填；纯数字接口 ID
  --expected-method=<method>  必填；预期 HTTP 方法，用于身份核对
  --expected-path=<path>      必填；预期接口路径，用于身份核对
  --allow-write              仅在用户已授权本次删除后使用；省略时只备份与预览
  --work-dir=<dir>           证据目录的父目录；每次运行生成独立子目录
  -h, --help                 显示帮助

连接配置优先读取 APIFOX_API_KEY、APIFOX_PROJECT_ID、APIFOX_API_BASE_URL 环境变量，缺失时读取技能目录 .env；不接受命令行 token。
目录优先级：--work-dir > APIFOX_WORK_DIR > AI_WORKDIR/skill/apifox-skill > 技能根目录/.output。
使用 GET/DELETE /api/v1/projects/{projectId}/http-apis/{endpointId}，版本头 2024-03-28。
写前核对完整接口身份、详情和项目并发变更，保存完整接口及 OpenAPI 备份。
DELETE 只调用一次，不跟随重定向、不自动重试、不自动回滚；删除后导出确认仅目标 operation 消失。
远端可能已成功而响应失败；出错时保留证据并返回非零退出码，必须先检查回读状态再处理。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    help();
    return;
  }
  for (const [key, flag] of [
    ["endpointId", "--endpoint-id"],
    ["expectedMethod", "--expected-method"],
    ["expectedPath", "--expected-path"],
  ])
    if (!args[key]) throw new Error(`必须提供 ${flag}`);
  const config = readConfig({ projectId: args.projectId });
  const result = await deleteProjectEndpoint({ ...args, ...config });
  console.log(JSON.stringify(result, null, 2));
}
main().catch((error) => {
  console.error(`Apifox delete failed: ${error.message}`);
  process.exitCode = 1;
});
