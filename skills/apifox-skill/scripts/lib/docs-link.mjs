import {
  exportedEndpointId,
  exportProjectOpenAPI,
  listProjectDocsSites,
  resolveProjectModule,
} from "./apifox.mjs";

/** 解码站点 SSR 的索引数据，不执行页面脚本。仅接受已识别的数据布局。 */
export function readDocsState(html) {
  const chunks = html.matchAll(
    /streamController\.enqueue\(("(?:\\.|[^"\\])*")\)/g,
  );
  for (const match of chunks) {
    let table;
    try {
      table = JSON.parse(JSON.parse(match[1]));
    } catch {
      continue;
    }
    if (!Array.isArray(table)) continue;
    const cache = new Map();
    function decode(index) {
      if (index < 0) return undefined;
      if (!Number.isInteger(index) || index >= table.length)
        throw new Error("文档站索引无效");
      if (cache.has(index)) return cache.get(index);
      const value = table[index];
      if (!value || typeof value !== "object") return value;
      const out = Array.isArray(value) ? [] : Object.create(null);
      cache.set(index, out);
      if (Array.isArray(value)) {
        for (const item of value)
          out.push(typeof item === "number" ? decode(item) : item);
      } else {
        for (const [key, item] of Object.entries(value)) {
          if (!/^_\d+$/.test(key)) throw new Error("文档站数据布局未识别");
          const name = decode(Number(key.slice(1)));
          if (typeof name !== "string") throw new Error("文档站字段名无效");
          out[name] = decode(item);
        }
      }
      return out;
    }
    const state = decode(0)?.loaderData?.root?.docsDataState;
    if (state?.docsIdTypeData && state.sidebarTree) return state;
  }
  throw new Error(
    "页面未返回可识别的文档目录，可能需要站点访问授权或部署版本不兼容",
  );
}

function pageURL(value, base) {
  const url = new URL(value, base);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("文档站 URL 必须是无账号、查询参数和片段的 http(s) 地址");
  return url;
}

function pageTitle(html) {
  const raw = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
  const entities = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  };
  return raw
    ?.replace(
      /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
      (text, entity) => {
        const key = entity.toLowerCase();
        if (entities[key]) return entities[key];
        const point = key.startsWith("#x")
          ? parseInt(key.slice(2), 16)
          : Number(key.slice(1));
        return point > 0 && point <= 0x10ffff
          ? String.fromCodePoint(point)
          : text;
      },
    )
    .trim();
}

async function fetchPage(url) {
  // 文档页采用站点自己的访问机制，API 令牌不会发送到文档域名。
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
    headers: { "User-Agent": "apifox-skill/1.0" },
  });
  if (!response.ok)
    throw new Error(`读取文档页失败：HTTP ${response.status}，未跟随重定向`);
  if (!response.headers.get("content-type")?.includes("text/html"))
    throw new Error("文档页响应不是 HTML");
  const html = await response.text();
  const title = pageTitle(html);
  if (!title?.trim()) throw new Error("文档页缺少标题");
  return { state: readDocsState(html), title: title.trim() };
}

function assertSite(state, projectId, siteId) {
  const identity = state.docsIdTypeData;
  if (
    String(identity.projectId) !== projectId ||
    String(identity.onlineId) !== siteId
  )
    throw new Error("文档页的项目或站点身份不匹配");
}

function findEntries(tree, method, path) {
  const entries = [];
  const seen = new Set();
  function visit(node) {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (
      node.type === "apiDetail" &&
      node.method?.toUpperCase() === method &&
      node.path === path &&
      node.to
    )
      entries.push(node);
    for (const value of Object.values(node)) visit(value);
  }
  visit(tree);
  return [
    ...new Map(
      entries.map((node) => [String(node.id) + "|" + node.to, node]),
    ).values(),
  ];
}

