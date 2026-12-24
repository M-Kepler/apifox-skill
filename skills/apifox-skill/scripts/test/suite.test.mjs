import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

// 用同一台回环服务器模拟文档、环境和业务接口，统计是否发生不应有的写入。
const cli = fileURLToPath(new URL("../run-suite.mjs", import.meta.url));
const get = { id: "list", method: "GET", path: "/items" };
const create = {
  id: "create",
  method: "POST",
  path: "/items",
  body: { title: "A" },
  extract: { item: "$.data.id" },
};
const detail = {
  id: "detail",
  method: "GET",
  path: "/items/{id}",
  pathParams: { id: "{{item}}" },
};
const schema = {
  type: "object",
  required: ["data"],
  properties: { data: { $ref: "#/components/schemas/Item" } },
};

// 每个用例独立持有临时文件和模拟设备状态。
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "suite-test-"));
  const path = join(dir, "plan.json");
  const calls = [];
  const meta = { spec: 0, env: 0 };
  const spec = {
    openapi: "3.0.3",
    components: {
      schemas: {
        Item: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "integer" } },
        },
      },
    },
    paths: {
      "/items": { get: {}, post: {}, patch: {} },
      "/items/{id}": {
        get: {
          responses: { 200: { content: { "application/json": { schema } } } },
        },
        delete: {},
      },
      "/error": { get: {} },
      "/lost": { post: {} },
      "/text": { get: {} },
      "/large": { get: {} },
      "/unavailable": { post: {} },
      "/ambiguous": { get: {} },
    },
  };
  const env = {
    id: 12,
    name: "local",
    variables: [{ name: "session", value: "dummy-secret" }],
    parameters: {
      header: [
        { name: "Authorization", in: "header", value: "Bearer {{session}}" },
      ],
    },
  };
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.endsWith("/modules")) {
      res.end(JSON.stringify({ success: true, data: [{ id: 11, type: "DEFAULT" }] }));
      return;
    }
    if (req.url.endsWith("/export-openapi")) {
      meta.spec++;
      res.end(JSON.stringify(spec));
      return;
    }
    if (req.url.endsWith("/environments")) {
      meta.env++;
      res.end(JSON.stringify({ success: true, data: [env] }));
      return;
    }
    let body = "";
    for await (const part of req) body += part;
    calls.push({
      method: req.method,
      url: req.url,
      auth: req.headers.authorization,
      body: body && JSON.parse(body),
    });
    if (req.url === "/lost") {
      req.socket.destroy();
      return;
    }
    if (req.url === "/unavailable") {
      res.writeHead(503);
      res.end('{"code":"unknown"}');
      return;
    }
    if (req.url === "/ambiguous") {
      res.end('{"data":{"id":9007199254740993}}');
      return;
    }
    if (req.url === "/large") {
      res.end(JSON.stringify({ payload: "z".repeat(100001) }));
      return;
    }
    if (req.url === "/text") {
      res.setHeader("Content-Type", "text/plain");
      res.end("private text");
      return;
    }
    if (req.url === "/error") {
      res.writeHead(404);
      res.end('{"code":"missing"}');
      return;
    }
    res.setHeader("x-request-id", "trace-9");
    res.end(
      JSON.stringify({
        data: { id: 7, values: [false, 0], items: [{ id: 7 }] },
        code: 0,
        token: "hidden-value",
        echo: "dummy-secret",
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  env.baseUrl = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  // 仅传入测试配置，绝不依赖机器上的项目或凭据。
  async function run(steps, ...args) {
    writeFileSync(path, JSON.stringify({ steps }));
    const result = await promisify(execFile)(
      process.execPath,
      [cli, "--plan", path, "--environment=local", "--out", dir, ...args],
      {
        cwd: dir,
        env: {
          ...process.env,
          CLAUDE_SKILL_DIR: dir,
          APIFOX_API_KEY: "afs-fixture",
          APIFOX_PROJECT_ID: "123",
          APIFOX_API_BASE_URL: "http://127.0.0.1:" + server.address().port,
        },
      },
    ).catch((e) => e);
    const output = result.stdout ? JSON.parse(result.stdout) : {};
    const raw = output.evidenceFile
      ? readFileSync(output.evidenceFile, "utf8")
      : "";
    const journal = output.evidenceFile
      ? readFileSync(join(dirname(output.evidenceFile), "events.jsonl"), "utf8")
      : "";
    assert.doesNotMatch(
      raw + journal + result.stdout + result.stderr,
      /dummy-secret|hidden-value|private text|afs-fixture|body-secret/,
    );
    return {
      ...output,
      exit: result.code ?? 0,
      stderr: result.stderr,
      evidence: raw && JSON.parse(raw),
      events: journal
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    };
  }
  return { spec, env, calls, meta, run };
}

// 混合计划在确认前不能发送任何业务请求，确认后共用一份环境快照。
test("preview binds all steps, then extracts typed values and records replay data", async (t) => {
  const { run, calls, meta } = await fixture(t);
  const steps = [
    create,
    {
      ...detail,
      query: { filter: ["a+b", "{{item}}"] },
      assertions: [
        { type: "http_status", equals: 200 },
        { type: "json_path", path: "$.data.id", equals: "{{item}}" },
        { type: "array_length", path: "$.data.values", max: 2 },
        { type: "openapi_schema" },
      ],
    },
    {
      id: "change",
      path: "/items",
      method: "PATCH",
      body: { id: "{{item}}", password: "body-secret" },
    },
  ];
  const preview = await run(steps);
  assert.equal(preview.status, "preview");
  assert.equal(preview.plan.length, 3);
  assert.ok(preview.previewId);
  assert.equal(calls.length, 0);
  const result = await run(
    steps,
    "--allow-write",
    "--preview-id",
    preview.previewId,
  );
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.status, "passed");
  assert.deepEqual(meta, { spec: 2, env: 2 });
  assert.deepEqual(
    calls.map((x) => x.url),
    ["/items", "/items/7?filter=a%2Bb&filter=7", "/items"],
  );
  assert.equal(calls[2].body.id, 7);
  assert.equal(calls[1].auth, "Bearer dummy-secret");
  const { requests } = result.evidence;
  assert.equal(requests.length, 3);
  assert.equal(requests[1].request.url.endsWith(calls[1].url), true);
  assert.equal(requests[1].response.requestId, "trace-9");
  assert.equal(requests[1].response.data.data.id, 7);
  assert.equal(requests[2].request.body.value.id, 7);
});

// 区分业务失败、缺少前置、预期 HTTP 错误以及不含 JSON 的响应。
test("failures block consumers only, expected HTTP errors pass", async (t) => {
  const { run, calls } = await fixture(t);
  const result = await run([
    {
      ...get,
      extract: create.extract,
      assertions: [{ type: "json_path", path: "$.code", equals: "0" }],
    },
    detail,
    { ...get, id: "explicit", dependsOn: ["list"] },
    {
      id: "negative",
      method: "GET",
      path: "/error",
      assertions: [
        { type: "http_status", equals: 404 },
        { type: "json_path", path: "$.code", equals: "missing" },
      ],
    },
    {
      ...get,
      id: "plain",
      path: "/text",
      assertions: [{ type: "json_path", path: "$", equals: null }],
    },
  ]);
  assert.equal(result.exit, 1);
  assert.deepEqual(
    result.steps.map((s) => s.status),
    ["failed", "blocked", "blocked", "passed", "failed"],
  );
  assert.deepEqual(
    calls.map((x) => x.url),
    ["/items", "/error", "/text"],
  );
  assert.equal(result.evidence.requests.length, 3);
  assert.equal(
    result.evidence.steps[0].checks.find((c) => c.type === "json_path").actual,
    0,
  );
});

// 发生传输错误的写请求只发送一次，保留错误，允许独立查询。
test("lost write is never replayed and prevents later writes", async (t) => {
  const { run, calls } = await fixture(t);
  const steps = [
    { ...create, path: "/lost" },
    get,
    { ...create, id: "other", extract: {} },
  ];
  const p = await run(steps);
  const r = await run(steps, "--allow-write", "--preview-id=" + p.previewId);
  assert.equal(r.exit, 1);
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/lost", "/items"],
  );
  assert.equal(r.steps[2].status, "blocked");
  assert.ok(r.evidence.requests[0].error);
});

