import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../read-project.mjs",
);

// 缓存写入使用临时 skill 根；CLI 子进程通过同一变量读取同一份缓存。
const TMP = mkdtempSync(path.join(os.tmpdir(), "apifox-skill-read-"));
process.env.CLAUDE_SKILL_DIR = TMP;
after(() => rmSync(TMP, { recursive: true, force: true }));

const { buildIndex, writeProjectCache, writeModules } =
  await import("../lib/cache.mjs");
const { filterSpecPaths } = await import("../lib/filter.mjs");

// 层级、标签与无目录接口混合的样例，对应真实导出的字段形态。
const spec = {
  openapi: "3.0.0",
  info: { title: "默认模块", version: "1.0.0" },
  tags: [{ name: "阅读器" }],
  paths: {
    "/fonts": {
      get: {
        operationId: "listFonts",
        summary: "字体列表",
        "x-apifox-folder": "阅读器/字体管理",
        tags: ["阅读器/字体管理", "阅读器", "字体包管理"],
      },
      delete: {
        operationId: "deleteFont",
        summary: "删除字体",
        "x-apifox-folder": "阅读器/字体管理",
        tags: ["阅读器/字体管理"],
      },
    },
    "/books": {
      parameters: [{ name: "X-Trace", in: "header" }],
      get: {
        operationId: "listBooks",
        summary: "书籍列表",
        "x-apifox-folder": "书籍管理",
        tags: ["书籍管理"],
      },
      post: {
        operationId: "createBook",
        summary: "新建书籍",
        "x-apifox-folder": "书籍管理/书籍收藏",
        tags: ["书籍收藏"],
      },
    },
    "/health": {
      get: { operationId: "health", summary: "健康检查" },
    },
  },
  components: { schemas: { Book: { type: "object" } } },
};

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "trace",
]);
const operations = (filtered) =>
  Object.entries(filtered.paths).flatMap(([url, item]) =>
    Object.keys(item)
      .filter((key) => HTTP_METHODS.has(key))
      .map((method) => `${method.toUpperCase()} ${url}`),
  );

test("目录按层级匹配并保留其余文档内容", () => {
  const result = filterSpecPaths(spec, { folders: ["阅读器"] });
  assert.deepEqual(operations(result.spec), ["GET /fonts", "DELETE /fonts"]);
  assert.equal(result.matchedPaths, 1);
  assert.equal(result.matchedOperations, 2);
  assert.equal(result.totalPaths, 3);
  assert.deepEqual(result.spec.components, spec.components);
  assert.deepEqual(result.spec.tags, spec.tags);
  assert.equal(result.spec.info.title, "默认模块");
  // 不修改入参
  assert.deepEqual(Object.keys(spec.paths), ["/fonts", "/books", "/health"]);
});

test("父目录包含子目录，子目录只命中自身", () => {
  const parent = filterSpecPaths(spec, { folders: ["书籍管理"] });
  assert.deepEqual(operations(parent.spec), ["GET /books", "POST /books"]);
  const child = filterSpecPaths(spec, { folders: ["书籍管理/书籍收藏"] });
  assert.deepEqual(operations(child.spec), ["POST /books"]);
  // 路径级 parameters 随命中的路径保留
  assert.deepEqual(child.spec.paths["/books"].parameters, [
    { name: "X-Trace", in: "header" },
  ]);
});

test("相似前缀不误匹配", () => {
  const result = filterSpecPaths(spec, { folders: ["书籍管理/书籍"] });
  assert.equal(result.matchedOperations, 0);
  assert.deepEqual(result.spec.paths, {});
});

test("多个目录取并集，目录与标签取交集", () => {
  const union = filterSpecPaths(spec, {
    folders: ["阅读器/字体管理", "书籍管理/书籍收藏"],
  });
  assert.deepEqual(operations(union.spec), [
    "GET /fonts",
    "DELETE /fonts",
    "POST /books",
  ]);
  const intersect = filterSpecPaths(spec, {
    folders: ["阅读器"],
    tags: ["字体包管理"],
  });
  assert.deepEqual(operations(intersect.spec), ["GET /fonts"]);
});

