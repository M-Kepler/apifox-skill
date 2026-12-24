import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as client from "../lib/apifox.mjs";

const baseline = {
  openapi: "3.0.1",
  info: { title: "Demo", version: "1" },
  paths: {
    "/books": {
      get: {
        responses: {
          200: {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Book" },
              },
            },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Book: { type: "object", properties: { format: { type: "string" } } },
      Other: { type: "string" },
    },
  },
};
const source = {
  openapi: "3.0.1",
  info: { title: "Models", version: "1" },
  paths: {},
  components: {
    schemas: {
      BookFormat: { type: "string", enum: ["EPUB", "PDF"] },
      Book: {
        type: "object",
        properties: {
          format: { allOf: [{ $ref: "#/components/schemas/BookFormat" }] },
        },
      },
    },
  },
};

// 用真实 HTTP 往返验证路由、写入范围及失败后的证据留存。
async function fixture(run, mode = "normal") {
  const workDir = mkdtempSync(path.join(tmpdir(), "apifox-import-test-"));
  const state = {
    spec: structuredClone(baseline),
    imports: 0,
    exports: 0,
    exportModules: [],
    bodies: [],
    descriptionUpdates: [],
  };
  if (mode === "first") delete state.spec.components;
  if (typeof mode === "object") mode.before?.(state.spec);
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/v1/projects/123/modules") {
      res.end(
        JSON.stringify({
          success: true,
          data: [
            { id: 42, name: "Other", type: "MODULE" },
            { id: 300368, name: "Default", type: "DEFAULT" },
          ],
        }),
      );
      return;
    }
    if (req.url === "/api/v1/projects/123/common-parameters" && mode.common) {
      assert.equal(req.method, "GET");
      res.end(
        JSON.stringify({
          success: true,
          data: {
            projectId: mode.projectId ?? 123,
            parameters: { header: mode.common },
          },
        }),
      );
      return;
    }
    if (req.url.endsWith("/export-openapi")) {
      let body = "";
      for await (const chunk of req) body += chunk;
      state.exportModules.push(JSON.parse(body).moduleId);
      state.exports++;
      if (mode === "concurrent" && state.exports === 2)
        state.spec.components.schemas.Other.enum = ["changed"];
      res.end(JSON.stringify(state.spec));
      return;
    }
    // 私有部署通过接口详情更新说明，导入和原生写入分别计数。
    if (req.url === "/api/v1/projects/123/http-apis/456" && mode.multipart) {
      const op = state.spec.paths["/upload"].post;
      if (req.method === "PUT") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const patch = JSON.parse(body);
        state.descriptionUpdates.push(patch);
        op.description = patch.description;
        mode.afterDescription?.(op);
      }
      res.end(
        JSON.stringify({
          success: true,
          data: {
            id: mode.nativeId ?? 456,
            projectId: 123,
            moduleId: mode.nativeModule ?? 300368,
            method: "post",
            path: "/upload",
            description: op.description,
          },
        }),
      );
      return;
    }
    if (req.url === "/v1/projects/123/import-openapi") {
      state.imports++;
      assert.equal(req.headers["x-apifox-api-version"], "2024-03-28");
      let body = "";
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      state.bodies.push(payload);
      if (mode === "redirect") {
        res.writeHead(302, { Location: "/help" });
        res.end();
        return;
      }
      if (mode === "html") {
        res.setHeader("Content-Type", "text/html");
        res.end("<html>help</html>");
        return;
      }
      if (mode === "http") {
        res.writeHead(403);
        res.end(JSON.stringify({ secret: "afs-test-secret" }));
        return;
      }
      if (mode === "invalid") {
        res.end("not-json");
        return;
      }
      const input = JSON.parse(payload.input);
      const previous = state.spec.components?.schemas ?? {};
      const methods = new Set([
        "get",
        "post",
        "put",
        "patch",
        "delete",
        "options",
        "head",
        "trace",
      ]);
      const endpoints = Object.entries(input.paths).flatMap(([url, item]) =>
        Object.keys(item)
          .filter((method) => methods.has(method))
          .map((method) => ({ url, method })),
      );
      const endpointUpdated = endpoints.filter(({ url, method }) =>
        Object.hasOwn(state.spec.paths[url] ?? {}, method),
      ).length;
      const schemaCreated = Object.keys(input.components.schemas).filter(
        (name) => !Object.hasOwn(previous, name),
      ).length;
      if (mode !== "partial") {
        state.spec.components ??= { schemas: {} };
        Object.assign(state.spec.components.schemas, input.components.schemas);
        for (const [url, item] of Object.entries(input.paths))
          state.spec.paths[url] = { ...state.spec.paths[url], ...item };
      }
      if (mode === "unrelated")
        state.spec.components.schemas.Other.enum = ["oops"];
      if (mode === "metadata") state.spec.info.title = "oops";
      if (mode === "property")
        delete state.spec.components.schemas.Book.properties["x-apifox-folder"];
      if (mode === "data") {
        const remove = (value) => {
          if (!value || typeof value !== "object") return;
          delete value["x-apifox-folder"];
          for (const child of Object.values(value)) remove(child);
        };
        remove(state.spec.components.schemas.Book);
      }
      const counters = {
        schemaCreated,
        schemaUpdated:
          Object.keys(input.components.schemas).length - schemaCreated,
        schemaFailed: mode === "partial" ? 1 : 0,
        endpointCreated: endpoints.length - endpointUpdated,
        endpointUpdated,
        endpointFailed: 0,
      };
      if (mode === "counter") counters.schemaUpdated = 0;
      if (typeof mode === "object") mode.after?.(state.spec, input);
      if (mode === "endpointCounter") counters.endpointUpdated = 0;
      res.end(
        JSON.stringify({
          data: { counters, errors: mode === "errors" ? ["failed"] : [] },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const options = {
    projectId: "123",
    token: "afs-test-secret",
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    spec: structuredClone(source),
    workDir,
  };
  try {
    await run(options, state);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("client exposes built-in import support", () => {
  assert.equal(typeof client.importProjectOpenAPI, "function");
});

async function sync(options) {
  const mod = await import("../lib/import.mjs");
  return mod.syncProjectOpenAPI(options);
}

test("preview backs up without writing and lists indirectly affected endpoints", async () =>
  fixture(async (options, state) => {
    const result = await sync(options);
    assert.equal(state.imports, 0);
    assert.equal(result.status, "preview");
    assert.deepEqual(result.plan.schemas.created, ["BookFormat"]);
    assert.deepEqual(result.plan.schemas.updated, ["Book"]);
    assert.deepEqual(result.plan.affectedEndpoints, ["GET /books"]);
    assert(existsSync(path.join(result.workDir, "before.json")));
    assert.equal(result.previewFile, path.join(result.workDir, "preview.html"));
    const html = readFileSync(result.previewFile, "utf8");
    assert.match(html, /引用接口 · 1/);
    assert.match(html, /BookFormat/);
    assert.doesNotMatch(html, /afs-test-secret|数据模型 \/ Other/);
    assert.equal(state.exports, 1);
    assert.match(result.previewId, /^[a-f0-9]{64}$/);
    assert(!existsSync(path.join(result.workDir, "after.json")));
  }));

// 确认和执行分属两个进程，第二次导出前发生的改动也不能漏检。
test("import binds preview to the selected spec and remote baseline", () =>
  fixture(async (options, state) => {
    const { previewId } = await sync(options);
    const write = { ...options, allowWrite: true, previewId };
    await assert.rejects(
      sync({ ...write, includeEndpoints: true }),
      /重新预览/,
    );
    const spec = structuredClone(options.spec);
    spec.components.schemas.Book.description = "changed";
    await assert.rejects(sync({ ...write, spec }), /重新预览/);
    state.spec.info.version = "2";
    await assert.rejects(sync(write), /重新预览/);
    assert.equal(state.imports, 0);
    state.spec.info.version = "1";
    const report = await sync(write);
    assert.equal(report.status, "verified");
    assert.equal(state.imports, 1);
  }));

test("preview only compares selected schemas and enabled endpoints", () =>
  fixture(async (options, state) => {
    const spec = structuredClone(options.spec);
    spec.components.schemas.Skip = { title: "excluded-model" };
    spec.paths = { "/books": { post: { summary: "explicit-operation" } } };
    const input = { ...options, spec, schemaNames: ["Book"] };
    const render = async (includeEndpoints) =>
      readFileSync(
        (await sync({ ...input, includeEndpoints })).previewFile,
        "utf8",
      );
    const models = await render(false);
    assert.match(models, /BookFormat/);
    assert.doesNotMatch(models, /excluded-model|explicit-operation/);
    const both = await render(true);
    assert.match(both, /explicit-operation/);
    assert.doesNotMatch(both, /excluded-model|GET \/books/);
    assert.equal(state.imports, 0);
  }));

test("authorized schema-only import preserves endpoints and verifies refs", async () =>
  fixture(async (options, state) => {
    const result = await sync({ ...options, allowWrite: true });
    assert.equal(result.status, "verified");
    assert.equal(state.imports, 1);
    assert.equal(state.bodies[0].options.moduleId, 300368);
    assert.equal(state.bodies[0].options.deleteUnmatchedResources, false);
    assert.equal(
      state.bodies[0].options.endpointOverwriteBehavior,
      "KEEP_EXISTING",
    );
    assert.deepEqual(state.spec.paths, baseline.paths);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(result.workDir, "after.json")))
        .components.schemas.Book,
      source.components.schemas.Book,
    );
  }));

for (const mode of [
  "redirect",
  "html",
  "invalid",
  "http",
  "partial",
  "errors",
  "counter",
  "unrelated",
  "metadata",
  "concurrent",
]) {
  test(`fails visibly and retains evidence: ${mode}`, async () =>
    fixture(async (options, state) => {
      await assert.rejects(
        () => sync({ ...options, allowWrite: true }),
        (error) => {
          assert(!error.message.includes(options.token));
          return /失败|响应|统计|变更|HTTP|JSON/.test(error.message);
        },
      );
      assert.equal(state.imports, mode === "concurrent" ? 0 : 1);
      if (mode !== "concurrent") {
        const dir = (await import("node:fs"))
          .readdirSync(options.workDir)
          .find((name) => name.startsWith("import-"));
        assert(existsSync(path.join(options.workDir, dir, "after.json")));
        if (["partial", "errors"].includes(mode))
          assert(
            existsSync(path.join(options.workDir, dir, "import-result.json")),
          );
      }
    }, mode));
}

test("rejects incomplete refs and unsafe overwrite values before remote mutation", async () =>
  fixture(async (options) => {
    const invalid = structuredClone(source);
    delete invalid.components.schemas.BookFormat;
    await assert.rejects(
      () => sync({ ...options, spec: invalid, allowWrite: true }),
      /引用/,
    );
    await assert.rejects(
      () =>
        sync({ ...options, schemaBehavior: "CREATE_NEW", allowWrite: true }),
      /覆盖/,
    );
  }));

test("selecting a model imports its dependencies but excludes unrelated models", async () =>
  fixture(async (options, state) => {
    options.spec.components.schemas.Unrelated = { type: "integer" };
    const result = await sync({
      ...options,
      schemaNames: ["Book"],
      allowWrite: true,
    });
    assert.deepEqual(
      Object.keys(
        state.bodies[0].input &&
          JSON.parse(state.bodies[0].input).components.schemas,
      ).sort(),
      ["Book", "BookFormat"],
    );
    assert.equal(result.status, "verified");
  }));

test("schema-only mode ignores source endpoints; endpoint updates need an explicit flag", async () =>
  fixture(async (options, state) => {
    options.spec.paths = structuredClone(baseline.paths);
    options.spec.paths["/books"].get.summary = "Updated";
    const preview = await sync(options);
    assert.deepEqual(preview.plan.endpoints, []);
    const result = await sync({
      ...options,
      allowWrite: true,
      includeEndpoints: true,
    });
    assert.equal(result.status, "verified");
    assert.equal(state.spec.paths["/books"].get.summary, "Updated");
    assert.equal(
      state.bodies[0].options.endpointOverwriteBehavior,
      "OVERWRITE_EXISTING",
    );
  }));

test("cyclic model references do not hang or duplicate imports", async () =>
  fixture(async (options) => {
    options.spec.components.schemas.BookFormat = {
      type: "object",
      properties: { book: { $ref: "#/components/schemas/Book" } },
    };
    const result = await sync({ ...options, schemaNames: ["Book"] });
    assert.equal(result.plan.schemas.created.length, 1);
  }));

test("schema properties named enum and default still include their reference dependencies", async () =>
  fixture(async (options) => {
    options.spec.components.schemas.Book.properties = {
      enum: { $ref: "#/components/schemas/BookFormat" },
      default: { $ref: "#/components/schemas/BookFormat" },
    };
    const result = await sync({ ...options, schemaNames: ["Book"] });
    assert.deepEqual(result.plan.schemas.created, ["BookFormat"]);
  }));

test("business properties that look like Apifox metadata must survive round trip", async () =>
  fixture(async (options) => {
    options.spec.components.schemas.Book.properties["x-apifox-folder"] = {
      type: "string",
    };
    await assert.rejects(
      () => sync({ ...options, allowWrite: true }),
      /回读验证失败/,
    );
  }, "property"));

test("endpoint counts are checked when endpoint updates are enabled", async () =>
  fixture(async (options) => {
    options.spec.paths = structuredClone(baseline.paths);
    await assert.rejects(
      () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
      /统计/,
    );
  }, "endpointCounter"));

test("unsupported auth and components are rejected before any import", async () =>
  fixture(async (options, state) => {
    options.spec.security = [{ bearer: [] }];
    options.spec.components.securitySchemes = {
      bearer: { type: "http", scheme: "bearer" },
    };
    await assert.rejects(
      () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
      /不支持 security/,
    );
    assert.equal(state.imports, 0);
  }));

for (const field of ["example", "default", "enum", "const", "examples"]) {
  test(`preserves business data inside ${field}`, async () =>
    fixture(async (options) => {
      const value = { "x-apifox-folder": "business-value" };
      options.spec.components.schemas.Book[field] =
        field === "enum"
          ? [value]
          : field === "examples"
            ? { sample: { value } }
            : value;
      await assert.rejects(
        () => sync({ ...options, allowWrite: true }),
        /回读验证失败/,
      );
    }, "data"));
}

test("creating the first models in an empty project verifies successfully", async () =>
  fixture(async (options) => {
    assert.equal(
      (await sync({ ...options, allowWrite: true })).status,
      "verified",
    );
  }, "first"));

// 子进程验证帮助不依赖凭据，默认调用不会写远端。
async function cli(args, env = {}, script = "import-openapi.mjs") {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL(`../${script}`, import.meta.url)), ...args],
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

test("CLI supports help and rejects unknown flags", async () => {
  const help = await cli(["-h"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--work-dir/);
  assert.match(help.stdout, /--preview-id/);
  assert.match(help.stdout, /--module-id/);
  const duplicate = await cli(["--module-id=42", "--module-id=300368"]);
  assert.equal(duplicate.code, 1);
  assert.match(duplicate.stderr, /重复/);
  assert.notEqual(
    (await cli(["--input=a", "--open", "--allow-write"])).code,
    0,
  );
  const bad = await cli(["--surprise"]);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /未知参数/);
});

test("CLI loads explicit environment credentials without a persistent config", async () =>
  fixture(async (options, state) => {
    const input = path.join(options.workDir, "input.json");
    writeFileSync(input, JSON.stringify(source));
    const result = await cli(
      [
        "--project-id=123",
        "--module-id=42",
        `--input=${input}`,
        `--work-dir=${options.workDir}`,
      ],
      {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: options.token,
        APIFOX_PROJECT_ID: "123",
        APIFOX_API_BASE_URL: options.baseUrl,
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "preview");
    assert.equal(JSON.parse(result.stdout).moduleId, "42");
    assert(existsSync(JSON.parse(result.stdout).previewFile));
    assert.equal(state.imports, 0);
  }));

// 没有浏览器时仍须交付预览。命令行参数必须传入写前复核，不能静默忽略旧确认。
test("CLI retains HTML without a browser and rejects expired preview ids", async () =>
  fixture(async (options, state) => {
    const input = path.join(options.workDir, "input.json");
    writeFileSync(input, JSON.stringify(source));
    const args = [
      "--project-id=123",
      `--input=${input}`,
      `--work-dir=${options.workDir}`,
    ];
    const env = {
      CLAUDE_SKILL_DIR: options.workDir,
      APIFOX_API_KEY: options.token,
      APIFOX_API_BASE_URL: options.baseUrl,
      PREVIEW_BROWSER: path.join(options.workDir, "missing"),
    };
    const preview = await cli([...args, "--open", "--png"], env);
    assert.equal(preview.code, 0, preview.stderr);
    const { previewFile, previewId, previewImageError } = JSON.parse(
      preview.stdout,
    );
    assert.match(previewImageError, /HTML/);
    assert(existsSync(previewFile));
    const write = [...args, "--allow-write", `--preview-id=${previewId}`];
    state.spec.info.version = "2";
    const rejected = await cli(write, env);
    assert.notEqual(rejected.code, 0);
    assert.match(rejected.stderr, /重新预览/);
    assert.equal(state.imports, 0);
    state.spec.info.version = "1";
    const ok = await cli(write, env);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(state.imports, 1);
  }));

test("CLI falls back to the skill .env and keeps process variables first", async () =>
  fixture(async (options, state) => {
    const input = path.join(options.workDir, "input.json");
    writeFileSync(input, JSON.stringify(source));
    writeFileSync(
      path.join(options.workDir, ".env"),
      [
        "APIFOX_API_KEY=afs-file-token",
        "APIFOX_PROJECT_ID=123",
        `APIFOX_API_BASE_URL=${options.baseUrl}`,
      ].join("\n"),
    );
    const result = await cli(
      [`--input=${input}`, `--work-dir=${options.workDir}`],
      {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: options.token,
        APIFOX_PROJECT_ID: "",
        APIFOX_API_BASE_URL: "",
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "preview");
    assert.equal(state.imports, 0);
  }));

test("CLI uses environment credentials and supports authorized writes", async () =>
  fixture(async (options, state) => {
    const input = path.join(options.workDir, "input.json");
    writeFileSync(input, JSON.stringify(source));
    const result = await cli(
      [
        "--project-id=123",
        `--input=${input}`,
        "--allow-write",
        `--work-dir=${options.workDir}`,
      ],
      {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: options.token,
        APIFOX_API_BASE_URL: options.baseUrl,
      },
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, "verified");
    assert.equal(state.imports, 1);
  }));

test("fetch and config commands can start from existing environment credentials", async () =>
  fixture(async (options, state) => {
    const env = {
      CLAUDE_SKILL_DIR: options.workDir,
      APIFOX_API_KEY: options.token,
      APIFOX_API_BASE_URL: options.baseUrl,
      APIFOX_PROJECT_ID: "",
    };
    const result = await cli(
      ["--project-id=123", "--refresh"],
      env,
      "fetch-project.mjs",
    );
    assert.equal(result.code, 0, result.stderr);
    assert(
      existsSync(
        path.join(
          options.workDir,
          "data",
          "cache",
          "projects",
          "123",
          "modules",
          "300368",
          "original.json",
        ),
      ),
    );
    const cached = await cli(
      ["--project-id=123", "--index"],
      env,
      "read-project.mjs",
    );
    assert.equal(cached.code, 0, cached.stderr);
    assert.equal(JSON.parse(cached.stdout).title, "Demo");
    const config = await cli(
      [],
      { ...env, APIFOX_PROJECT_ID: "123" },
      "read-config.mjs",
    );
    assert.equal(config.code, 0, config.stderr);
    assert.equal(JSON.parse(config.stdout).status, "ready");
    assert.equal(state.imports, 0);
  }));

test("request CLI reads credentials from .env when process variables are missing", async () =>
  fixture(async (options) => {
    writeFileSync(
      path.join(options.workDir, ".env"),
      [
        `APIFOX_API_KEY=${options.token}`,
        "APIFOX_PROJECT_ID=123",
        `APIFOX_API_BASE_URL=${options.baseUrl}`,
      ].join("\n"),
    );
    const result = await cli(
      ["--environment=dev", "--path=/books"],
      {
        CLAUDE_SKILL_DIR: options.workDir,
        APIFOX_API_KEY: "",
        APIFOX_PROJECT_ID: "",
        APIFOX_API_BASE_URL: "",
      },
      "run-request.mjs",
    );
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /读取 Apifox 环境失败/);
    assert.doesNotMatch(result.stderr, /APIFOX_API_KEY|config.json/);
  }));

// 用合成数据复现私有部署的自动补字段，不能放宽其它接口或示例业务数据。
function endpointInput(options, url = "/books") {
  options.spec.paths = {
    [url]: {
      get: {
        summary: "List books",
        requestBody: {
          required: false,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: {
          200: {
            description: "OK",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["id"],
                  properties: { id: { type: "integer" } },
                },
                examples: {
                  first: {
                    value: {
                      id: 1,
                      required: false,
                      summary: "business",
                      "x-run-in-apifox": "business",
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };
}
const sharedHeader = {
  in: "header",
  name: "X-Session",
  required: false,
  schema: { type: "string" },
};
function commonHeaders(spec) {
  spec.paths["/books"].get.parameters = [structuredClone(sharedHeader)];
  spec.paths["/health"] = {
    get: {
      parameters: [structuredClone(sharedHeader)],
      responses: { 200: { description: "OK" } },
    },
  };
}
function serverDefaults(spec, url = "/books") {
  const op = spec.paths[url].get;
  op.deprecated = false;
  op.security = [];
  op["x-run-in-apifox"] = "https://example.invalid/run";
  delete op.requestBody.required;
  op.responses[200].headers = {};
  op.responses[200].content["application/json"].examples.first.summary =
    "first";
  op.parameters = [structuredClone(sharedHeader)];
  delete op.parameters[0].required;
}

for (const url of ["/books", "/tree"]) {
  test(`accepts equivalent server defaults and proven optional shared headers: ${url}`, async () =>
    fixture(
      async (options, state) => {
        endpointInput(options, url);
        const result = await sync({
          ...options,
          allowWrite: true,
          includeEndpoints: true,
        });
        assert.equal(result.status, "verified");
        assert.equal(state.imports, 1);
        assert.deepEqual(state.spec.paths["/health"].get.parameters, [
          sharedHeader,
        ]);
      },
      { before: commonHeaders, after: (spec) => serverDefaults(spec, url) },
    ));
}

const unsafeChanges = {
  "unknown optional header": (spec) => {
    spec.paths["/books"].get.parameters[0].name = "X-Unknown";
  },
  "new required header": (spec) => {
    spec.paths["/books"].get.parameters[0].required = true;
  },
  "header schema change": (spec) => {
    spec.paths["/books"].get.parameters[0].schema.type = "integer";
  },
  "new query parameter": (spec) => {
    spec.paths["/books"].get.parameters.push({
      in: "query",
      name: "limit",
      schema: { type: "integer" },
    });
  },
  "deprecated status change": (spec) => {
    spec.paths["/books"].get.deprecated = true;
  },
  "request body becomes required": (spec) => {
    spec.paths["/books"].get.requestBody.required = true;
  },
  "duplicate inherited header": (spec) => {
    spec.paths["/books"].get.parameters.push(
      structuredClone(spec.paths["/books"].get.parameters[0]),
    );
  },
  "new authentication": (spec) => {
    spec.paths["/books"].get.security = [{ bearer: [] }];
  },
  "schema required change": (spec) => {
    spec.paths["/books"].get.responses[200].content[
      "application/json"
    ].schema.required = [];
  },
  "example business change": (spec) => {
    spec.paths["/books"].get.responses[200].content[
      "application/json"
    ].examples.first.value.summary = "changed";
  },
  "example title change": (spec) => {
    spec.paths["/books"].get.responses[200].content[
      "application/json"
    ].examples.first.summary = "changed";
  },
  "non-target defaults": (spec) => {
    spec.paths["/health"].get.deprecated = false;
  },
  "non-target generated metadata": (spec) => {
    spec.paths["/health"].get["x-apifox-folder"] = "changed";
  },
};
for (const [name, mutate] of Object.entries(unsafeChanges)) {
  test(`readback still rejects ${name} without retrying import`, async () =>
    fixture(
      async (options, state) => {
        endpointInput(options);
        await assert.rejects(
          () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
          /回读验证失败/,
        );
        assert.equal(state.imports, 1);
      },
      {
        before: commonHeaders,
        after: (spec) => {
          serverDefaults(spec);
          mutate(spec);
        },
      },
    ));
}

test("does not infer project-wide headers from one endpoint", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      before: (spec) => {
        spec.paths["/books"].get.parameters = [sharedHeader];
      },
      after: (spec) => serverDefaults(spec),
    },
  ));

test("empty operation security cannot disable inherited root authentication", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      before: (spec) => {
        commonHeaders(spec);
        spec.security = [{ bearer: [] }];
      },
      after: (spec) => serverDefaults(spec),
    },
  ));

test("does not treat an endpoint-specific header as shared", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      before: (spec) => {
        commonHeaders(spec);
        delete spec.paths["/health"].get.parameters;
      },
      after: (spec) => serverDefaults(spec),
    },
  ));

test("explicit query parameters and parameter example values survive default normalization", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      options.spec.paths["/books"].get.parameters = [
        {
          in: "query",
          name: "sort",
          required: false,
          schema: { type: "string" },
          examples: { first: { value: { summary: "business" } } },
        },
      ];
      const result = await sync({
        ...options,
        allowWrite: true,
        includeEndpoints: true,
      });
      assert.equal(result.status, "verified");
    },
    {
      after: (spec) => {
        const param = spec.paths["/books"].get.parameters[0];
        delete param.required;
        param.examples.first.summary = "first";
      },
    },
  ));

for (const field of ["x-run-in-apifox", "required", "summary"]) {
  test(`normalization preserves business example field ${field}`, async () =>
    fixture(
      async (options) => {
        endpointInput(options);
        await assert.rejects(
          () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
          /回读验证失败/,
        );
      },
      {
        before: commonHeaders,
        after: (spec) => {
          serverDefaults(spec);
          delete spec.paths["/books"].get.responses[200].content[
            "application/json"
          ].examples.first.value[field];
        },
      },
    ));
}

// 路径参数也参与最终接口语义，同名 operation 参数会覆盖它。
test("inherited optional header must not override a required path-level parameter", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      before: (spec) => {
        commonHeaders(spec);
        spec.paths["/books"].parameters = [{ ...sharedHeader, required: true }];
      },
      after: (spec) => serverDefaults(spec),
    },
  ));

