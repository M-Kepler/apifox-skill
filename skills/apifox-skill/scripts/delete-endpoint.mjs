#!/usr/bin/env node
/** 按接口 ID 删除一个接口，默认只保存备份和预览。 */
import { readConfig } from "./lib/config.mjs";
import { deleteProjectEndpoint } from "./lib/delete.mjs";
import { showPreview } from "./lib/preview.mjs";

function parseArgs(argv) {
  const args = {};
  const flags = {
    "--project-id": "projectId",
    "--module-id": "moduleId",
    "--endpoint-id": "endpointId",
    "--expected-method": "expectedMethod",
    "--expected-path": "expectedPath",
    "--work-dir": "workDir",
    "--preview-id": "previewId",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (["-h", "--help", "--open", "--png", "--allow-write"].includes(flag)) {
      if (inline !== undefined) throw new Error(`${flag} 不接受值`);
      const key = {
        "--allow-write": "allowWrite",
        "--open": "open",
        "--png": "png",
      }[flag];
      args[key ?? "help"] = true;
      continue;
    }
    const key = flags[flag];
    if (!key) throw new Error(`未知参数：${flag}`);
    if (key === "moduleId" && args.moduleId !== undefined)
      throw new Error("--module-id 重复");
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
  node scripts/delete-endpoint.mjs --project-id=123 --endpoint-id=456 --expected-method=post --expected-path=/old --allow-write --preview-id=PREVIEW_ID

Options:
  --module-id=<id>            纯数字模块 ID，省略时选择 DEFAULT，预览与写入须一致
  --project-id=<id>           项目 ID，默认使用 APIFOX_PROJECT_ID
  --endpoint-id=<id>          必填；纯数字接口 ID
  --expected-method=<method>  必填；预期 HTTP 方法，用于身份核对
  --expected-path=<path>      必填；预期接口路径，用于身份核对
  --allow-write              仅在用户已授权本次删除后使用；省略时只备份与预览
  --work-dir=<dir>           证据目录的父目录；每次运行生成独立子目录
  --open                     仅预览时打开本地 preview.html
  --png                      仅预览时生成首屏 preview.png，无需传入文件名
  --preview-id=<previewId>   确认后随 --allow-write 传入，项目或接口详情变化时停止
  -h, --help                 显示帮助

预览返回 previewFile 和 previewId。确认后用该 previewId 替换示例中的 PREVIEW_ID。
单独传 --allow-write 不校验上次预览。写入时不能传 --open 或 --png。
打开或截图可通过进程环境变量 PREVIEW_BROWSER 指定浏览器绝对路径。截图失败保留 HTML 并返回 previewImageError。
连接配置优先读取 APIFOX_API_KEY、APIFOX_PROJECT_ID、APIFOX_API_BASE_URL 环境变量，缺失时读取技能目录 .env；不接受命令行 token。
目录优先级：--work-dir > APIFOX_WORK_DIR > AI_WORKDIR/skill/apifox-skill > 技能根目录/.output。
使用 GET/DELETE /api/v1/projects/{projectId}/http-apis/{endpointId}，版本头 2024-03-28。
写前核对接口所属模块、身份和详情，备份并回读所选模块 OpenAPI；未知模块列出可用模块。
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
  if (args.allowWrite && (args.open || args.png))
    throw new Error("预览参数 --open / --png 不能和 --allow-write 一起使用");
  const config = readConfig({ projectId: args.projectId });
  const result = await deleteProjectEndpoint({ ...args, ...config });
  await showPreview(result, args);
  console.log(JSON.stringify(result, null, 2));
}
main().catch((error) => {
  console.error(`Apifox delete failed: ${error.message}`);
  process.exitCode = 1;
});
