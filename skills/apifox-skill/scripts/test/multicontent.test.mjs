import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { syncProjectOpenAPI } from "../lib/import.mjs";

// 重现私有部署把末尾 JSON schema 合并到首个图片媒体类型的行为。
const operation = {
  description: "Original and thumbnail",
  parameters: [{ name: "variant", in: "query", schema: { type: "string" } }],
  responses: {
    200: {
      description: "Image or business error",
      headers: { "Cache-Control": { schema: { type: "string" } } },
      content: {
        "image/jpeg": { schema: { type: "string", format: "binary" } },
        "image/png": { schema: { type: "string", format: "binary" } },
        "image/webp": { schema: { type: "string", format: "binary" } },
        "application/json": { schema: { $ref: "#/components/schemas/Error" } },
      },
    },
  },
  "x-run-in-apifox": "http://apifox.test/web/project/123/apis/api-456-run",
};
const source = {
  openapi: "3.0.1",
  info: { title: "Media", version: "1" },
  paths: { "/content": { get: operation } },
  components: { schemas: { Error: { type: "object" } } },
};

// 本地 HTTP 边界保留真实的导入、定点补写和导出流程，不访问线上。
async function fixture(run, mode = {}) {
  const workDir = mkdtempSync(path.join(tmpdir(), "apifox-media-"));
  const state = {
    spec: structuredClone(source),
    imports: 0,
    patches: [],
    nativeReads: 0,
    exports: 0,
  };
  state.spec.paths["/untouched"] = { get: { responses: {} } };
  let native;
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
    if (req.url.endsWith("/export-openapi")) {
      state.exports++;
      mode.beforeExport?.(state);
      res.end(JSON.stringify(state.spec));
      return;
    }
    if (req.url === "/v1/projects/123/import-openapi") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = JSON.parse(JSON.parse(body).input);
      state.imports++;
      state.spec.paths["/content"] = structuredClone(input.paths["/content"]);
      const op = state.spec.paths["/content"].get;
      if (!mode.complete) {
        const response = op.responses[200];
        response.content = {
          "image/jpeg": { schema: { $ref: "#/components/schemas/Error" } },
        };
      }
      mode.afterImport?.(state.spec);
      native = {
        id: 456,
        projectId: 123,
        moduleId: 300368,
        method: "get",
        path: "/content",
        description: op.description,
        requestBody: {},
        responses: [
          {
            id: 789,
            code: 200,
            name: "Success",
            description: "Image or business error",
            mediaType: "image/jpeg",
            contentType: "json",
            jsonSchema: { $ref: "#/definitions/999" },
            itemSchema: {},
            headers: [{ name: "Cache-Control", schema: { type: "string" } }],
            oasExtensions: "{}",
          },
        ],
        responseChildren: ["BLANK.789"],
        customApiFields: { keep: true },
      };
      mode.native?.(native);
      res.end(
        JSON.stringify({
          data: {
            counters: {
              schemaCreated: 0,
              schemaUpdated: 1,
              endpointCreated: 0,
              endpointUpdated: 1,
            },
          },
        }),
      );
      return;
    }
    if (req.url === "/api/v1/projects/123/http-apis/456") {
      if (req.method === "PUT") {
        let body = "";
        for await (const chunk of req) body += chunk;
        const patch = JSON.parse(body);
        state.patches.push(patch);
        if (mode.putStatus) {
          res.writeHead(mode.putStatus);
          res.end(JSON.stringify({ success: false }));
          return;
        }
        Object.assign(native, patch);
        // 按原生 additionalContent 重新导出；不能直接复制源 OpenAPI。
        const content = {};
        const response = native.responses[0];
        for (const item of [
          response,
          ...JSON.parse(response.additionalContent ?? "[]"),
        ]) {
          const schema = structuredClone(item.jsonSchema);
          if (schema.$ref === "#/definitions/999")
            schema.$ref = "#/components/schemas/Error";
          content[item.mediaType] = { schema };
        }
        state.spec.paths["/content"].get.responses[200].content = content;
        mode.afterPatch?.(state.spec, native);
      } else {
        state.nativeReads++;
        if (state.nativeReads === 2) mode.concurrent?.(native);
      }
      res.end(JSON.stringify({ success: true, data: native }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(
      {
        projectId: "123",
        token: "afs-test-secret",
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        workDir,
        spec: structuredClone(source),
        includeEndpoints: true,
      },
      state,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(workDir, { recursive: true, force: true });
  }
}

test("repairs collapsed response media without losing schemas or native metadata", async () =>
  fixture(async (options, state) => {
    const result = await syncProjectOpenAPI({ ...options, allowWrite: true });
    assert.equal(result.status, "verified");
    assert.equal(state.imports, 1);
    assert.equal(state.patches.length, 1);
    assert.deepEqual(
      state.spec.paths["/content"].get.responses[200].content,
      operation.responses[200].content,
    );
    const patch = state.patches[0];
    assert.deepEqual(Object.keys(patch), ["responses"]);
    assert.equal(patch.responses[0].id, 789);
    assert.equal(patch.responses[0].contentType, "raw");
    assert.deepEqual(patch.responses[0].headers, [
      { name: "Cache-Control", schema: { type: "string" } },
    ]);
    assert.deepEqual(
      JSON.parse(patch.responses[0].additionalContent).map((x) => x.mediaType),
      ["image/png", "image/webp", "application/json"],
    );
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(result.workDir, "after.json"))).paths[
        "/untouched"
      ],
      { get: { responses: {} } },
    );
  }));