test("common header names may have historical per-endpoint overrides", async () =>
  fixture(
    async (options) => {
      endpointInput(options, "/tree");
      const result = await sync({
        ...options,
        allowWrite: true,
        includeEndpoints: true,
      });
      assert.equal(result.status, "verified");
    },
    {
      before: (spec) => {
        commonHeaders(spec);
        spec.paths["/admin"] = {
          get: {
            parameters: [
              {
                ...sharedHeader,
                required: true,
                schema: { type: "integer" },
                example: 1,
              },
            ],
            responses: { 200: { description: "OK" } },
          },
        };
      },
      after: (spec) => serverDefaults(spec, "/tree"),
    },
  ));

test("accepts generated response labels without ignoring same-named business fields", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      const schema =
        options.spec.paths["/books"].get.responses[200].content[
          "application/json"
        ].schema;
      schema.properties["x-apifox-name"] = { type: "string" };
      const result = await sync({
        ...options,
        allowWrite: true,
        includeEndpoints: true,
      });
      assert.equal(result.status, "verified");
    },
    {
      after: (spec) => {
        const response = spec.paths["/books"].get.responses[200];
        response["x-apifox-name"] = "Success";
        response["x-apifox-ordering"] = 0;
      },
    },
  ));

test("invalid response headers array cannot be treated as an empty map", async () =>
  fixture(
    async (options) => {
      endpointInput(options);
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      after: (spec) => {
        spec.paths["/books"].get.responses[200].headers = [];
      },
    },
  ));

