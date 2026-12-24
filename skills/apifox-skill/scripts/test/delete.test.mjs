import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const baseline = {
  openapi: "3.0.1",
  info: { title: "Test", version: "1" },
  paths: {
    "/old": {
      post: { summary: "Old", responses: { 200: { description: "OK" } } },
      get: { summary: "Keep", responses: { 200: { description: "OK" } } },
    },
    "/other": { get: { responses: { 200: { description: "OK" } } } },
  },
  components: { schemas: { Book: { type: "string" } } },
};

async function fixture(run, mode = "normal") {
  const workDir = mkdtempSync(path.join(tmpdir(), "apifox-delete-test-"));
  const state = {
    spec: structuredClone(baseline),
    detail: {
      id: 456,
      projectId: 123,
      moduleId: 300368,
      method: "post",
      path: "/old",
      folderId: 9,
    },
    gets: 0,
    deletes: 0,
    exports: 0,
    exportModules: [],
    unexpected: 0,
  };
  if (["single", "emptyPath"].includes(mode))
    delete state.spec.paths["/old"].get;
  if (mode === "missing") delete state.spec.paths["/old"].post;
  if (mode === "redaction") state.detail.description = "afs-test-secret";
  if (mode === "identity") state.detail.path = "/unexpected";
  if (mode === "wrongModule") state.detail.moduleId = 42;
  if (mode === "missingModule") delete state.detail.moduleId;
  if (mode === "samePath")
    state.spec.paths["/old"].post["x-run-in-apifox"] =
      "http://example/web/project/123/apis/api-457-run";
  if (mode === "project") state.detail.projectId = 999;
  if (mode === "id") state.detail.id = 999;
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/projects/123/modules") {
      res.end(JSON.stringify({ success: true, data: [
        { id: 42, name: "Other", type: "MODULE" },
        { id: 300368, name: "Default", type: "DEFAULT" },
      ] }));
      return;
    }
    if (req.url === "/api/v1/projects/123/export-openapi") {
      let body = "";
      for await (const chunk of req) body += chunk;
      state.exportModules.push(JSON.parse(body).moduleId);
      state.exports++;
      if (mode === "projectConcurrent" && state.exports === 2)
        state.spec.info.title = "Changed";
      if (mode === "readbackError" && state.deletes) {
        res.writeHead(503);
        res.end("{}");
        return;
      }
      res.end(JSON.stringify(state.spec));
      return;
    }
    if (req.url === "/api/v1/projects/123/http-apis/456") {
      assert.equal(req.headers["x-apifox-api-version"], "2024-03-28");
      assert.equal(req.headers["x-project-id"], "123");
      assert.equal(req.headers.authorization, "Bearer afs-test-secret");
      if (req.method === "GET") {
        state.gets++;
        if (mode === "moved" && state.gets === 2) state.detail.moduleId = 42;
        if (mode === "concurrent" && state.gets === 2)
          state.detail.summary = "Changed";
        if (mode === "getFailure") {
          res.end(JSON.stringify({ success: false }));
          return;
        }
        if (mode === "getRedirect") {
          res.writeHead(302, { Location: "/redirected" });
          res.end();
          return;
        }
        if (mode === "getHTTP") {
          res.writeHead(403);
          res.end("{}");
          return;
        }
        if (mode === "getInvalid") {
          res.end("not-json");
          return;
        }
        if (mode === "getHTML") {
          res.setHeader("Content-Type", "text/html");
          res.end("<html>help</html>");
          return;
        }
        if (mode === "missingData") {
          res.end(JSON.stringify({ success: true }));
          return;
        }
        res.end(JSON.stringify({ success: true, data: state.detail }));
        return;
      }
      if (req.method === "DELETE") {
        state.deletes++;
        if (mode === "redirect") {
          res.writeHead(302, { Location: "/redirected" });
          res.end();
          return;
        }
        if (mode === "http") {
          res.writeHead(403);
          res.end('{"secret":"afs-test-secret"}');
          return;
        }
        if (mode === "html") {
          res.setHeader("Content-Type", "text/html");
          res.end("<html>afs-test-secret</html>");
          return;
        }
        if (mode !== "notDeleted") {
          delete state.spec.paths["/old"].post;
          if (
            mode !== "emptyPath" &&
            !Object.keys(state.spec.paths["/old"]).length
          )
            delete state.spec.paths["/old"];
        }
        if (mode === "unrelated")
          state.spec.components.schemas.Book.type = "number";
        if (mode === "otherMethod") delete state.spec.paths["/old"].get;
        if (mode === "network") {
          req.socket.destroy();
          return;
        }
        if (mode === "invalid") {
          res.end("not-json");
          return;
        }
        res.end(
          JSON.stringify(
            mode === "missingSuccess"
              ? {}
              : {
                  success: mode !== "failure",
                  data:
                    mode === "redaction" ? { token: "afs-test-secret" } : {},
                },
          ),
        );
        return;
      }
    }
    state.unexpected++;
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const options = {
    projectId: "123",
    endpointId: "456",
    expectedMethod: "POST",
    expectedPath: "/old",
    token: "afs-test-secret",
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    workDir,
  };
  try {
    await run(options, state);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(workDir, { recursive: true, force: true });
  }
}
async function remove(options) {
  const mod = await import("../lib/delete.mjs");
  return mod.deleteProjectEndpoint(options);
}

