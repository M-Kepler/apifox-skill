/** 将两份完整快照拆分成独立的接口、模型及其引用位置。 */
import { isDeepStrictEqual as equal } from "node:util";
import { object, own } from "./diff/compare.mjs";
import { renderDiff } from "./diff/render.mjs";
import { DATA_KEYS, METHODS, references } from "./openapi-refs.mjs";

const record = (v) => object(v) && !Array.isArray(v);
const pointer = (parts) =>
  "#/" +
  parts.map((s) => s.replaceAll("~", "~0").replaceAll("/", "~1")).join("/");
function displayPath(path) {
  const items = [];
  for (let i = 0; i < path.length; i++) {
    if (path[i] === "properties" && i + 1 < path.length) i++;
    items.push(path[i]);
  }
  return items
    .map((k) => (/^\d+$/.test(k) ? "[" + k + "]" : k))
    .join(".")
    .replaceAll(".[", "[");
}

// 输入已经由 prepareSpec 筛过。覆盖的粒度与导入回读一致，不能把省略的路径当删除。
export function projectAfterImport(before, spec) {
  const result = { ...before };
  if (Object.keys(spec.paths).length) {
    const paths = Object.assign(Object.create(null), before.paths);
    for (const [url, item] of Object.entries(spec.paths))
      paths[url] = { ...paths[url], ...item };
    result.paths = { ...paths };
  }
  if (Object.keys(spec.components.schemas).length) {
    result.components = {
      ...before.components,
      schemas: { ...before.components?.schemas, ...spec.components.schemas },
    };
  }
  return result;
}

const sensitive =
  /authorization|cookie|token|secret|password|passwd|api[-_]?key|security[-_]?key/i;

// 对示例、默认值以及凭据内容做脱敏，不抹掉名为 password 等字段的 schema。
function masker(token) {
  const replacements = new Map();
  const hide = (value) => {
    const key = JSON.stringify(value);
    if (!replacements.has(key))
      replacements.set(key, "[REDACTED " + (replacements.size + 1) + "]");
    return replacements.get(key);
  };
  const clean = (s) => {
    if (token) s = s.replaceAll(token, () => hide(token));
    return s.replace(
      /(?:afxp_|afpp_|afs-)[a-zA-Z0-9._~-]+|Bearer\s+[^\s,;'"]+/gi,
      hide,
    );
  };
  function mask(value, secret = false, headerMap = false) {
    if (secret && value !== undefined && !object(value)) return hide(value);
    if (typeof value === "string") return clean(value);
    if (!object(value)) return value;
    if (Array.isArray(value)) return value.map((v) => mask(v, secret));
    const parameter =
      ["header", "cookie"].includes(value.in) ||
      (typeof value.name === "string" && sensitive.test(value.name));
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => {
        const headers = key.toLowerCase() === "headers";
        const field = headerMap || sensitive.test(key) || headers;
        const sample = DATA_KEYS.has(key) || key === "value";
        const redact =
          (secret || parameter) &&
          (sample || (!object(child) && key.toLowerCase().startsWith("x-")));
        const nestedSecret = field || (object(child) && (parameter || secret));
        return [
          clean(key),
          redact ? hide(child) : mask(child, nestedSecret, headers),
        ];
      }),
    );
  }
  return mask;
}

const LABELS = {
  schemas: "数据模型",
  responses: "返回响应",
  requestBody: "请求体",
  parameters: "请求参数",
  info: "基本信息",
};
function groupLabel(path) {
  const [top, location, method, section] = path;
  if (top === "components" && path.length === 3)
    return (own(LABELS, location) || location) + " / " + method;
  if (top === "paths" && METHODS.has(method)) {
    return (
      method.toUpperCase() +
      " " +
      location +
      (section ? " / " + (own(LABELS, section) || section) : "")
    );
  }
  return path.map((key) => own(LABELS, key) || key).join(" / ") || "JSON 对象";
}