// 不同历史定义也不能让同一参数身份在回读中出现两次。
test("rejects duplicate shared-header identities even when both variants are known", async () =>
  fixture(
    async (options) => {
      endpointInput(options, "/tree");
      await assert.rejects(
        () => sync({ ...options, allowWrite: true, includeEndpoints: true }),
        /回读验证失败/,
      );
    },
    {
      before: (spec) => {
        commonHeaders(spec);
        for (const url of ["/variant-a", "/variant-b"])
          spec.paths[url] = {
            get: {
              parameters: [{ ...sharedHeader, example: "alternate" }],
              responses: { 200: { description: "OK" } },
            },
          };
      },
      after: (spec) => {
        serverDefaults(spec, "/tree");
        spec.paths["/tree"].get.parameters.push({
          ...sharedHeader,
          example: "alternate",
        });
      },
    },
  ));

// 用同一份表单契约验证可完整导出的部署及已知的私有部署差异。
function multipartOptions(options) {
  const requestBody = {
    required: true,
    description: "上传请求体说明",
    content: {
      "multipart/form-data": {
        schema: {
          type: "object",
          description: "表单字段对应关系",
          required: ["books"],
          properties: {
            books: {
              type: "array",
              items: { $ref: "#/components/schemas/Book" },
            },
          },
        },
        encoding: { books: { contentType: "application/json" } },
        examples: {
          nas: {
            summary: "NAS 路径",
            value: { books: [{ format: "PDF", path: "volume/first" }] },
          },
          local: {
            value: {
              books: [{ format: "EPUB", cover: "cover.png", opacity: 0 }],
            },
          },
        },
      },
    },
  };
  options.spec.paths = {
    "/upload": {
      post: {
        description: "原接口说明",
        requestBody,
        responses: { 200: { description: "OK" } },
      },
    },
  };
  return { ...options, includeEndpoints: true, allowWrite: true };
}

