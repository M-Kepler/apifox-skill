import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolveDocsLink, readDocsState } from "../lib/docs-link.mjs";

const token = "afs-docs-test-secret";

// 模拟 SSR 索引格式。实际部署有两种接口页面命名，不从接口 ID 推导。
function htmlFor(state, title = "用户详情 - 项目", prefix = "") {
  const table = [];
  function put(value) {
    const id = table.length;
    table.push(null);
    if (value && typeof value === "object") {
      table[id] = Array.isArray(value)
        ? value.map(put)
        : Object.fromEntries(
            Object.entries(value).map(([key, v]) => ["_" + put(key), put(v)]),
          );
    } else table[id] = value;
    return id;
  }
  put({ loaderData: { root: { docsDataState: state } } });
  return `<html><title>${title}</title><script>${prefix}window.__remixContext.streamController.enqueue(${JSON.stringify(JSON.stringify(table))})</script></html>`;
}

async function fixture(mode, run) {
  const hits = [];
  let origin;
  const server = createServer(async (req, res) => {
    hits.push([req.method, req.url, req.headers.authorization]);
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
    if (req.url === "/api/v1/projects/123/export-openapi") {
      assert.equal(req.method, "POST");
      assert.equal(req.headers.authorization, "Bearer " + token);
      let body = "";
      for await (const chunk of req) body += chunk;
      const id = JSON.parse(body).moduleId === 42 ? 889 : 888;
      const get = ["missingId", "pageModule"].includes(mode)
        ? {}
        : {
            "x-run-in-apifox": `${origin}/web/project/123/apis/api-${id}-run`,
          };
      res.end(JSON.stringify({ paths: { "/users/{id}": { get } } }));
      return;
    }
    if (req.url === "/api/v1/projects/123/docs-sites") {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer " + token);
      assert.equal(req.headers["x-project-id"], "123");
      if (mode === "siteError") {
        res.writeHead(403);
        res.end("{}");
        return;
      }
      if (mode === "invalidSites") {
        res.end(JSON.stringify({ success: false, data: [] }));
        return;
      }
      const sites = [
        {
          id: 44,
          projectId: mode === "siteIdentity" ? 999 : 123,
          name: "项目",
          status: mode === "inactive" ? 0 : 1,
        },
      ];
      if (mode === "multiple")
        sites.push({ id: 45, projectId: 123, name: "另一站点", status: 1 });
      res.end(
        JSON.stringify({
          success: true,
          data: mode === "noSites" ? [] : sites,
        }),
      );
      return;
    }
    assert.equal(req.method, "GET");
    assert.equal(
      req.headers.authorization,
      undefined,
      "API 令牌不能发送给文档域名",
    );
    if (mode === "redirect") {
      res.writeHead(302, { Location: "/login" });
      res.end();
      return;
    }
    res.setHeader("Content-Type", "text/html");
    if (mode === "login") {
      res.end("<html><title>登录</title></html>");
      return;
    }
    if (mode === "jsonPage") {
      res.setHeader("Content-Type", "application/json");
      res.end("{}");
      return;
    }
    const entry = {
      type: "apiDetail",
      id: 888,
      method: "get",
      path: "/users/{id}",
      name: mode === "entities" ? "用户 & 详情" : "用户详情",
      to: "/apidoc/docs-site/44/888e0",
    };
    if (mode === "alternate") entry.to = "/apidoc/docs-site/44/api-888";
    if (mode === "foreignLink") entry.to = "https://example.invalid/doc";
    if (mode === "runLink") entry.to = "/web/project/123/apis/api-888-run";
    const other = mode === "samePath" && req.url === "/another";
    const leaf = req.url === entry.to || other;
    const state = {
      docsIdTypeData: {
        projectId: mode === "pageIdentity" ? 456 : 123,
        onlineId: 44,
      },
      sidebarTree: {
        sidebarTreeList: mode === "unpublished" ? [] : [{ children: [entry] }],
        selectedSidebarTreeNode: entry,
      },
      resourceData: {
        type: "apiDetail",
        data: {
          projectId: 123,
          id: mode === "wrongId" && leaf ? 999 : other ? 889 : 888,
          moduleId:
            mode === "missingId"
              ? null
              : mode === "wrongModule" || other
                ? 42
                : 300368,
          name: entry.name,
          method: mode === "wrongMethod" && leaf ? "post" : "get",
          path: mode === "wrongPath" && leaf ? "/wrong" : "/users/{id}",
        },
      },
    };
    // 目录中多个副本不能造成误判为多个接口；真正不同的目标必须阻止交付。
    if (mode === "unpublished")
      delete state.sidebarTree.selectedSidebarTreeNode;
    if (mode === "ambiguousEntry" || mode === "samePath")
      state.sidebarTree.sidebarTreeList.push({
        ...entry,
        id: mode === "samePath" ? 889 : 888,
        to: "/another",
      });
    res.end(
      htmlFor(
        state,
        mode === "entities"
          ? "用户 &amp; 详情 - 项目"
          : mode === "wrongTitle" && leaf
            ? "另一接口 - 项目"
            : "用户详情 - 项目",
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const config = { projectId: "123", token, baseUrl: origin };
  try {
    await run(config, hits);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const args = { method: "GET", path: "/users/{id}" };

for (const mode of ["normal", "alternate", "entities", "pageModule"]) {
  test(`实际目录链接和正文核验：${mode}`, () =>
    fixture(mode, async (config, hits) => {
      const result = await resolveDocsLink(config, args);
      assert.equal(result.status, "verified");
      assert.equal(
        result.url,
        config.baseUrl +
          (mode === "alternate"
            ? "/apidoc/docs-site/44/api-888"
            : "/apidoc/docs-site/44/888e0"),
      );
      assert.equal(result.endpointId, "888");
      assert.equal(result.moduleId, "300368");
      assert.equal(hits.length, 5);
    }));
}
for (const mode of ["noSites", "inactive", "unpublished"]) {
  test(`未发布明确返回：${mode}`, () =>
    fixture(mode, async (config) => {
      const result = await resolveDocsLink(config, args);
      assert.equal(result.status, "unpublished");
      assert.equal(result.url, undefined);
    }));
}
test("多个站点需选择，指定站点后才解析", () =>
  fixture("multiple", async (config) => {
    const result = await resolveDocsLink(config, args);
    assert.equal(result.status, "site_selection_required");
    assert.equal(result.sites.length, 2);
    assert.equal(result.url, undefined);
    assert.equal(
      (await resolveDocsLink(config, { ...args, siteId: "44" })).status,
      "verified",
    );
  }));
test("可指定自定义站点入口，在多个站点间核对归属", () =>
  fixture("multiple", async (config) => {
    const result = await resolveDocsLink(config, {
      ...args,
      siteUrl: config.baseUrl + "/custom-version/",
    });
    assert.equal(result.status, "verified");
  }));
for (const mode of [
  "siteError",
  "invalidSites",
  "siteIdentity",
  "pageIdentity",
  "redirect",
  "login",
  "jsonPage",
  "foreignLink",
  "runLink",
  "ambiguousEntry",
  "wrongMethod",
  "wrongPath",
  "wrongId",
  "wrongModule",
  "missingId",
  "wrongTitle",
]) {
  test(`错误或不匹配时拒绝交付：${mode}`, () =>
    fixture(mode, async (config, hits) => {
      await assert.rejects(resolveDocsLink(config, args));
      assert.equal(
        hits.some(([, url]) => url === "/login"),
        false,
      );
    }));
}
test("项目无此接口则不查文档站", () =>
  fixture("normal", async (config, hits) => {
    await assert.rejects(
      resolveDocsLink(config, { ...args, method: "POST" }),
      /不存在/,
    );
    assert.equal(hits.length, 2);
  }));
test("站点选择校验阻止跨项目或凭据 URL", () =>
  fixture("normal", async (config) => {
    assert.equal(
      (await resolveDocsLink(config, { ...args, siteId: "99" })).status,
      "unpublished",
    );
    await assert.rejects(
      resolveDocsLink(config, {
        ...args,
        siteId: "44",
        siteUrl: config.baseUrl + "?key=secret",
      }),
      /URL/,
    );
  }));
test("无效输入不访问网络", async () => {
  const config = { projectId: "123", baseUrl: "http://localhost:1", token };
  await assert.rejects(resolveDocsLink(config, { path: "/users?x=1" }), /path/);
  await assert.rejects(
    resolveDocsLink(config, { ...args, method: "WRONG" }),
    /方法/,
  );
  await assert.rejects(
    resolveDocsLink(config, { ...args, siteId: "44x" }),
    /site-id/,
  );
});
test("SSR 数据解析不执行脚本，布局错误会拒绝", () => {
  assert.throws(
    () => readDocsState("<script>throw new Error()</script>"),
    /目录/,
  );
  assert.throws(
    () => readDocsState('streamController.enqueue("invalid")'),
    /目录/,
  );
  const state = { docsIdTypeData: {}, sidebarTree: {} };
  assert.ok(readDocsState(htmlFor(state)).docsIdTypeData);
});
test("CLI 输出及失败退出码", () =>
  fixture("normal", async (config) => {
    const cli = fileURLToPath(
      new URL("../resolve-doc-link.mjs", import.meta.url),
    );
    async function run(options) {
      const child = spawn(process.execPath, [cli, ...options], {
        env: {
          ...process.env,
          APIFOX_API_KEY: token,
          APIFOX_PROJECT_ID: "123",
          APIFOX_API_BASE_URL: config.baseUrl,
        },
      });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (data) => {
        stdout += data;
      });
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      const code = await new Promise((resolve) => child.on("close", resolve));
      assert.ok(!stdout.includes(token) && !stderr.includes(token));
      return { code, stdout, stderr };
    }
    assert.match((await run(["-h"])).stdout, /site-url/);
    const duplicate = await run(["--module-id=42", "--module-id=300368"]);
    assert.match(duplicate.stderr, /重复/);
    const other = await run(["--module-id=42", "--path=/users/{id}"]);
    assert.equal(JSON.parse(other.stdout).status, "unpublished");
    assert.equal(JSON.parse(other.stdout).moduleId, "42");
    const ok = await run(["--path=/users/{id}"]);
    assert.equal(ok.code, 0);
    assert.equal(JSON.parse(ok.stdout).status, "verified");
    const bad = await run(["--path=/missing"]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /不存在/);
    assert.equal((await run(["--unknown"])).code, 1);
  }));

test("CLI 在接口尚未发布时不返回可交付链接", () =>
  fixture("unpublished", async (config) => {
    const cli = fileURLToPath(
      new URL("../resolve-doc-link.mjs", import.meta.url),
    );
    const child = spawn(process.execPath, [cli, "--path=/users/{id}"], {
      env: {
        ...process.env,
        APIFOX_API_KEY: token,
        APIFOX_PROJECT_ID: "123",
        APIFOX_API_BASE_URL: config.baseUrl,
      },
    });
    let stdout = "";
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    assert.equal(await new Promise((resolve) => child.on("close", resolve)), 1);
    const result = JSON.parse(stdout);
    assert.equal(result.status, "unpublished");
    assert.equal(result.url, undefined);
  }));

test("同名接口按所选模块导出的 ID 匹配发布目录", () =>
  fixture("samePath", async (config) => {
    const result = await resolveDocsLink(config, { ...args, moduleId: "42" });
    assert.equal(result.moduleId, "42");
    assert.equal(result.endpointId, "889");
    assert.equal(result.url, config.baseUrl + "/another");
    assert.equal((await resolveDocsLink(config, args)).endpointId, "888");
  }));

test("另一模块的同名接口不能当作已发布", () =>
  fixture("normal", async (config, hits) => {
    await assert.rejects(
      resolveDocsLink(config, { ...args, moduleId: "99" }),
      /可用模块/,
    );
    assert.equal(hits.length, 1);
    const result = await resolveDocsLink(config, { ...args, moduleId: "42" });
    assert.equal(result.status, "unpublished");
    assert.equal(result.url, undefined);
  }));
