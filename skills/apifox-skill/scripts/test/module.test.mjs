import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  listModules,
  exportProjectOpenAPI,
  pickModule,
} from "../lib/apifox.mjs";

const token = "afs-module-test-secret";

// 用本地服务器模拟模块列表、导出、环境和业务接口，只记录请求不访问真实项目。
async function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "apifox-module-test-"));
  const calls = { modules: 0, exports: [], requests: [] };
  const spec = {
    openapi: "3.0.3",
    info: { title: "默认模块", version: "1" },
    paths: { "/items": { parameters: [], get: {}, post: {} } },
  };
  const env = { id: 12, name: "local", baseUrl: "", variables: [] };
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/projects/123") {
      res.end(
        JSON.stringify({ success: true, data: { id: 123, name: "示例" } }),
      );
      return;
    }
    if (req.url === "/api/v1/projects/123/modules") {
      calls.modules++;
      res.end(
        JSON.stringify({
          success: true,
          data: [
            { id: 300368, name: "默认模块", type: "DEFAULT" },
            { id: 300416, name: "云端字体接口对接", type: "MODULE" },
          ],
        }),
      );
      return;
    }
    if (req.url.endsWith("/export-openapi")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      calls.exports.push(JSON.parse(body || "{}"));
      res.end(JSON.stringify(spec));
      return;
    }
    if (req.url.endsWith("/environments")) {
      res.end(JSON.stringify({ success: true, data: [env] }));
      return;
    }
    calls.requests.push({ method: req.method, url: req.url });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  env.baseUrl = baseUrl;
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  function run(script, args) {
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [path.resolve(scriptDir, "..", script), ...args],
        {
          env: {
            ...process.env,
            CLAUDE_SKILL_DIR: dir,
            APIFOX_API_KEY: token,
            APIFOX_API_BASE_URL: baseUrl,
            APIFOX_PROJECT_ID: "123",
          },
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
  }
  return { baseUrl, calls, dir, run, env };
}

test("仅传 moduleId 时导出请求携带该字段，模块列表可定位默认模块", async (t) => {
  const { baseUrl, calls } = await fixture(t);
  const spec = await exportProjectOpenAPI({ projectId: "123", token, baseUrl });
  assert.equal(spec.info.title, "默认模块");
  assert.deepEqual(calls.exports.at(-1), { scope: { type: "ALL" } });

  await exportProjectOpenAPI({
    projectId: "123",
    token,
    baseUrl,
    moduleId: "300416",
  });
  assert.deepEqual(calls.exports.at(-1), {
    scope: { type: "ALL" },
    moduleId: 300416,
  });
  await assert.rejects(
    () =>
      exportProjectOpenAPI({
        projectId: "123",
        token,
        baseUrl,
        moduleId: "abc",
      }),
    /模块 ID 必须是纯数字/,
  );
  assert.equal(calls.exports.length, 2);

  const modules = await listModules({ projectId: "123", token, baseUrl });
  assert.deepEqual(
    modules.map((m) => m.id),
    ["300368", "300416"],
  );
  assert.equal(pickModule(modules).id, "300368");
  assert.equal(pickModule(modules, "300416").name, "云端字体接口对接");
  assert.throws(
    () => pickModule(modules, "999"),
    /模块 999 不存在。可用模块：300368 默认模块\(DEFAULT\)、300416 云端字体接口对接\(MODULE\)/,
  );
  assert.throws(() => pickModule(modules, "abc"), /纯数字/);
  assert.throws(
    () => pickModule([]),
    /项目没有默认模块，请用 --module-id 指定/,
  );
});

test("run-request 按 --module-id 导出并在未知模块时列出可用模块", async (t) => {
  const { calls, run } = await fixture(t);
  const ok = await run("run-request.mjs", [
    "--environment=local",
    "--path=/items",
    "--module-id=300416",
  ]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).status, 200);
  assert.equal(calls.modules, 1);
  assert.deepEqual(calls.exports.at(-1), {
    scope: { type: "ALL" },
    moduleId: 300416,
  });

  // 未指定时也解析实际默认模块，保证预览、证据和导出指向同一模块。
  const defaults = await run("run-request.mjs", [
    "--environment=local",
    "--path=/items",
  ]);
  assert.equal(defaults.code, 0, defaults.stderr);
  assert.equal(calls.modules, 2);
  assert.equal(JSON.parse(defaults.stdout).moduleId, "300368");
  assert.deepEqual(calls.exports.at(-1), {
    scope: { type: "ALL" },
    moduleId: 300368,
  });

  const unknown = await run("run-request.mjs", [
    "--environment=local",
    "--path=/items",
    "--module-id=999",
  ]);
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /模块 999 不存在。可用模块：300368 默认模块/);
  assert.equal(calls.exports.length, 2);
});

test("run-suite 支持 --module-id 并在未知模块时失败", async (t) => {
  const { calls, dir, run } = await fixture(t);
  const plan = path.join(dir, "plan.json");
  writeFileSync(
    plan,
    JSON.stringify({
      steps: [{ id: "list", method: "GET", path: "/items" }],
    }),
  );

  const ok = await run("run-suite.mjs", [
    "--plan",
    plan,
    "--environment",
    "local",
    "--module-id",
    "300368",
    "--out",
    dir,
  ]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).status, "passed");
  assert.deepEqual(calls.exports.at(-1), {
    scope: { type: "ALL" },
    moduleId: 300368,
  });

  const unknown = await run("run-suite.mjs", [
    "--plan",
    plan,
    "--environment",
    "local",
    "--module-id",
    "999",
    "--out",
    dir,
  ]);
  assert.notEqual(unknown.code, 0);
  assert.match(unknown.stderr, /模块 999 不存在。可用模块：/);
  assert.equal(calls.exports.length, 1);
});