test("标签支持层级与多值，未声明目录的接口被排除", () => {
  const single = filterSpecPaths(spec, { tags: ["书籍管理"] });
  assert.deepEqual(operations(single.spec), ["GET /books"]);
  const multi = filterSpecPaths(spec, { tags: ["字体包管理", "书籍收藏"] });
  assert.deepEqual(operations(multi.spec), ["GET /fonts", "POST /books"]);
  const excluded = filterSpecPaths(spec, { folders: ["阅读器"] });
  assert.equal(excluded.spec.paths["/health"], undefined);
});

test("目录回退到路径级声明，尾斜杠归一化", () => {
  const pathLevel = {
    paths: {
      "/items": {
        "x-apifox-folder": "库存/管理",
        get: { summary: "列表" },
        post: { summary: "新建" },
      },
    },
  };
  const result = filterSpecPaths(pathLevel, { folders: ["库存/"] });
  assert.deepEqual(operations(result.spec), ["GET /items", "POST /items"]);
  assert.deepEqual(
    buildIndex(result.spec).paths[0].methods.map((m) => m.method),
    ["GET", "POST"],
  );
});

test("无命中时返回可用目录与标签", () => {
  const result = filterSpecPaths(spec, { folders: ["不存在"] });
  assert.equal(result.matchedOperations, 0);
  assert.deepEqual(result.availableFolders, [
    "书籍管理",
    "书籍管理/书籍收藏",
    "阅读器/字体管理",
  ]);
  assert.ok(result.availableTags.includes("字体包管理"));
  assert.ok(result.availableTags.includes("书籍管理"));
});

test("空筛选值直接报错", () => {
  assert.throws(() => filterSpecPaths(spec, { folders: ["/"] }), /不能为空/);
  assert.throws(() => filterSpecPaths(spec, { tags: ["  "] }), /不能为空/);
});

function read(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, CLAUDE_SKILL_DIR: TMP, ...env },
  });
}

writeModules("111111", [
  { id: "300368", name: "默认模块", type: "DEFAULT" },
  { id: "300485", name: "API导入测试", type: "MODULE" },
]);
writeProjectCache("111111", "300368", spec, {
  projectName: "测试项目",
  moduleName: "默认模块",
});

test("CLI 按目录输出精简文档，索引同样过滤", () => {
  const full = read(["--project-id=111111", "--folder=阅读器"]);
  assert.equal(full.status, 0, full.stderr);
  const output = JSON.parse(full.stdout);
  assert.deepEqual(Object.keys(output.paths), ["/fonts"]);
  assert.deepEqual(output.components, spec.components);

  const indexed = read([
    "--project-id=111111",
    "--index",
    "--folder=阅读器",
    "--tag=字体包管理",
  ]);
  assert.equal(indexed.status, 0, indexed.stderr);
  const index = JSON.parse(indexed.stdout);
  assert.deepEqual(
    index.paths.map((entry) => entry.path),
    ["/fonts"],
  );
  assert.equal(index.paths[0].methods.length, 1);
  assert.equal(index.paths[0].methods[0].method, "GET");
  assert.equal(index.paths[0].methods[0].folder, "阅读器/字体管理");
  assert.deepEqual(index.paths[0].methods[0].tags, [
    "阅读器/字体管理",
    "阅读器",
    "字体包管理",
  ]);
});

test("CLI 索引包含目录与标签，无命中与缺值返回非零", () => {
  const indexed = read(["--project-id=111111", "--index"]);
  assert.equal(indexed.status, 0, indexed.stderr);
  const index = JSON.parse(indexed.stdout);
  const books = index.paths.find((entry) => entry.path === "/books");
  assert.equal(index.operationCount, 5);
  assert.deepEqual(
    books.methods.map((m) => m.method),
    ["GET", "POST"],
  );
  assert.equal(
    books.methods.find((m) => m.method === "GET").folder,
    "书籍管理",
  );

  const missing = read(["--project-id=111111", "--folder=不存在"]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /没有匹配的接口/);
  assert.match(missing.stderr, /可用目录：.*书籍管理/);
  assert.ok(missing.stdout === "");

  const noValue = read(["--project-id=111111", "--folder"]);
  assert.notEqual(noValue.status, 0);
  assert.match(noValue.stderr, /缺少值/);

  const blankValue = read(["--project-id=111111", "--tag= "]);
  assert.notEqual(blankValue.status, 0);
  assert.match(blankValue.stderr, /缺少值/);

  const filteredOut = read([
    "--project-id=111111",
    "--path=/fonts",
    "--folder=书籍管理",
  ]);
  assert.notEqual(filteredOut.status, 0);
  assert.match(filteredOut.stderr, /路径 \/fonts 不存在于缓存中/);
});