// 版本指纹绑定计划和目标，任何变化都不能沿用先前的确认。
test("changed inputs, missing or mismatched preview IDs do not send", async (t) => {
  const { run, calls, env, spec } = await fixture(t);
  const { previewId } = await run([create]);
  const args = ["--allow-write", "--preview-id", previewId];
  for (const options of [
    ["--allow-write"],
    ["--preview-id", previewId],
    ["--preview", ...args],
    ["--allow-write", "--preview-id=bad"],
  ]) {
    assert.equal((await run([create], ...options)).exit, 1);
  }
  assert.equal(
    (await run([{ ...create, body: { title: "B" } }], ...args)).exit,
    1,
  );
  env.id = 13;
  assert.equal((await run([create], ...args)).exit, 1);
  env.id = 12;
  spec.paths["/items"].post.description = "new";
  assert.equal((await run([create], ...args)).exit, 1);
  assert.equal(calls.length, 0);
});

// 即使错误在最后一步，首个业务请求也不应发出。
test("invalid plans fail entire preflight", async (t) => {
  const { run, calls } = await fixture(t);
  for (const step of [
    get,
    detail,
    { ...detail, pathParams: { id: ".." } },
    { ...detail, pathParams: { book: 1 } },
    { ...detail, path: "/other" },
    { ...detail, pathParams: { id: "x" }, body: {} },
    { ...create, method: "TRACE" },
    { ...create, assertion: [] },
    { ...create, dependsOn: ["future"] },
    { ...create, extract: { id: "$..broken" } },
    { ...create, query: { filter: "prefix-{{item}}" } },
    { ...create, assertions: [{ type: "http_status", equals: "200" }] },
    { ...create, assertions: [{ type: "wrong" }] },
    { ...create, assertions: [{ type: "json_path", path: "$" }] },
    {
      ...create,
      assertions: [{ type: "array_length", path: "$", min: 3, max: 1 }],
    },
  ]) {
    const result = await run([get, step]);
    assert.equal(result.exit, 1, JSON.stringify(step));
    assert.match(result.stderr, /Invalid step 2/);
  }
  assert.equal(calls.length, 0);
});

