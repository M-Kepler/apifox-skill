#!/usr/bin/env node

/**
 * Read cached Apifox project API docs.
 *
 * Usage:
 *   node read-project.mjs --project-id=123456
 *   node read-project.mjs --project-id=123456 --index        # only output index
 *   node read-project.mjs --project-id=123456 --path=/users  # only output one path
 *   node read-project.mjs --project-id=123456 --folder=阅读器 # only output one folder
 *   node read-project.mjs --project-id=345162 --module-id=300416
 *   node read-project.mjs --project-id=123456 --modules
 */

import { formatModules, parseModuleId } from "./lib/apifox.mjs";
import { projectId } from "./lib/config.mjs";
import {
  buildIndex,
  hasProjectDir,
  readModules,
  readProjectCache,
  readProjectIndex,
  resolveCachedModule,
} from "./lib/cache.mjs";
import { filterSpecPaths } from "./lib/filter.mjs";

function parseArgs(argv) {
  const out = {
    projectId: "",
    index: false,
    path: "",
    folders: [],
    tags: [],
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
    else if (a === "--path") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) throw new Error("--path 缺少值");
      out.path = v;
    } else if (a.startsWith("--path=")) out.path = a.slice(7);
    else if (a === "--folder" || a === "--tag") {
      const v = argv[++i];
      if (!v || v.startsWith("-")) throw new Error(`${a} 缺少值`);
      if (a === "--folder") out.folders.push(v);
      else out.tags.push(v);
    } else if (a.startsWith("--folder=") || a.startsWith("--tag=")) {
      const flag = a.startsWith("--folder=") ? "--folder=" : "--tag=";
      const v = a.slice(flag.length);
      if (!v.trim()) throw new Error(`${flag.slice(0, -1)} 缺少值`);
      if (flag === "--folder=") out.folders.push(v);
      else out.tags.push(v);
    } else if (a === "--modules") out.modules = true;
    else if (a === "--index") out.index = true;
    else if (a === "-h" || a === "--help") out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

function printHelp() {
  console.log(`Read cached Apifox project API docs.

Usage:
  node read-project.mjs --project-id=123456
  node read-project.mjs --project-id=123456 --index
  node read-project.mjs --project-id=123456 --path=/users
  node read-project.mjs --project-id=345162 --folder=阅读器 --tag=字体包管理
  node read-project.mjs --project-id=345162 --module-id=300416 --index
  node read-project.mjs --project-id=123456 --modules

Options:
  --project-id=<id>     Apifox project id
  默认项目 ID 来自 APIFOX_PROJECT_ID
  --module-id=<id>      纯数字 ID，不可为空；省略时读取默认模块（type=DEFAULT）
  --modules             读取上次拉取文档时的模块清单；与 --module-id 互斥
  --index              输出路径数、HTTP 接口数、方法及模型索引，优先于 --path
  --path=<path>        Output only the specified path from the spec
  --folder=<folder>    只输出该目录及其子目录下的接口，可重复
  --tag=<tag>          只输出该标签及其子标签的接口，可重复
  -h, --help           Show this help

多个 --folder 之间、多个 --tag 之间取并集；同时指定目录和标签时取交集。
目录与标签按层级匹配：--folder=阅读器 包含 阅读器/字体管理。
筛选只裁剪所选模块的 paths，模型列表不变。无接口命中时列出可用目录与标签。
模块清单不代表每个模块都已拉取。多模块项目省略模块 ID 时，默认模块提示写入标准错误。
缓存按项目与模块存放；实时列出模块或拉取指定模块用 fetch-project.mjs。`);
}

function getPathSpec(spec, pathUrl) {
  const normalized = pathUrl.startsWith("/") ? pathUrl : `/${pathUrl}`;
  const methods = spec.paths?.[normalized];
  if (!methods) {
    throw new Error(`路径 ${normalized} 不存在于缓存中。可用路径：${Object.keys(spec.paths || {}).join(", ")}`);
  }
  return { path: normalized, methods };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }

  const moduleId = parseModuleId(args.moduleId);
  const project = { id: projectId(args.projectId || undefined) };

  if (args.modules) {
    if (moduleId !== undefined) throw new Error("--modules 与 --module-id 不能同时使用");
    console.log(JSON.stringify(readModules(project.id), null, 2));
    return;
  }

  if (!hasProjectDir(project.id)) {
    console.error(`✗ 项目 ${project.id} 的缓存不存在。请先运行：`);
    console.error(`  node scripts/fetch-project.mjs --project-id=${project.id}`);
    process.exitCode = 1;
    return;
  }

  const modules = readModules(project.id);
  const module = resolveCachedModule(project.id, moduleId, modules);
  if (moduleId === undefined && modules.length > 1)
    console.error(`仅展示默认模块 ${module.id}。可用模块：${formatModules(modules)}`);

  const hasFilter = args.folders.length > 0 || args.tags.length > 0;
  let filteredSpec = null;
  if (hasFilter) {
    const result = filterSpecPaths(
      readProjectCache(project.id, module.id),
      args,
    );
    if (result.matchedOperations === 0) {
      throw new Error(
        `没有匹配的接口（目录：${args.folders.join(", ") || "未指定"}；标签：${args.tags.join(", ") || "未指定"}）。` +
          `可用目录：${result.availableFolders.join(", ") || "(无)"}；` +
          `可用标签：${result.availableTags.join(", ") || "(无)"}`,
      );
    }
    filteredSpec = result.spec;
  }

  let output;
  if (args.index) {
    output = filteredSpec
      ? buildIndex(filteredSpec)
      : readProjectIndex(project.id, module.id);
  } else if (args.path) {
    output = getPathSpec(
      filteredSpec ?? readProjectCache(project.id, module.id),
      args.path,
    );
  } else {
    output = filteredSpec ?? readProjectCache(project.id, module.id);
  }

  console.log(JSON.stringify(output, null, 2));
}

main().catch((e) => {
  console.error(`✗ 读取失败：${e.message}`);
  process.exitCode = 1;
});