test("CLI 支持按模块读取与列出模块，多模块缓存互不覆盖", () => {
  const other = {
    openapi: "3.0.0",
    info: { title: "API导入测试", version: "1.0.0" },
    paths: {
      "/import-only": {
        get: {
          operationId: "importOnly",
          summary: "导入专用接口",
          "x-apifox-folder": "导入目录",
          tags: ["导入目录"],
        },
      },
    },
  };
  writeProjectCache("111111", "300485", other, {
    projectName: "测试项目",
    moduleName: "API导入测试",
  });

  const modules = read(["--project-id=111111", "--modules"]);
  assert.equal(modules.status, 0, modules.stderr);
  assert.deepEqual(
    JSON.parse(modules.stdout).map((m) => m.id),
    ["300368", "300485"],
  );

  const second = read(["--project-id=111111", "--module-id=300485"]);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(Object.keys(JSON.parse(second.stdout).paths), [
    "/import-only",
  ]);

  const byDefault = read(["--project-id=111111"]);
  const explicit = read(["--project-id=111111", "--module-id=300368"]);
  assert.equal(byDefault.status, 0, byDefault.stderr);
  assert.match(byDefault.stderr, /仅展示默认模块 300368.*300485/);
  assert.equal(explicit.stderr, "");
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.deepEqual(
    JSON.parse(byDefault.stdout).paths,
    JSON.parse(explicit.stdout).paths,
  );
  assert.ok(JSON.parse(byDefault.stdout).paths["/fonts"]);

  const otherIndex = read([
    "--project-id=111111",
    "--module-id=300485",
    "--index",
  ]);
  assert.equal(otherIndex.status, 0, otherIndex.stderr);
  const index = JSON.parse(otherIndex.stdout);
  assert.deepEqual(
    index.paths.map((entry) => entry.path),
    ["/import-only"],
  );
  assert.equal(index.title, "API导入测试");

  const folderScoped = read([
    "--project-id=111111",
    "--module-id=300485",
    "--folder=导入目录",
  ]);
  assert.equal(folderScoped.status, 0, folderScoped.stderr);
  assert.deepEqual(Object.keys(JSON.parse(folderScoped.stdout).paths), [
    "/import-only",
  ]);
});

test("旧模块索引按原文档重算，离线读取不覆盖缓存", () => {
  const { index } = writeProjectCache("222222", "1", spec);
  writeModules("222222", [{ id: "1", type: "DEFAULT" }]);
  const legacy = JSON.stringify({
    paths: [{ methods: [{ method: "PARAMETERS" }] }],
  });
  writeFileSync(index, legacy);
  const r = read(["--project-id=222222", "--index"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).operationCount, 5);
  assert.equal(readFileSync(index, "utf8"), legacy);
});

test("未知和已列出但尚未拉取的模块给出不同提示", () => {
  writeModules("333333", [{ id: "1", type: "DEFAULT" }]);
  const missing = read(["--project-id=333333"]);
  assert.equal(missing.status, 1);
  assert.match(
    missing.stderr,
    /模块 1 尚未拉取.*--project-id=333333 --module-id=1/,
  );
  const unknown = read(["--project-id=111111", "--module-id=999"]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /模块 999 不存在/);
  assert.match(
    unknown.stderr,
    /可用模块：300368 默认模块\(DEFAULT\)、300485 API导入测试\(MODULE\)/,
  );
  assert.equal(unknown.stdout, "");

  const nonNumeric = read(["--project-id=111111", "--module-id=abc"]);
  assert.notEqual(nonNumeric.status, 0);
  assert.match(nonNumeric.stderr, /模块 ID 必须是纯数字/);

  const noValue = read(["--project-id=111111", "--module-id"]);
  assert.notEqual(noValue.status, 0);
  assert.match(noValue.stderr, /缺少值/);
});
