#!/usr/bin/env node

/** 检查 Apifox 环境变量，不输出令牌。 */
import { checkConfig } from "./lib/config.mjs";

if (process.argv.includes("-h") || process.argv.includes("--help")) {
  console.log("Usage: node read-config.mjs\n检查 APIFOX_API_KEY、APIFOX_PROJECT_ID 和可选的 APIFOX_API_BASE_URL");
  process.exit(0);
}

const result = checkConfig();
if (!result.ok) {
  console.log(JSON.stringify({
    status: "not_ready",
    error: result.error,
    nextStep: "设置 APIFOX_API_KEY、APIFOX_PROJECT_ID 和可选的 APIFOX_API_BASE_URL",
  }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({
    status: "ready",
    baseUrl: result.config.baseUrl,
    projectId: result.config.projectId,
  }, null, 2));
}