function planArgs(dir, method = "GET") {
  const file = path.join(dir, "plan.json");
  writeFileSync(
    file,
    JSON.stringify({ steps: [{ id: "check", method, path: "/items" }] }),
  );
  return ["--environment=local", "--plan", file, "--out", dir];
}

test("显式空值、空白、非数字 ID 不导出文档也不发送业务请求", async (t) => {
  const { calls, dir, run } = await fixture(t);
  for (const flag of ["--module-id=", "--module-id=  ", "--module-id=abc"]) {
    for (const [script, args] of [
      ["fetch-project", []],
      ["read-project", ["--index"]],
      ["run-request", ["--environment=local", "--path=/items"]],
      ["run-suite", planArgs(dir)],
    ]) {
      const r = await run(script + ".mjs", [...args, flag]);
      assert.equal(r.code, 1, script + r.stderr);
      assert.match(r.stderr, /模块 ID|--module-id/);
    }
  }
  assert.equal(calls.exports.length, 0);
  assert.equal(calls.requests.length, 0);
});

test("拉取分别统计路径与 HTTP 方法，错误模块正常退出", async (t) => {
  const { run } = await fixture(t);
  const fetched = await run("fetch-project.mjs", []);
  assert.equal(fetched.code, 0, fetched.stderr);
  assert.match(fetched.stdout, /路径数：1/);
  assert.match(fetched.stdout, /接口数：2/);
  const bad = await run("fetch-project.mjs", ["--module-id=999"]);
  assert.equal(bad.code, 1, bad.stderr);
  assert.match(bad.stderr, /可用模块：300368/);
  assert.doesNotMatch(bad.stderr, /Assertion failed/);
});

test("契约相同也不能跨模块复用预览，执行证据保留真实模块", async (t) => {
  const { run, calls, dir } = await fixture(t);
  const plan = planArgs(dir, "POST");
  const preview = async (...args) => {
    const result = await run("run-suite.mjs", [...plan, ...args]);
    assert.equal(result.code, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const first = await preview();
  const second = await preview("--module-id=300416");
  assert.equal(first.moduleId, "300368");
  assert.equal(second.moduleId, "300416");
  assert.notEqual(first.previewId, second.previewId);
  assert.equal(
    first.previewId,
    (await preview("--module-id=300368")).previewId,
  );
  const execute = (id) =>
    run("run-suite.mjs", [
      ...plan,
      "--module-id=300416",
      "--allow-write",
      "--preview-id",
      id,
    ]);
  const rejected = await execute(first.previewId);
  assert.equal(rejected.code, 1);
  assert.match(rejected.stderr, /matching preview/);
  assert.equal(calls.requests.length, 0);
  const result = await execute(second.previewId);
  assert.equal(result.code, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.moduleId, "300416");
  assert.equal(
    JSON.parse(readFileSync(output.evidenceFile, "utf8")).moduleId,
    "300416",
  );
  assert.equal(calls.requests.length, 1);
});

test("不同模块地址需明确选择，变更服务需重新预览", async (t) => {
  const { env, baseUrl, calls, run, dir } = await fixture(t);
  env.baseUrls = { default: baseUrl, 300416: baseUrl + "/font" };
  const args = ["--module-id=300416", "--environment=local", "--path=/items"];
  const plan = [...planArgs(dir, "POST"), "--module-id=300416"];
  for (const [script, flags] of [
    ["run-request.mjs", args],
    ["run-suite.mjs", plan],
  ]) {
    const blocked = await run(script, flags);
    assert.equal(blocked.code, 1);
    assert.match(blocked.stderr, /--server-id/);
    const invalid = await run(script, [...flags, "--server-id=999"]);
    assert.equal(invalid.code, 1);
  }
  assert.equal(calls.requests.length, 0);
  const single = await run("run-request.mjs", [...args, "--server-id=300416"]);
  assert.equal(single.code, 0, single.stderr);
  assert.equal(calls.requests[0].url, "/font/items");
  const p = await run("run-suite.mjs", [...plan, "--server-id=default"]);
  assert.equal(p.code, 0, p.stderr);
  const { previewId, serverId } = JSON.parse(p.stdout);
  assert.equal(serverId, "default");
  const changed = await run("run-suite.mjs", [
    ...plan,
    "--server-id=300416",
    "--allow-write",
    "--preview-id",
    previewId,
  ]);
  assert.equal(changed.code, 1);
  assert.match(changed.stderr, /matching preview/);
  assert.equal(calls.requests.length, 1);
  const suite = await run("run-suite.mjs", [
    ...planArgs(dir),
    "--module-id=300416",
    "--server-id=300416",
  ]);
  assert.equal(suite.code, 0, suite.stderr);
  assert.equal(calls.requests[1].url, "/font/items");
  assert.equal(JSON.parse(suite.stdout).serverId, "300416");
  env.baseUrls["300416"] = "";
  assert.equal(
    (await run("run-request.mjs", [...args, "--server-id=300416"])).code,
    1,
  );
  assert.equal(calls.requests.length, 2);
  const fallback = await run("run-request.mjs", args);
  assert.equal(fallback.code, 0, fallback.stderr);
  assert.equal(JSON.parse(fallback.stdout).serverId, "default");
  assert.equal(calls.requests[2].url, "/items");
  env.baseUrls["300416"] = baseUrl + "/font";
  env.baseUrls.default = env.baseUrl = "";
  const scoped = await run("run-request.mjs", args);
  assert.equal(scoped.code, 0, scoped.stderr);
  assert.equal(JSON.parse(scoped.stdout).serverId, "300416");
  assert.equal(calls.requests[3].url, "/font/items");
});