function lossyMultipart(spec) {
  const op = spec.paths["/upload"].post;
  op["x-run-in-apifox"] = "http://example/web/project/123/apis/api-456-run";
  const media = op.requestBody.content["multipart/form-data"];
  delete op.requestBody.description;
  delete media.schema.description;
  delete media.examples;
}

// 支持标准 OpenAPI 导出的服务无需修改接口说明。
test("complete multipart export needs no description update", async () =>
  fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      assert.equal((await sync(input)).status, "verified");
      assert.equal(state.imports, 1);
      assert.deepEqual(state.descriptionUpdates, []);
      assert.equal(state.spec.paths["/upload"].post.description, "原接口说明");
    },
    { multipart: true },
  ));

test("multipart omissions recover all examples and preserve manual notes on resync", async () =>
  fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      const body = input.spec.paths["/upload"].post.requestBody;
      const examples = body.content["multipart/form-data"].examples;
      const preview = await sync({ ...input, allowWrite: false });
      assert.equal(preview.status, "preview");
      assert.equal(state.imports, 0);
      assert.deepEqual(state.descriptionUpdates, []);
      assert.equal((await sync(input)).status, "verified");
      const op = state.spec.paths["/upload"].post;
      assert.equal(state.imports, 1);
      assert.equal(state.descriptionUpdates.length, 1);
      assert.deepEqual(state.descriptionUpdates[0], {
        description: op.description,
      });
      for (const text of [
        "nas",
        "local",
        "volume/first",
        "cover.png",
        "NAS 路径",
      ]) {
        assert.ok(op.description.includes(text), text);
      }
      op.description += "\n\n联调人员补充";
      examples.nas.value.books[0].path = "volume/updated";
      assert.equal((await sync(input)).status, "verified");
      const description = state.spec.paths["/upload"].post.description;
      for (const text of [
        "原接口说明",
        "上传请求体说明",
        "表单字段对应关系",
        "联调人员补充",
        "volume/updated",
        "cover.png",
      ]) {
        assert.equal(description.split(text).length - 1, 1, text);
      }
      assert.ok(!description.includes("volume/first"));
      assert.equal(state.imports, 2);
    },
    { multipart: true, after: lossyMultipart },
  ));