test("preview backs up full endpoint and project without deleting", () =>
  fixture(async (options, state) => {
    const result = await remove(options);
    assert.equal(result.status, "preview");
    const html = readFileSync(result.previewFile, "utf8");
    assert.match(html, /POST \/old/);
    assert.match(html, /删除接口定义/);
    assert.doesNotMatch(html, /Keep|\/other|afs-test-secret/);
    assert.match(result.previewId, /^[a-f0-9]{64}$/);
    assert.equal(state.deletes, 0);
    assert.equal(state.gets, 1);
    const full = JSON.parse(
      readFileSync(path.join(result.workDir, "endpoint-before.json")),
    );
    assert.deepEqual(full.data, state.detail);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(result.workDir, "before.json"))),
      baseline,
    );
    if (process.platform === "win32") {
      const system32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
      const acl = execFileSync(path.join(system32, "icacls.exe"), [result.workDir], { encoding: "utf8" });
      const user = execFileSync(path.join(system32, "whoami.exe"), { encoding: "utf8" }).trim();
      assert.match(acl.toLowerCase(), new RegExp(`${user.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\(oi\\)\\(ci\\)\\(f\\)`));
      assert.doesNotMatch(acl, /:\(I\)/);
      assert.equal((acl.match(/:\(/g) ?? []).length, 1);
    } else {
      assert.equal(statSync(result.workDir).mode & 0o777, 0o700);
      assert.equal(
        statSync(path.join(result.workDir, "endpoint-before.json")).mode & 0o777,
        0o600,
      );
    }
  }));
// 同路径的其它方法不参与删除，详情变动使之前的确认失效。
test("deletion checks the exact preview even when the last method disappears", () =>
  fixture(async (options, state) => {
    const { previewId, previewFile } = await remove(options);
    assert.match(readFileSync(previewFile, "utf8"), /POST \/old/);
    state.detail.folderId++;
    const write = { ...options, allowWrite: true, previewId };
    await assert.rejects(remove(write), /重新预览/);
    assert.equal(state.deletes, 0);
    state.detail.folderId--;
    assert.equal((await remove(write)).status, "verified");
    assert.equal(state.deletes, 1);
  }, "single"));
for (const mode of ["normal", "single", "emptyPath"]) {
  test(`authorized deletion verifies only target operation removed: ${mode}`, () =>
    fixture(async (options, state) => {
      const result = await remove({ ...options, allowWrite: true });
      assert.equal(result.status, "verified");
      assert.equal(state.deletes, 1);
      assert.equal(state.gets, 2);
      assert.equal(state.exports, 3);
      assert.equal(state.unexpected, 0);
      assert.equal(state.spec.paths["/old"]?.post, undefined);
      if (mode === "normal")
        assert.deepEqual(
          state.spec.paths["/old"].get,
          baseline.paths["/old"].get,
        );
      assert(
        readFileSync(path.join(result.workDir, "report.json"), "utf8").includes(
          '"verified"',
        ),
      );
    }, mode));
}
for (const mode of [
  "missing",
  "identity",
  "wrongModule",
  "missingModule",
  "samePath",
  "moved",
  "project",
  "id",
  "getFailure",
  "getRedirect",
  "getHTTP",
  "getInvalid",
  "getHTML",
  "missingData",
  "concurrent",
  "projectConcurrent",
]) {
  test(`refuses unsafe deletion before write: ${mode}`, () =>
    fixture(async (options, state) => {
      await assert.rejects(
        () => remove({ ...options, allowWrite: true }),
        /失败|不符|变更|不存在|HTTP|JSON/,
      );
      assert.equal(state.deletes, 0);
      assert.equal(state.unexpected, 0);
      const dir = readdirSync(options.workDir)[0];
      assert(
        readFileSync(path.join(options.workDir, dir, "error.json"), "utf8"),
      );
    }, mode));
}
for (const mode of [
  "redirect",
  "http",
  "html",
  "invalid",
  "failure",
  "missingSuccess",
  "network",
  "unrelated",
  "otherMethod",
  "notDeleted",
  "readbackError",
]) {
  test(`retains evidence and never retries uncertain deletion: ${mode}`, () =>
    fixture(async (options, state) => {
      await assert.rejects(
        () => remove({ ...options, allowWrite: true }),
        (error) => {
          assert(!error.message.includes(options.token));
          assert.match(error.message, /证据目录/);
          return true;
        },
      );
      assert.equal(state.deletes, 1);
      assert.equal(state.unexpected, 0);
      const dir = path.join(options.workDir, readdirSync(options.workDir)[0]);
      assert(readFileSync(path.join(dir, "error.json"), "utf8"));
      assert(
        readFileSync(
          path.join(
            dir,
            mode === "readbackError" ? "readback-error.json" : "after.json",
          ),
          "utf8",
        ),
      );
      for (const file of readdirSync(dir))
        assert(
          !readFileSync(path.join(dir, file), "utf8").includes(options.token),
        );
    }, mode));
}
test("invalid IDs, method and path are rejected before requests", () =>
  fixture(async (options, state) => {
    for (const change of [
      { endpointId: "../456" },
      { projectId: "../123" },
      { expectedMethod: "" },
      { expectedMethod: "unsupported" },
      { expectedPath: "old" },
    ]) {
      await assert.rejects(() =>
        remove({ ...options, ...change, allowWrite: true }),
      );
    }
    assert.equal(state.gets + state.deletes + state.exports, 0);
  }));

