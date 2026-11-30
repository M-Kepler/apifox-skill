#!/usr/bin/env node

/**
 * Apifox skill config reader.
 *
 * Reads and validates process environment variables, then prints a JSON
 * summary suitable for SKILL.md consumption.
 *
 * Output: single JSON object on stdout.
 * Exit 0 = ready, 1 = not ready.
 */

import { checkConfig } from "./lib/config.mjs";

if (process.argv.includes("-h") || process.argv.includes("--help")) {
  console.log("Usage: node read-config.mjs\nCheck APIFOX_API_KEY, APIFOX_EBOOK_PROJECT_ID and optional APIFOX_API_BASE_URL without printing the key.");
  process.exit(0);
}

const result = checkConfig();

if (!result.ok) {
  console.log(JSON.stringify({
    status: "not_ready",
    error: result.error,
    nextStep: "设置 APIFOX_API_KEY、APIFOX_EBOOK_PROJECT_ID 和可选的 APIFOX_API_BASE_URL。",
  }, null, 2));
  process.exit(1);
}

console.log(JSON.stringify({
  status: "ready",
  baseUrl: result.config.baseUrl,
  projectCount: result.config.projects.length,
  projects: result.config.projects,
}, null, 2));
process.exit(0);