// 表单说明可恢复，字段定义、模型引用和仍由服务导出的示例必须严格比较。
for (const [name, mutate] of Object.entries({
  required: (body) => {
    body.required = false;
  },
  schema: (_, media) => {
    media.schema.required = [];
  },
  reference: (_, media) => {
    media.schema.properties.books.items.$ref = "#/components/schemas/Other";
  },
  encoding: (_, media) => {
    media.encoding.books.contentType = "text/plain";
  },
  example: (_, media, original) => {
    media.examples = structuredClone(original);
    media.examples.nas.value.books[0].path = "volume/changed";
  },
})) {
  test(`multipart readback rejects changed ${name} before writing a description`, async () =>
    fixture(
      async (options, state) => {
        await assert.rejects(() => sync(multipartOptions(options)));
        assert.equal(state.imports, 1);
        assert.deepEqual(state.descriptionUpdates, []);
      },
      {
        multipart: true,
        after(spec) {
          const body = spec.paths["/upload"].post.requestBody;
          const media = body.content["multipart/form-data"];
          const original = media.examples;
          lossyMultipart(spec);
          mutate(body, media, original);
        },
      },
    ));
}

// 确保回读校验可以识别接口说明中丢失的示例值。
test("multipart fails when repaired example is corrupted during write", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(() => sync(multipartOptions(options)));
      assert.equal(state.imports, 1);
      assert.equal(state.descriptionUpdates.length, 1);
    },
    {
      multipart: true,
      after: lossyMultipart,
      afterDescription(op) {
        op.description = op.description.replace("volume/first", "volume/wrong");
      },
    },
  ));

