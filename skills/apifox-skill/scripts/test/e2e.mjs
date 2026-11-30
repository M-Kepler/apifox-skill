#!/usr/bin/env node

/**
 * End-to-end test for the refactored apifox-skill.
 *
 * Tests environment configuration and Apifox API flow using a mock HTTP server.
 * Uses direct module imports instead of spawning child processes.
 */

import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert";

// Mock modules to use a temp skill root
const TMP = mkdtempSync(path.join(os.tmpdir(), "apifox-skill-e2e-"));
process.env.CLAUDE_SKILL_DIR = TMP;

const { readConfig, checkConfig, findProject } = await import("../lib/config.mjs");
const { exportProjectOpenAPI, listProjectEnvironments } = await import("../lib/apifox.mjs");
const { runRequest } = await import("../lib/request.mjs");
const { writeProjectCache, readProjectCache, readProjectIndex, hasProjectCache, listCachedProjects } = await import("../lib/cache.mjs");

function startMockServer() {
  const spec = {
    openapi: "3.0.0",
    info: { title: "Orders API", version: "1.0.0" },
    paths: {
      "/users": {
        get: {
          operationId: "listUsers",
          summary: "List users",
          parameters: [{ name: "X-Api-Key", in: "header", example: "{{api-key}}" }],
          responses: { "200": { description: "OK" } },
        },
        post: { summary: "Create user", parameters: [{ name: "X-Api-Key", in: "header", example: "{{api-key}}" }], responses: { "200": { description: "OK" } } },
      },
      "/orders": {
        get: {
          operationId: "listOrders",
          summary: "List orders",
          responses: { "200": { description: "OK" } },
        },
      },
    },
  };

  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      if (req.url === "/api/v1/projects/111111/environments") {
        const address = server.address();
        res.writeHead(200, { "Content-Type": "application/json", "Connection": "close" });
        res.end(JSON.stringify({ success: true, data: [{ id: 1, name: "dev", baseUrl: `http://127.0.0.1:${address.port}`, variables: [{ name: "api-key", value: "test-secret" }] }] }));
        return;
      }
      if (req.url === "/users" && (req.method === "GET" || req.method === "POST")) {
        res.writeHead(req.headers["x-api-key"] === "test-secret" ? 200 : 401, { "Content-Type": "application/json", "Connection": "close" });
        res.end(JSON.stringify({ ok: req.headers["x-api-key"] === "test-secret" }));
        return;
      }
      if (req.url?.startsWith("/api/v1/projects/") && req.url?.endsWith("/export-openapi")) {
        res.writeHead(200, { "Content-Type": "application/json", "Connection": "close" });
        res.end(JSON.stringify(spec));
        return;
      }
      res.writeHead(404, { "Connection": "close" });
      res.end("not found");
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

try {
  // Missing environment variables are reported without exposing credentials.
  {
    delete process.env.APIFOX_API_KEY;
    delete process.env.APIFOX_EBOOK_PROJECT_ID;
    const r = checkConfig();
    assert(!r.ok);
    assert.match(r.error, /APIFOX_API_KEY/);
  }

  // The configured ebook project is selected by default or by ID.
  {
    process.env.APIFOX_API_KEY = "afpp_private_token";
    process.env.APIFOX_EBOOK_PROJECT_ID = "111111";
    process.env.APIFOX_API_BASE_URL = "http://127.0.0.1:8080";
    const cfg = readConfig();
    assert.strictEqual(cfg.token, "afpp_private_token");
    assert.strictEqual(cfg.baseUrl, "http://127.0.0.1:8080");
    assert.deepStrictEqual(findProject(cfg, "111111"), { id: "111111", name: "project-111111" });
    assert.deepStrictEqual(findProject(cfg, ""), cfg.projects[0]);
    assert.throws(() => findProject(cfg, "222222"), /未找到项目/);
  }

  // Invalid environment values fail before any network request.
  {
    process.env.APIFOX_API_KEY = "bad-token";
    assert.throws(readConfig, /APIFOX_API_KEY 格式无效/);
    process.env.APIFOX_API_KEY = "afpp_private_token";
    process.env.APIFOX_EBOOK_PROJECT_ID = "abc";
    assert.throws(readConfig, /APIFOX_EBOOK_PROJECT_ID 必须是纯数字/);
    process.env.APIFOX_EBOOK_PROJECT_ID = "111111";
    process.env.APIFOX_API_BASE_URL = "file:///tmp/apifox";
    assert.throws(readConfig, /APIFOX_API_BASE_URL/);
    delete process.env.APIFOX_API_BASE_URL;
    assert.strictEqual(readConfig().baseUrl, "https://api.apifox.com");
  }

  // 6. fetch project via mock Apifox API
  const { server, url } = await startMockServer();
  try {
    process.env.APIFOX_API_BASE_URL = url;
    const spec = await exportProjectOpenAPI({ projectId: "111111", token: "afs-test-token-123" });
    assert.strictEqual(spec.info.title, "Orders API");

    const environments = await listProjectEnvironments({ projectId: "111111", token: "afs-test-token-123" });
    const result = await runRequest({ spec, environments, environmentName: "dev", method: "GET", path: "/users" });
    assert.strictEqual(result.status, 200);
    assert.deepStrictEqual(result.data, { ok: true });
    await assert.rejects(() => runRequest({ spec, environments, environmentName: "dev", method: "GET", path: "/missing" }), /文档中不存在/);
    await assert.rejects(() => runRequest({ spec, environments: [{ ...environments[0], variables: [] }], environmentName: "dev", method: "GET", path: "/users" }), /环境变量未配置/);
    await assert.rejects(() => runRequest({ spec, environments, environmentName: "dev", method: "POST", path: "/users" }), /--allow-write/);
    const posted = await runRequest({ spec, environments, environmentName: "dev", method: "POST", path: "/users", body: "{}", allowWrite: true });
    assert.strictEqual(posted.status, 200);

    const { metadata } = writeProjectCache("111111", spec);
    assert.strictEqual(metadata.title, "Orders API");
    assert.strictEqual(metadata.pathCount, 2);
  } finally {
    server.close();
    delete process.env.APIFOX_API_BASE_URL;
  }

  // 6. read cached project
  {
    assert(hasProjectCache("111111"));
    const cached = readProjectCache("111111");
    assert.strictEqual(cached.info.title, "Orders API");
    assert(cached.paths["/users"]);
  }

  // 7. read index
  {
    const index = readProjectIndex("111111");
    assert.strictEqual(index.title, "Orders API");
    assert(index.paths.some((p) => p.path === "/users"));
    assert(index.schemas.length === 0);
  }

  // 8. list cached projects
  {
    const ids = listCachedProjects();
    assert.deepStrictEqual(ids, ["111111"]);
  }

  console.log("✅ End-to-end verification passed!");
} catch (e) {
  console.error("❌ End-to-end verification failed:");
  console.error(e.message);
  process.exitCode = 1;
} finally {
  rmSync(TMP, { recursive: true, force: true });
  delete process.env.APIFOX_API_KEY;
  delete process.env.APIFOX_EBOOK_PROJECT_ID;
  delete process.env.APIFOX_API_BASE_URL;
}
