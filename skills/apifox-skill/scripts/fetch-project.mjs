#!/usr/bin/env node

/**
 * Fetch Apifox project API docs and cache them locally.
 *
 * Usage:
 *   node fetch-project.mjs --project-id=123456
 *   node fetch-project.mjs --project-id=345162 --module-id=300416
 *   node fetch-project.mjs --project-id=123456 --refresh
 *   node fetch-project.mjs --project-id=123456 --modules
 *
 * Reads connection settings from environment variables.
 */

import { readConfig } from "./lib/config.mjs";
import {
  exportProjectOpenAPI,
  formatModules,
  getProject,
  listModules,
  resolveProjectModule,
} from "./lib/apifox.mjs";
import {
  removeModuleCache,
  writeModules,
  writeProjectCache,
} from "./lib/cache.mjs";

function parseArgs(argv) {
  const out = {
    projectId: "",
    refresh: false,
    modules: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--project-id") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) throw new Error("--project-id 缺少值");
      out.projectId = v;
    } else if (a.startsWith("--project-id=")) out.projectId = a.slice(13);
    else if (a === "--module-id") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) throw new Error("--module-id 缺少值");
      out.moduleId = v;
    } else if (a.startsWith("--module-id=")) out.moduleId = a.slice(12);
    else if (a === "--modules") out.modules = true;
    else if (a === "--refresh") out.refresh = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

function printHelp() {
  console.log(`Fetch Apifox project API docs and cache locally.

Usage:
  node fetch-project.mjs --project-id=123456
  node fetch-project.mjs --project-id=345162 --module-id=300416 --refresh
  node fetch-project.mjs --project-id=123456 --modules

Options:
  --project-id=<id>     Apifox project id (pure digits)
  默认项目 ID 来自 APIFOX_PROJECT_ID；令牌来自 APIFOX_API_KEY
  --module-id=<id>      纯数字 ID，不可为空；省略时拉取默认模块（type=DEFAULT）
  --modules             实时列出模块后退出，不写缓存；与 --module-id 互斥
  --refresh             导出前删除所选模块的缓存，导出失败时不恢复
  -h, --help            Show this help

每次拉取文档都会联网。缓存位于 data/cache/projects/<项目>/modules/<模块>/，
模块清单写入 data/cache/projects/<项目>/modules.json。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const cfg = readConfig({ projectId: args.projectId });
  const project = { id: cfg.projectId };
  const conn = {
    projectId: project.id,
    token: cfg.token,
    baseUrl: cfg.baseUrl,
  };

  if (args.modules) {
    if (args.moduleId !== undefined) throw new Error("--modules 与 --module-id 不能同时使用");
    const modules = await listModules(conn);
    console.log(JSON.stringify(modules, null, 2));
    return;
  }

  console.log(`正在读取项目 ${project.id} 的模块...`);
  const { module, modules } = await resolveProjectModule({
    ...conn,
    moduleId: args.moduleId,
  });

  if (args.refresh) removeModuleCache(project.id, module.id);

  console.log(
    `正在拉取项目 ${project.id} 模块「${module.name || "未命名"}」(${module.id}) 的接口文档...`,
  );
  const spec = await exportProjectOpenAPI({ ...conn, moduleId: module.id });

  // 项目详情才是可信的项目身份；info.title 是模块名。
  // 名称只用于展示，取不到时降级并告警，不影响已完成的文档缓存。
  let projectName = "";
  try {
    const detail = await getProject(conn);
    projectName = detail.name;
  } catch (error) {
    console.error(
      `⚠️ 未能读取项目名称：${error.message}；缓存仍可用，项目名留空`,
    );
  }

  const { original, index, metadata } = writeProjectCache(
    project.id,
    module.id,
    spec,
    { projectName, moduleName: module.name },
  );
  writeModules(project.id, modules);

  console.log("✅ 拉取完成");
  console.log(`  项目：${metadata.projectName || "(未取到)"} (${metadata.projectId})`);
  console.log(
    `  模块：${metadata.moduleName || module.name || "(未命名)"} (${metadata.moduleId})`,
  );
  console.log(`  版本：${metadata.version || "(无)"}`);
  console.log(`  路径数：${metadata.pathCount}`);
  console.log(`  接口数：${metadata.operationCount}`);
  if (modules.length > 1) {
    console.log(`  可用模块：${formatModules(modules)}`);
  }
  console.log(`  缓存文件：`);
  console.log(`    - ${original}`);
  console.log(`    - ${index}`);
}

main().catch((e) => {
  console.error(`✗ 拉取失败：${e.message}`);
  process.exitCode = 1;
});