// 旧版本的临时脚本把具名示例拆成独立代码块，无边界标记。迁移时保留两端人工内容。
test("multipart migrates both legacy examples once and keeps the trailing note", async () =>
  fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      const operation = structuredClone(input.spec.paths["/upload"].post);
      const body = operation.requestBody;
      const media = body.content["multipart/form-data"];
      const parts = [
        operation.description,
        "### 上传约定",
        body.description,
        media.schema.description,
        "### 请求示例",
        "下面按表单字段展示各次请求的内容。",
      ];
      for (const [name, ex] of Object.entries(media.examples)) {
        parts.push(
          "**" + name + "**" + (ex.summary ? "　" + ex.summary : ""),
          "```json\n" + JSON.stringify(ex.value, null, 2) + "\n```",
        );
      }
      parts.push("人工附注");
      operation.description = parts.join("\n\n");
      state.spec.paths["/upload"] = { post: operation };
      lossyMultipart(state.spec);
      assert.equal((await sync(input)).status, "verified");
      const prose = state.spec.paths["/upload"].post.description;
      assert.ok(!prose.includes("下面按表单字段展示各次请求的内容。"));
      for (const text of [
        "人工附注",
        "原接口说明",
        "volume/first",
        "cover.png",
      ]) {
        assert.equal(prose.split(text).length - 1, 1, text);
      }
    },
    { multipart: true, after: lossyMultipart },
  ));