// 区分没有值和假值；即使路径有效也不能从不匹配的 JSON 类型中取值。
test("zero and false propagate, missing extraction blocks only dependent requests", async (t) => {
  const { run, calls } = await fixture(t);
  const r = await run([
    { ...get, extract: { zero: "$.data.values[1]", flag: "$.data.values[0]" } },
    {
      ...get,
      id: "flags",
      query: { a: "{{zero}}", b: "{{flag}}" },
      assertions: [
        { type: "json_path", path: "$.code", equals: "{{zero}}" },
        {
          type: "array_length",
          path: "$.data.values",
          min: 2,
        },
      ],
    },
    { ...get, id: "empty", extract: { missing: "$.data.none" } },
    { ...get, id: "last", dependsOn: ["empty"] },
  ]);
  assert.deepEqual(
    r.steps.map((s) => s.status),
    ["passed", "passed", "failed", "blocked"],
  );
  assert.equal(calls[1].url, "/items?a=0&b=false");
  assert.equal(r.evidence.steps[2].checks[1].passed, false);
});

// 命令行仅返回摘要；脱敏证据可交给现有 cURL 转换器使用。
test("redacts sensitive fields, headers, query and echoes without dropping useful data", async (t) => {
  const { run, calls } = await fixture(t);
  const r = await run([
    {
      ...get,
      query: { token: "hidden-value", size: 5 },
      assertions: [
        { type: "json_path", path: "$.token", equals: "hidden-value" },
      ],
    },
  ]);
  assert.equal(r.exit, 0);
  const [{ request, response }] = r.evidence.requests;
  assert.equal(request.headers[0].value, "Bearer {{authorization}}");
  assert.match(request.url, /size=5/);
  assert.equal(response.data.token, "{{redacted}}");
  assert.equal(response.data.echo, "{{redacted}}");
  assert.equal(calls.length, 1);
});

