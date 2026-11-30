#!/usr/bin/env node

/**
 * End-to-end test for the refactored apifox-skill.
 *
 * Tests config init/read + Apifox API fetch/read flow using a mock HTTP server.
 * Uses direct module imports instead of spawning child processes.
 */

import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert";

// Mock modules to use a temp skill root
const TMP = mkdtempSync(path.join(os.tmpdir(), "apifox-skill-e2e-"));
process.env.CLAUDE_SKILL_DIR = TMP;

const { writeConfig, readConfig, checkConfig, findProject } = await import("../lib/config.mjs");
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
  mkdirSync(TMP, { recursive: true });

  // 1. checkConfig before init → not_ready
  {
    const r = checkConfig();
    assert(!r.ok, "config should not be ready before init");
    assert(r.error.includes("config.json 不存在"));
  }

  // 2. writeConfig with multiple projects
  writeConfig({
    token: "afs-test-token-123",
    projects: [
      { id: "111111", name: "orders" },
      { id: "222222", name: "payments" },
    ],
  });

  // 3. readConfig after init
  {
    const cfg = readConfig();
    assert.strictEqual(cfg.token, "afs-test-token-123");
    assert.strictEqual(cfg.projects.length, 2);
    assert.deepStrictEqual(findProject(cfg, "orders"), { id: "111111", name: "orders" });
    assert.deepStrictEqual(findProject(cfg, "222222"), { id: "222222", name: "payments" });
    assert.deepStrictEqual(findProject(cfg, "ord"), { id: "111111", name: "orders" });
  }

  // 4. invalid token format rejected
  {
    let threw = false;
    try {
      writeConfig({ token: "bad-token", projects: [{ id: "333333" }] });
    } catch (e) {
      threw = true;
      assert(e.message.includes("token 格式无效"));
    }
    assert(threw, "invalid token should be rejected");
  }

  // 5. afxp_ project token accepted
  {
    const cfg = writeConfig({ token: "afxp_valid_project_token", projects: [{ id: "333333", name: "demo" }] });
    assert.strictEqual(cfg.token, "afxp_valid_project_token");
  }

  // 5b. private deployment token and base URL accepted
  {
    const cfg = writeConfig({ token: "afpp_private_token", baseUrl: "http://127.0.0.1:8080", projects: [{ id: "111111", name: "orders" }] });
    assert.strictEqual(cfg.token, "afpp_private_token");
    assert.strictEqual(readConfig().baseUrl, "http://127.0.0.1:8080");
    assert.throws(() => writeConfig({ token: "afxp_xxxxxxxxxxxxxxxxxxxx", projects: [{ id: "111111" }] }), /占位符/);
    assert.throws(() => writeConfig({ token: "afpp_private_token", baseUrl: "file:///tmp/apifox", projects: [{ id: "111111" }] }), /baseUrl/);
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

  // 9. ambiguous project name prefix is rejected
  {
    writeConfig({
      token: "afs-test-token-123",
      projects: [
        { id: "111111", name: "orders" },
        { id: "222222", name: "orders-v2" },
      ],
    });
    const cfg = readConfig();
    let threw = false;
    try {
      findProject(cfg, "ord");
    } catch (e) {
      threw = true;
      assert(e.message.includes("匹配到多个项目"));
    }
    assert(threw, "ambiguous prefix should be rejected");
  }

  console.log("✅ End-to-end verification passed!");
} catch (e) {
  console.error("❌ End-to-end verification failed:");
  console.error(e.message);
  process.exitCode = 1;
} finally {
  rmSync(TMP, { recursive: true, force: true });
}