// 重同步在读回阶段发现模型引用错误时，已发布的示例仍要可读。
test("multipart retains the last published examples when resync reports a changed ref", async () => {
  let breakReference = false;
  await fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      assert.equal((await sync(input)).status, "verified");
      const previous = state.spec.paths["/upload"].post.description;
      breakReference = true;
      await assert.rejects(() => sync(input), /回读验证失败/);
      assert.equal(state.spec.paths["/upload"].post.description, previous);
      assert.ok(previous.includes("volume/first"));
      assert.equal(state.descriptionUpdates.length, 1);
    },
    {
      multipart: true,
      after(spec) {
        lossyMultipart(spec);
        if (breakReference)
          spec.paths["/upload"].post.requestBody.content[
            "multipart/form-data"
          ].schema.properties.books.items.$ref = "#/components/schemas/Other";
      },
    },
  );
});

// 完整导出时允许用户显式更新未受管的接口文案。
test("multipart complete export replaces ordinary endpoint prose from the new input", async () =>
  fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      assert.equal((await sync(input)).status, "verified");
      input.spec.paths["/upload"].post.description = "更新后的文案";
      assert.equal((await sync(input)).status, "verified");
      assert.equal(
        state.spec.paths["/upload"].post.description,
        "更新后的文案",
      );
      assert.equal(state.descriptionUpdates.length, 0);
    },
    { multipart: true },
  ));

