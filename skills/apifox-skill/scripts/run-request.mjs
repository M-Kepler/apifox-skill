#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { readConfig, findProject } from "./lib/config.mjs";
import { exportProjectOpenAPI, listProjectEnvironments } from "./lib/apifox.mjs";
import { runRequest } from "./lib/request.mjs";

function parseArgs(argv) {
  const out = { project: "", environment: "", method: "GET", path: "", pathParams: [], query: [], bodyFile: "", allowWrite: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    if (flag === "--allow-write") { out.allowWrite = true; continue; }
    if (flag === "--help" || flag === "-h") { out.help = true; continue; }
    const key = { "--project-id": "project", "--project-name": "project", "--environment": "environment", "--method": "method", "--path": "path", "--body-file": "bodyFile", "--path-param": "pathParams", "--query": "query" }[flag];
    if (!key) throw new Error(`未知参数：${flag}`);
    const value = inline ?? argv[++i];
    if (!value || (inline === undefined && value.startsWith("--"))) throw new Error(`${flag} 缺少值`);
    if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = value;
  }
  return out;
}

function help() {
  console.log(`按 Apifox 环境调用已定义的接口（每次实时读取接口文档和环境）。

Usage:
  node run-request.mjs --project-id=345162 --environment="Jason.Huang 开发环境" --method=GET --path=/ugreen/v1/ebook/fonts

Options:
  --project-id/--project-name  已配置项目；默认使用第一个项目
  --environment               环境名称或 ID，必填
  --method                    HTTP 方法，默认 GET
  --path                      OpenAPI 中的路径，必填
  --path-param=name=value     路径参数，可重复
  --query=name=value          查询参数，可重复
  --body-file=<file>          JSON 请求体文件
  --allow-write               显式允许 POST/PUT/PATCH/DELETE
  --help                      显示帮助

Apifox 私有化部署可在 config.json 中设置 baseUrl，或用 APIFOX_API_BASE_URL 覆盖。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { help(); return; }
  if (!args.environment || !args.path) throw new Error("必须提供 --environment 和 --path");
  const config = readConfig();
  const project = findProject(config, args.project);
  const baseUrl = process.env.APIFOX_API_BASE_URL || config.baseUrl;
  const [spec, environments] = await Promise.all([
    exportProjectOpenAPI({ projectId: project.id, token: config.token, baseUrl }),
    listProjectEnvironments({ projectId: project.id, token: config.token, baseUrl }),
  ]);
  const body = args.bodyFile ? readFileSync(args.bodyFile, "utf8") : undefined;
  if (body !== undefined) {
    try { JSON.parse(body); } catch { throw new Error("--body-file 必须包含有效 JSON"); }
  }
  const result = await runRequest({ spec, environments, environmentName: args.environment, method: args.method, path: args.path, pathParams: args.pathParams, query: args.query, body, allowWrite: args.allowWrite });
  console.log(JSON.stringify(result, null, 2));
  if (result.status >= 400) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`✗ 请求失败：${error.message}`);
  process.exitCode = 1;
});