function cli(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../delete-endpoint.mjs", import.meta.url)),
        ...args,
      ],
      { cwd: tmpdir(), env: { ...process.env, ...env } },
    );
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
test("CLI help works without credentials and rejects unknown flags", async () => {
  const help = await cli(["-h"], { APIFOX_API_KEY: "" });
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /--allow-write/);
  assert.match(help.stdout, /--preview-id/);
  assert.match(help.stdout, /--module-id/);
  const duplicate = await cli(["--module-id=42", "--module-id=300368"]);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /重复/);
  const bad = await cli(["--surprise"]);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /未知参数/);
});
for (const allowWrite of [false, true]) {
  test(`CLI reads credentials from env and requires explicit write flag: ${allowWrite}`, () =>
    fixture(async (options, state) => {
      state.detail.moduleId = 42;
      const args = [
        "--module-id=42",
        "--endpoint-id=456",
        "--expected-method=post",
        "--expected-path=/old",
        `--work-dir=${options.workDir}`,
      ];
      if (allowWrite) args.push("--allow-write");
      const result = await cli(args, {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: options.token,
        APIFOX_PROJECT_ID: "123",
        APIFOX_API_BASE_URL: options.baseUrl,
      });
      assert.equal(result.code, 0, result.stderr);
      assert.equal(
        JSON.parse(result.stdout).status,
        allowWrite ? "verified" : "preview",
      );
      assert.equal(JSON.parse(result.stdout).moduleId, "42");
      assert.equal(state.deletes, allowWrite ? 1 : 0);
    }));
}

test("CLI rejects a changed deletion plan before sending DELETE", () =>
  fixture(async (options, state) => {
    const args = [
      "--endpoint-id=456", "--expected-method=post", "--expected-path=/old",
      `--work-dir=${options.workDir}`,
    ];
    const env = {
      CLAUDE_SKILL_DIR: options.workDir, APIFOX_API_KEY: options.token,
      APIFOX_PROJECT_ID: "123", APIFOX_API_BASE_URL: options.baseUrl,
    };
    const preview = JSON.parse((await cli(args, env)).stdout);
    state.detail.description = "changed";
    const result = await cli([...args, "--allow-write", `--preview-id=${preview.previewId}`], env);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /重新预览/);
    assert.equal(state.deletes, 0);
  }));

test("all saved evidence redacts reflected credentials", () =>
  fixture(async (options) => {
    const result = await remove({ ...options, allowWrite: true });
    for (const file of readdirSync(result.workDir))
      assert(
        !readFileSync(path.join(result.workDir, file), "utf8").includes(
          options.token,
        ),
      );
    assert.match(
      readFileSync(path.join(result.workDir, "endpoint-before.json"), "utf8"),
      /REDACTED/,
    );
    assert.match(
      readFileSync(path.join(result.workDir, "delete-result.json"), "utf8"),
      /REDACTED/,
    );
  }, "redaction"));

test("CLI falls back to skill .env credentials", () =>
  fixture(async (options, state) => {
    writeFileSync(
      path.join(options.workDir, ".env"),
      `APIFOX_API_KEY=${options.token}\nAPIFOX_PROJECT_ID=123\nAPIFOX_API_BASE_URL=${options.baseUrl}\n`,
    );
    const result = await cli(
      [
        "--endpoint-id=456",
        "--expected-method=post",
        "--expected-path=/old",
        `--work-dir=${options.workDir}`,
      ],
      {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: "",
        APIFOX_PROJECT_ID: "",
        APIFOX_API_BASE_URL: "",
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "preview");
    assert.equal(state.deletes, 0);
  }));

test("non-default deletion scopes all exports to the verified module", () =>
  fixture(async (options, state) => {
    state.detail.moduleId = 42;
    const target = { ...options, moduleId: "42" };
    const preview = await remove(target);
    assert.equal(preview.plan.moduleId, "42");
    assert.match(readFileSync(preview.previewFile, "utf8"), /模块 42/);
    const result = await remove({ ...target, previewId: preview.previewId, allowWrite: true });
    assert.equal(result.status, "verified");
    assert.equal(result.moduleId, "42");
    assert.equal(state.deletes, 1);
    assert.deepEqual(state.exportModules, [42, 42, 42, 42]);
  }));

test("unknown module prevents even a native lookup before deletion", () =>
  fixture(async (options, state) => {
    await assert.rejects(remove({ ...options, moduleId: "999", allowWrite: true }), /可用模块/);
    assert.equal(state.gets + state.deletes + state.exports, 0);
  }));
