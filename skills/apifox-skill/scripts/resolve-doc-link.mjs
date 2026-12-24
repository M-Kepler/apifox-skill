#!/usr/bin/env node
import { readConfig } from "./lib/config.mjs";
import { resolveDocsLink } from "./lib/docs-link.mjs";

function parseArgs(argv) {
  const args = {};
  const keys = {
    "--project-id": "projectId",
    "--module-id": "moduleId",
    "--method": "method",
    "--path": "path",
    "--site-id": "siteId",
    "--site-url": "siteUrl",
  };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag === "-h" || flag === "--help") {
      args.help = true;
      continue;
    }
    if (!keys[flag]) throw new Error(`未知参数：${flag}`);
    const value = inline ?? argv[++i];
    if (!value || value.startsWith("--")) throw new Error(`${flag} 缺少值`);
    if (args[keys[flag]] !== undefined) throw new Error(`${flag} 重复`);
    args[keys[flag]] = value;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`查找并核验接口的已发布文档页链接（只读，无新增依赖）。

Usage:
  node resolve-doc-link.mjs --project-id=123 --method=GET --path=/users

Options:
  --project-id     项目 ID，默认 APIFOX_PROJECT_ID
  --module-id      纯数字模块 ID，省略时选择 DEFAULT，未知 ID 列出可用模块
  --method         HTTP 方法，默认 GET
  --path           OpenAPI 路径，必填；不带查询参数
  --site-id        多个已发布站点时选择站点 ID
  --site-url       站点或版本入口的完整 URL，用于自定义域名或其他部署
  -h, --help       显示帮助

先在所选模块的导出中查找 Method + Path，按接口 ID 核对发布目录；缺少运行链接时核对唯一候选页的模块 ID。
再按项目查已发布站点，取目录原始链接并核验目标正文及标题。
仅 status=verified 可作为交付链接。站点未发布返回 unpublished；
多个站点返回 site_selection_required；其他核验错误非零退出。
文档访问不发送 APIFOX_API_KEY；访问受限时需另行取得站点访问方式。`);
    return;
  }
  const config = readConfig({ projectId: args.projectId });
  const result = await resolveDocsLink(config, args);
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "verified") process.exitCode = 1;
}
main().catch((error) => {
  console.error(`✗ 文档链接核验失败：${error.message}`);
  process.exitCode = 1;
});