/** 项目导出确认身份，站点目录提供原始链接，目标正文完成第二次核验。 */
export async function resolveDocsLink(
  config,
  { method, path, siteId, siteUrl, moduleId = config.moduleId } = {},
) {
  method = String(method || "GET").toUpperCase();
  if (
    ![
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "HEAD",
      "OPTIONS",
      "TRACE",
    ].includes(method)
  )
    throw new Error("HTTP 方法无效");
  if (!path?.startsWith("/") || path.includes("?") || path.includes("#"))
    throw new Error("--path 必须是无查询参数的 OpenAPI 路径");
  if (siteId && !/^\d+$/.test(siteId))
    throw new Error("--site-id 必须是纯数字");
  const { module } = await resolveProjectModule({ ...config, moduleId });
  moduleId = module.id;
  const spec = await exportProjectOpenAPI({ ...config, moduleId });
  const operation = spec.paths?.[path]?.[method.toLowerCase()];
  if (!operation) throw new Error("目标 Method + Path 不存在于该模块");
  const exportedId = exportedEndpointId(operation, config.projectId);
  const allSites = await listProjectDocsSites(config);
  if (
    allSites.some(
      (site) => site.projectId !== config.projectId || !/^\d+$/.test(site.id),
    )
  )
    throw new Error("项目文档站列表的身份无效");
  const available = allSites.filter((site) => site.status === 1);
  const sites = siteId
    ? available.filter((site) => site.id === siteId)
    : available;
  const result = { projectId: config.projectId, moduleId, method, path };
  if (sites.length === 0)
    return {
      status: "unpublished",
      ...result,
      reason: "没有匹配的已发布文档站",
    };
  if (sites.length !== 1 && !siteUrl)
    return { status: "site_selection_required", ...result, sites };
  // 私有部署的站点入口路由已实测；其它域名可通过 --site-url 指定其发布入口。
  const root = siteUrl
    ? pageURL(siteUrl)
    : pageURL(`/apidoc/docs-site/${sites[0].id}`, config.baseUrl);
  let index;
  try {
    index = await fetchPage(root);
  } catch (error) {
    throw new Error(`${error.message}；请核对发布入口，可用 --site-url 指定`);
  }
  const site = sites.find(
    (candidate) => candidate.id === String(index.state.docsIdTypeData.onlineId),
  );
  if (!site) throw new Error("文档入口不属于已选项目的已发布站点");
  assertSite(index.state, config.projectId, site.id);
  const candidates = findEntries(index.state.sidebarTree, method, path);
  const entries = exportedId
    ? candidates.filter((entry) => String(entry.id) === exportedId)
    : candidates;
  if (entries.length === 0)
    return {
      status: "unpublished",
      ...result,
      siteId: site.id,
      reason: "所选模块已有接口，但发布目录中未找到对应接口 ID",
    };
  if (entries.length > 1)
    throw new Error("发布目录中存在多个匹配条目，请指定目标版本的 --site-url");
  const entry = entries[0];
  const endpointId = String(entry.id);
  if (!/^\d+$/.test(endpointId)) throw new Error("发布目录缺少有效接口 ID");
  const target = pageURL(entry.to, root);
  if (target.origin !== root.origin)
    throw new Error("目录条目跳转到其他域名，请核对发布入口");
  if (target.pathname.includes("/web/project/"))
    throw new Error("目录条目指向运行页，不能作为文档链接");
  const page = await fetchPage(target);
  assertSite(page.state, config.projectId, site.id);
  const resource = page.state.resourceData;
  const data = resource?.data;
  if (!exportedId && data?.moduleId == null)
    throw new Error("导出缺少接口 ID 且发布页缺少模块 ID，无法确认归属");
  if (
    resource?.type !== "apiDetail" ||
    String(data?.projectId) !== config.projectId ||
    String(data?.id) !== endpointId ||
    (data.moduleId != null && String(data.moduleId) !== moduleId) ||
    data?.method?.toUpperCase() !== method ||
    data?.path !== path ||
    !data?.name ||
    !page.title.includes(data.name)
  )
    throw new Error("文档页标题、模块、接口 ID 或 Method + Path 核验失败");
  return {
    status: "verified",
    ...result,
    siteId: site.id,
    endpointId,
    title: page.title,
    url: target.href,
  };
}