// 用改变后的业务模型检验负向断言和外部引用处理。
test("does not accept mismatching schemas, references or unknown constraints", async (t) => {
  const { run, spec } = await fixture(t);
  const step = {
    ...detail,
    pathParams: { id: 7 },
    assertions: [{ type: "openapi_schema" }],
  };
  for (const invalid of [
    { type: "object", required: ["absent"] },
    { type: "object", properties: { id: { type: "string" } } },
    {
      type: "object",
      properties: { values: { type: "array", items: { type: "integer" } } },
    },
    { type: "object", additionalProperties: false },
  ]) {
    spec.components.schemas.Item = invalid;
    const r = await run([step]);
    assert.equal(r.status, "failed", JSON.stringify(invalid));
  }
  for (const unsupported of [
    { type: "object", oneOf: [{}] },
    { $ref: "https://example.invalid/model" },
    { $ref: "#/components/schemas/Item" },
  ]) {
    spec.components.schemas.Item = unsupported;
    const result = await run([step]);
    assert.equal(result.status, "blocked");
    assert.equal(result.evidence.steps[0].checks.at(-1).passed, null);
  }
});

// 文档中的 JSON 必须可以直接运行，校验明细和增量记录与正式汇总一致。
test("published example runs as written and preserves event order across rounds", async (t) => {
  const { run, calls } = await fixture(t);
  const text = readFileSync(
    new URL("../../docs/api-testing.md", import.meta.url),
    "utf8",
  );
  const { steps } = JSON.parse(text.split("```json")[1].split("```")[0]);
  const preview = await run(steps, "--preview");
  assert.equal(preview.status, "preview");
  assert.equal(calls.length, 0);
  const initial = await run(steps);
  const repeated = await run(steps);
  assert.equal(initial.status, "passed");
  assert.equal(repeated.status, "passed");
  assert.notEqual(initial.evidenceFile, repeated.evidenceFile);
  assert.deepEqual(
    initial.events.map((e) => e.event),
    ["start", "begin", "result", "begin", "result"],
  );
  assert.deepEqual(
    initial.events[4].response,
    initial.evidence.requests[1].response,
  );
});

// 不能把被截断的 JSON 或丢失精度的资源编号交给下一条请求。
test("blocked checks do not release secret or imprecise resource IDs", async (t) => {
  const { run, calls } = await fixture(t);
  for (const input of [
    { path: "/ambiguous", extract: create.extract },
    {
      path: "/large",
      extract: create.extract,
      assertions: [{ type: "json_path", path: "$.code", equals: 0 }],
    },
    { path: "/items", extract: { item: "$.token" } },
  ]) {
    const r = await run([{ ...get, ...input }, detail]);
    assert.equal(r.status, "blocked");
    assert.equal(r.steps[1].status, "blocked");
    assert.equal(r.evidence.requests.length, 1);
  }
  assert.equal(calls.length, 3);
});

// 服务器返回不确定的写入结果时，仅允许独立只读检查。
test("HTTP 503 prevents subsequent writes and allows independent reads", async (t) => {
  const { run, calls } = await fixture(t);
  const steps = [
    { ...create, path: "/unavailable" },
    get,
    { ...create, id: "again", extract: {} },
  ];
  const { previewId } = await run(steps);
  const result = await run(steps, "--allow-write", "--preview-id", previewId);
  assert.deepEqual(
    result.steps.map((s) => s.status),
    ["failed", "passed", "blocked"],
  );
  assert.deepEqual(
    calls.map((c) => c.url),
    ["/unavailable", "/items"],
  );
});