// 新增或删除最后一条路径时，也要把 Method + Path 明确标在标题上。
function partition(before, after, openapi) {
  const groups = [];
  function split(a, b, path) {
    if (equal(a, b)) return;
    const [top, , method] = path;
    const deep =
      openapi &&
      (path.length === 0 ||
        (top === "components" && path.length <= 2) ||
        (top === "paths" &&
          (path.length < 3 ||
            (path.length === 3 && METHODS.has(method) && a && b))));
    if (
      deep &&
      record(a === undefined ? {} : a) &&
      record(b === undefined ? {} : b)
    ) {
      const keys = new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})]);
      if (keys.size) {
        for (const k of keys)
          split(own(a ?? {}, k), own(b ?? {}, k), [...path, k]);
        return;
      }
    }
    groups.push({
      label: groupLabel(path),
      ref: path.length ? pointer(path) : "#",
      before: a,
      after: b,
    });
  }
  split(before, after, []);
  return groups;
}

// 只沿本地组件引用展开。每个请求或响应位置独立去重，循环引用不会无限展开。
function findRefs(spec, groups) {
  const targets = new Map(
    groups
      .map((g, i) => [g.ref, i])
      .filter(([ref]) => ref.startsWith("#/components/")),
  );
  const result = new Map();
  const cache = new Map();
  if (!targets.size) return result;
  function inspect(body, where, links) {
    const queue = new Set(references(body));
    for (const ref of queue) {
      if (typeof ref !== "string" || !ref.startsWith("#/components/")) continue;
      const index = targets.get(ref);
      if (index !== undefined) links.push({ index, where });
      if (!cache.has(ref)) {
        let item = spec;
        for (const k of ref.slice(2).split("/")) {
          if (!object(item)) break;
          item = own(item, k.replaceAll("~1", "/").replaceAll("~0", "~"));
        }
        cache.set(ref, references(item));
      }
      for (const child of cache.get(ref)) queue.add(child);
    }
  }
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    if (!record(item)) continue;
    for (const [key, op] of Object.entries(item)) {
      if (!METHODS.has(key) || !record(op)) continue;
      const hits = [];
      inspect(item.parameters, "路径参数", hits);
      for (const [section, body] of Object.entries(op)) {
        if (section === "responses" && record(body)) {
          for (const [code, response] of Object.entries(body))
            inspect(response, "返回响应 / " + code, hits);
        } else inspect(body, own(LABELS, section) || section, hits);
      }
      const method = key.toUpperCase();
      if (hits.length)
        result.set(method + " " + path, {
          method,
          path,
          summary: op.summary,
          hits,
        });
    }
  }
  return result;
}

function mergeRefs(old, current) {
  return Array.from(new Set([...current.keys(), ...old.keys()]), (key) => {
    const prior = old.get(key),
      next = current.get(key);
    const { method, path, summary } = next ?? prior;
    const locations = new Map(),
      positions = new Set();
    for (const { index, where } of [
      ...(next?.hits ?? []),
      ...(prior?.hits ?? []),
    ]) {
      if (!locations.has(index)) locations.set(index, new Set());
      locations.get(index).add(where);
      positions.add(where);
    }
    const label = prior && next ? "" : prior ? "修改前引用 · " : "新增引用 · ";
    return {
      tag: method,
      name: path,
      summary,
      caption: label + [...positions].join(" · "),
      locations: Array.from(locations, ([index, parts]) => ({
        index,
        where: [...parts].join(" · "),
      })),
    };
  });
}

export function renderPreview(
  before,
  after,
  {
    token,
    identity = "",
    leftName = "线上定义",
    rightName = "拟更新定义",
  } = {},
) {
  const openapi = Boolean(before?.openapi && after?.openapi);
  const groups = partition(before, after, openapi);
  const links = openapi
    ? mergeRefs(findRefs(before, groups), findRefs(after, groups))
    : [];
  const mask = masker(token);
  const title = openapi
    ? before.info?.title || after.info?.title || "OpenAPI"
    : "JSON";
  // 只有展示数据经过脱敏，写入和并发检查始终使用原始快照。
  return renderDiff({
    title: mask(String(title)),
    leftName: mask(leftName),
    rightName: mask(rightName),
    caption: mask(identity || (openapi ? "OpenAPI " + before.openapi : "JSON")),
    // 分组拆开了父节点，仍要保留组件名和响应头对应的脱敏上下文。
    groups: groups.map(({ label, ref, before, after }) => {
      const secret =
        ref.startsWith("#/components/headers/") ||
        sensitive.test(ref.split("/").at(-1));
      return {
        label: mask(label),
        ref: mask(ref),
        before: mask(before, secret),
        after: mask(after, secret),
      };
    }),
    links: mask(links),
    heading: "引用接口",
    fieldName: openapi ? displayPath : undefined,
  });
}