test("multipart validates endpoint identity before updating the prose", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(() => sync(multipartOptions(options)), /身份/);
      assert.equal(state.descriptionUpdates.length, 0);
    },
    { multipart: true, nativeId: 457, after: lossyMultipart },
  ));

// 一个示例仍能正确导出时，原生参数、仍存在的示例与回读中的字段说明均保留。
test("multipart restores a single missing named example", async () =>
  fixture(
    async (options, state) => {
      const input = multipartOptions(options);
      assert.equal((await sync(input)).status, "verified");
      const op = state.spec.paths["/upload"].post;
      const media = op.requestBody.content["multipart/form-data"];
      assert.deepEqual(
        media.examples.nas,
        input.spec.paths["/upload"].post.requestBody.content[
          "multipart/form-data"
        ].examples.nas,
      );
      assert.equal(media.examples.local, undefined);
      assert.ok(op.description.includes("cover.png"));
    },
    {
      multipart: true,
      after(spec) {
        const op = spec.paths["/upload"].post;
        op["x-run-in-apifox"] =
          "http://example/web/project/123/apis/api-456-run";
        delete op.requestBody.content["multipart/form-data"].examples.local;
      },
    },
  ));

test("identical module snapshots cannot share an import confirmation", () =>
  fixture(async (options, state) => {
    const preview = await sync({ ...options, moduleId: "42" });
    assert.equal(preview.plan.moduleId, "42");
    assert.match(readFileSync(preview.previewFile, "utf8"), /模块 42/);
    const write = {
      ...options,
      allowWrite: true,
      previewId: preview.previewId,
    };
    await assert.rejects(sync(write), /重新预览/);
    assert.equal(state.imports, 0);
    const result = await sync({ ...write, moduleId: "42" });
    assert.equal(result.moduleId, "42");
    assert.equal(state.bodies[0].options.moduleId, 42);
    assert.deepEqual(state.exportModules, [42, 300368, 42, 42, 42]);
  }));

test("invalid and unknown modules stop before export or import", () =>
  fixture(async (options, state) => {
    for (const moduleId of ["", "abc", "99"])
      await assert.rejects(
        sync({ ...options, moduleId, allowWrite: true }),
        moduleId === "99" ? /可用模块.*42 Other/ : /缺少值|纯数字/,
      );
    assert.equal(state.exports + state.imports, 0);
  }));

test("multipart refuses a native endpoint in another module", () =>
  fixture(
    async (options, state) => {
      await assert.rejects(sync(multipartOptions(options)), /身份/);
      assert.equal(state.descriptionUpdates.length, 0);
    },
    { multipart: true, nativeModule: 42, after: lossyMultipart },
  ));

const commonParameter = {
  name: "X-Session",
  defaultEnable: true,
  type: "string",
  defaultValue: "{{session}}",
  schema: { type: "string", default: "{{session}}" },
};
for (const [name, overrides] of Object.entries({
  valid: {},
  disabled: { common: [{ ...commonParameter, defaultEnable: false }] },
  required: { common: [{ ...commonParameter, required: true }] },
  duplicate: { common: [commonParameter, commonParameter] },
  otherProject: { projectId: 999 },
  changed: { example: "different" },
  unexpected: { headerName: "X-Unexpected" },
  explicit: { explicit: true },
})) {
  test(`first endpoint verifies inherited headers against the project: ${name}`, () =>
    fixture(
      async (options, state) => {
        endpointInput(options);
        if (overrides.explicit)
          options.spec.paths["/books"].get.parameters = [sharedHeader];
        const write = sync({
          ...options,
          moduleId: "42",
          includeEndpoints: true,
          allowWrite: true,
        });
        if (name === "valid") {
          assert.equal((await write).status, "verified");
          assert.equal(state.bodies[0].options.moduleId, 42);
          assert.deepEqual(state.exportModules, [42, 42, 42]);
        } else {
          await assert.rejects(write, /回读验证失败/);
          assert.deepEqual(state.exportModules, [42, 42, 42, 42]);
        }
        assert.equal(state.imports, 1);
      },
      {
        common: [commonParameter],
        ...overrides,
        before(spec) {
          spec.paths = {};
        },
        after(spec) {
          spec.paths["/books"].get.parameters = [
            {
              in: "header",
              name: overrides.headerName ?? commonParameter.name,
              description: "",
              example: overrides.example ?? commonParameter.defaultValue,
              schema: commonParameter.schema,
            },
          ];
        },
      },
    ));
}
