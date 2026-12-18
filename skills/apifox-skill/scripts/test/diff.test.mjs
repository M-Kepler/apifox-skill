import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { compare } from "../lib/diff/compare.mjs";
import { renderPreview, projectAfterImport } from "../lib/openapi-diff.mjs";

// 只比较 JSON 数据，字段移动不改变内容；一整个新子树只计为一项。
test("counts JSON changes independent of key order", () => {
  for (const [before, after, kinds] of [
    [{ a: 0, b: false }, { b: false, a: 0 }, []],
    [{ a: null }, { b: { nested: [1, 2] } }, ["add", "remove"]],
    [0, false, ["edit"]],
    [
      [null, false],
      ["a", false, 0],
      ["edit", "add"],
    ],
    [{ a: {} }, { a: [] }, ["edit"]],
    [undefined, { a: 1, b: { c: 1 } }, ["add"]],
    [{ a: [] }, undefined, ["remove"]],
  ])
    assert.deepEqual(
      compare(before, after).changes.map((item) => item.kind),
      kinds,
    );
});

// 示例数据中出现的 $ref 不产生引用关系，真实的循环引用必须能终止。
const ref = (name) => ({ $ref: "#/components/schemas/" + name });
function book() {
  return {
    openapi: "3.0.3",
    info: { title: "示例", version: "1" },
    paths: {
      "/books": {
        get: {
          responses: {
            200: { content: { "application/json": { schema: ref("List") } } },
          },
        },
      },
      "/other": {
        post: {
          requestBody: {
            content: { "application/json": { example: ref("Book") } },
          },
        },
      },
    },
    components: {
      schemas: {
        Book: {
          type: "object",
          properties: { title: { type: "string", maxLength: 100 } },
        },
        List: { type: "array", items: { oneOf: [ref("List"), ref("Book")] } },
        Unused: { description: "do-not-include-untouched" },
      },
    },
  };
}
test("projects selected definitions, keeps sibling operations and finds indirect users", () => {
  const before = book();
  const spec = {
    info: { title: "ignore-me" },
    paths: { "/books": { post: { summary: "新增" } } },
    components: { schemas: { Book: { type: "string" } } },
  };
  const after = projectAfterImport(before, spec);
  assert.deepEqual(before, book());
  assert.deepEqual(after.paths["/books"].get, before.paths["/books"].get);
  const html = renderPreview(before, after);
  assert.match(html, /POST \/books/);
  assert.match(html, /GET/);
  assert.match(html, /引用接口 · 1/);
  assert.doesNotMatch(html, /do-not-include-untouched|ignore-me|\/other/);
});
test("detects first model and last operation without losing identity", () => {
  const a = book();
  const b = { ...a, paths: {}, components: {} };
  assert.match(renderPreview(b, a), /数据模型 \/ Book/);
  assert.match(renderPreview(a, b), /GET \/books/);
  assert.match(renderPreview(a, a), /未发现内容变更/);
});
test("renders inert, self-contained content, redacts sensitive samples", () => {
  const original = book(),
    changed = book();
  const secret = "afs-abc123-secret";
  changed.components.schemas.Book.properties.title.maxLength = 255;
  changed.components.schemas.Book.properties.password = {
    type: "string",
    example: "private-example",
  };
  changed.components.schemas.Book.description =
    "<script>alert(1)</script>" + secret;
  changed.paths["/books"].get.parameters = [
    { in: "header", name: "X-Custom", example: "private-header" },
  ];
  const html = renderPreview(original, changed, { token: secret });
  assert.match(html, /title.maxLength/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(
    html,
    /private-example|private-header|abc123-secret|<script>alert|<script[^>]+src=/,
  );
  assert.match(html, /password/);
  assert.match(html, /REDACTED/);
  assert.match(html, /default-src 'none'/);
  assert.equal(
    changed.components.schemas.Book.properties.password.example,
    "private-example",
  );
});
test("redacts custom headers, token arrays and standalone sensitive components", () => {
  const original = book();
  const changed = book();
  changed.components.headers = {
    "Client-Id": { schema: { type: "string", default: "private-default" } },
  };
  changed.components.schemas.Password = {
    type: "string",
    example: "private-example",
  };
  const html = renderPreview(original, changed);
  assert.match(html, /Client-Id/);
  assert.match(html, /Password/);
  assert.doesNotMatch(html, /private-default|private-example/);
  const json = renderPreview(
    {},
    {
      headers: { "Client-Id": "private-custom" },
      tokens: ["private-token"],
      properties: { password: { type: "string", minLength: 8 } },
    },
  );
  assert.doesNotMatch(json, /private-custom|private-token/);
  assert.match(json, /minLength/);
});

// 从仓库外运行，不能依赖凭据、当前目录或浏览器。
test("offline CLI supports JSON snapshots and rejects writes and invalid inputs", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "apifox-diff-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../preview-changes.mjs", import.meta.url));
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, APIFOX_API_KEY: "", CLAUDE_SKILL_DIR: dir },
    });
  writeFileSync(path.join(dir, "a.json"), '{"x":1}');
  writeFileSync(path.join(dir, "b.json"), '{"x":2}');
  assert.match(run("-h"), /--open/);
  run("a.json", "b.json", "-o", "view.html");
  const html = readFileSync(path.join(dir, "view.html"), "utf8");
  assert.match(html, /1 处变更/);
  assert.match(html, /<mark>2<\/mark>/);
  for (const args of [
    ["--allow-write"],
    ["a.json", "b.json", "--out", "a.json"],
    ["bad.json", "b.json"],
    ["a.json", "b.json", "--png"],
  ])
    assert.throws(() => run(...args));
  assert.equal(readFileSync(path.join(dir, "a.json"), "utf8"), '{"x":1}');
});
