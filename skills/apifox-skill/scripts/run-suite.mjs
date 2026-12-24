#!/usr/bin/env node

import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig, SKILL_ROOT } from "./lib/config.mjs";
import {
  exportProjectOpenAPI,
  listProjectEnvironments,
  resolveProjectModule,
} from "./lib/apifox.mjs";
import { runSuite } from "./lib/suite.mjs";

// 参数不接收请求正文或令牌，避免进入命令历史。
const help = [
  "node scripts/run-suite.mjs --plan plan.json --environment dev [--project-id 123] [--module-id ID] [--server-id ID] [--out DIR]",
  "  --plan          按序执行的 JSON 计划，格式见 docs/api-testing.md",
  "  --environment   唯一环境名称或 ID",
  "  --project-id    默认读取 APIFOX_PROJECT_ID",
  "  --module-id     纯数字 ID，不可为空；省略时使用默认模块，未知 ID 会列出可用模块",
  "  --server-id     地址冲突时指定 default 或当前模块 ID，仅使用所选环境已配置的地址",
  "  --out           证据父目录，默认使用技能目录下 .output",
  "  --preview       读取模块清单、所选模块文档和环境，仅预检计划，不发送业务请求，不生成执行证据",
  "  --allow-write   仅限含写请求的计划。确认后与 --preview-id 同用，不能带 --preview",
  "  --preview-id    必须与当前项目、模块、环境、服务、契约和计划匹配",
  "  -h, --help      显示帮助",
  "每份计划使用一个模块和一个服务，预览及执行结果均返回 moduleId 和 serverId。",
  "只读计划默认执行，含写请求默认整批预览。preview 和 passed 退出码为 0。",
  "failed 和 blocked 退出码为 1，仍返回 evidenceFile。预检错误也返回 1，但无测试报告。",
].join("\n");

// 预检错误不回显本地请求、未经处理的响应或进程环境。
async function main() {
  let args;
  try {
    args = parseArgs({
      options: {
        help: { type: "boolean", short: "h" },
        plan: { type: "string" },
        environment: { type: "string" },
        "project-id": { type: "string" },
        "module-id": { type: "string" },
        "server-id": { type: "string" },
        out: { type: "string" },
        preview: { type: "boolean" },
        "allow-write": { type: "boolean" },
        "preview-id": { type: "string" },
      },
    }).values;
  } catch {
    throw new Error("Invalid arguments, use --help");
  }
  if (args.help) {
    console.log(help);
    return;
  }
  if (!args.plan || !args.environment)
    throw new Error("--plan and --environment are required");
  if (
    Boolean(args["allow-write"]) !== Boolean(args["preview-id"]) ||
    (args.preview && args["allow-write"])
  )
    throw new Error(
      "Expected --allow-write and --preview-id together without --preview",
    );
  let plan;
  try {
    plan = JSON.parse(
      readFileSync(args.plan, "utf8").replace(/^\uFEFF/, ""),
      (_, value) => {
        // 超过精度范围的资源 ID 必须由计划以字符串提供，防止误写相邻记录。
        if (
          typeof value === "number" &&
          (!Number.isFinite(value) ||
            (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
          throw new Error("Unsafe numeric value");
        return value;
      },
    );
  } catch {
    throw new Error(
      "Cannot read JSON plan, check syntax and use strings for large IDs",
    );
  }
  const config = readConfig({ projectId: args["project-id"] });
  const { module } = await resolveProjectModule({
    ...config,
    moduleId: args["module-id"],
  });
  const [spec, environments] = await Promise.all([
    exportProjectOpenAPI({ ...config, moduleId: module.id }),
    listProjectEnvironments(config),
  ]).catch(() => {
    throw new Error("Could not load project or environments");
  });
  const result = await runSuite({
    plan,
    config,
    moduleId: module.id,
    serverId: args["server-id"],
    spec,
    environments,
    environmentName: args.environment,
    allowWrite: args["allow-write"],
    preview: args.preview,
    previewId: args["preview-id"],
    out: args.out ?? join(SKILL_ROOT, ".output"),
  });
  console.log(JSON.stringify(result, null, 2));
  if (!["passed", "preview"].includes(result.status)) process.exitCode = 1;
}

main().catch((error) => {
  console.error("Suite failed: " + error.message);
  process.exitCode = 1;
});