test("complete deployments and preview require no native repair", async () => {
  for (const allowWrite of [false, true])
    await fixture(
      async (options, state) => {
        const result = await syncProjectOpenAPI({ ...options, allowWrite });
        assert.equal(result.status, allowWrite ? "verified" : "preview");
        assert.equal(state.patches.length, 0);
        assert.equal(state.nativeReads, 0);
      },
      { complete: true },
    );
});

test("repeated synchronization keeps the same response ID and complete media", async () =>
  fixture(async (options, state) => {
    for (let i = 0; i < 2; i++) {
      const result = await syncProjectOpenAPI({ ...options, allowWrite: true });
      assert.equal(result.status, "verified");
      assert.equal(state.patches[i].responses[0].id, 789);
      assert.deepEqual(
        state.spec.paths["/content"].get.responses[200].content,
        operation.responses[200].content,
      );
    }
    assert.equal(state.imports, 2);
    assert.equal(state.patches.length, 2);
  }));

// 不把未知数据变化当成相同的导入器缺陷；补写之前必须停止。
for (const [name, mode] of Object.entries({
  "unrelated operation": {
    afterImport: (s) => {
      s.paths["/untouched"].get.description = "changed";
    },
  },
  "query contract": {
    afterImport: (s) => {
      s.paths["/content"].get.parameters[0].schema.type = "integer";
    },
  },
  "wrong retained schema": {
    afterImport: (s) => {
      s.paths["/content"].get.responses[200].content["image/jpeg"].schema = {
        type: "integer",
      };
    },
  },
  "foreign module": {
    native: (n) => {
      n.moduleId = 42;
    },
  },
  "foreign endpoint": {
    native: (n) => {
      n.projectId = 321;
    },
  },
  "wrong native reference": {
    native: (n) => {
      n.responses[0].jsonSchema = { type: "string" };
    },
  },
  "wrong native media": {
    native: (n) => {
      n.responses[0].mediaType = "image/png";
    },
  },
  "existing native additional media": {
    native: (n) => {
      n.responses[0].additionalContent = '[{"mediaType":"text/plain"}]';
    },
  },
  "duplicate response code": {
    native: (n) => {
      n.responses.push(structuredClone(n.responses[0]));
    },
  },
  "wrong native response code": {
    native: (n) => {
      n.responses[0].code = 400;
    },
  },
  "non-target model": {
    afterImport: (s) => {
      s.components.schemas.Other = { type: "integer" };
    },
  },
  "concurrent native edit": {
    concurrent: (n) => {
      n.customApiFields.keep = false;
    },
  },
}))
  test(`refuses media repair on ${name}`, async () =>
    fixture(async (options, state) => {
      await assert.rejects(() =>
        syncProjectOpenAPI({ ...options, allowWrite: true }),
      );
      assert.equal(state.patches.length, 0);
      assert.equal(state.imports, 1);
    }, mode));

test("repair failures retain actual state without retrying native writes", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(() =>
        syncProjectOpenAPI({ ...options, allowWrite: true }),
      );
      assert.equal(state.patches.length, 1);
      assert.equal(state.imports, 1);
    },
    {
      afterPatch: (s, n) => {
        n.customApiFields.keep = false;
      },
    },
  ));

test("final export must retain every repaired binary schema", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(
        () => syncProjectOpenAPI({ ...options, allowWrite: true }),
        /回读验证失败/,
      );
      assert.equal(state.patches.length, 1);
    },
    {
      afterPatch: (s) => {
        delete s.paths["/content"].get.responses[200].content["image/webp"];
      },
    },
  ));

test("response examples cannot be discarded to force a repair", async () =>
  fixture(async (options, state) => {
    options.spec.paths["/content"].get.responses[200].content[
      "image/png"
    ].example = "keep";
    await assert.rejects(
      () => syncProjectOpenAPI({ ...options, allowWrite: true }),
      /回读验证失败/,
    );
    assert.equal(state.patches.length, 0);
  }));

test("repair preserves other status responses and their native IDs", async () =>
  fixture(
    async (options, state) => {
      options.spec.paths["/content"].get.responses[400] = {
        description: "Bad request",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Error" },
          },
        },
      };
      const result = await syncProjectOpenAPI({ ...options, allowWrite: true });
      assert.equal(result.status, "verified");
      assert.deepEqual(state.patches[0].responses[1], {
        id: 790,
        code: 400,
        mediaType: "application/json",
        contentType: "json",
        jsonSchema: { $ref: "#/definitions/999" },
        description: "Bad request",
      });
    },
    {
      native: (n) => {
        n.responses.push({
          id: 790,
          code: 400,
          mediaType: "application/json",
          contentType: "json",
          jsonSchema: { $ref: "#/definitions/999" },
          description: "Bad request",
        });
      },
    },
  ));

test("project changes before native repair stop all supplemental writes", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(
        () => syncProjectOpenAPI({ ...options, allowWrite: true }),
        /项目已变更/,
      );
      assert.equal(state.patches.length, 0);
    },
    {
      beforeExport: (s) => {
        if (s.exports === 4)
          s.spec.paths["/untouched"].get.description = "concurrent";
      },
    },
  ));

test("native HTTP failure is not retried", async () =>
  fixture(
    async (options, state) => {
      await assert.rejects(
        () => syncProjectOpenAPI({ ...options, allowWrite: true }),
        /HTTP 503/,
      );
      assert.equal(state.patches.length, 1);
      assert.equal(state.imports, 1);
    },
    { putStatus: 503 },
  ));
