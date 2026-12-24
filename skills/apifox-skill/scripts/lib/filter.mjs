/** 按 Apifox 目录（x-apifox-folder）或 OpenAPI 标签筛选缓存文档中的接口。 */

import { METHODS } from "./openapi-refs.mjs";

function cleanQuery(value) {
  return String(value ?? "")
    .trim()
    .replace(/\/+$/, "");
}

/** 目录与标签都可能带层级，指定父级时包含其子级。 */
function matchesScope(value, query) {
  return value === query || value.startsWith(`${query}/`);
}

/** 接口所属目录；operation 未声明时回退到路径级声明。 */
export function folderOf(pathItem, operation) {
  const folder = operation?.["x-apifox-folder"] ?? pathItem?.["x-apifox-folder"];
  return typeof folder === "string" ? folder.trim() : "";
}

/** 接口标签，只保留字符串项。 */
export function tagsOf(operation) {
  return Array.isArray(operation?.tags)
    ? operation.tags.filter((tag) => typeof tag === "string")
    : [];
}

/**
 * 过滤 paths：同一类多个值之间为“或”，目录与标签同时指定时取交集。
 * 仅保留命中的 HTTP 方法及所在路径，保留路径级属性和 paths 以外的内容。
 *
 * @param {object} spec
 * @param {{ folders?: string[], tags?: string[] }} [scope]
 */
export function filterSpecPaths(spec, { folders = [], tags = [] } = {}) {
  const wantedFolders = [...new Set(folders.map(cleanQuery).filter(Boolean))];
  const wantedTags = [...new Set(tags.map(cleanQuery).filter(Boolean))];
  if (folders.length > 0 && wantedFolders.length === 0)
    throw new Error("目录筛选值不能为空");
  if (tags.length > 0 && wantedTags.length === 0)
    throw new Error("标签筛选值不能为空");

  const availableFolders = new Set();
  const availableTags = new Set();
  const paths = {};
  let matchedPaths = 0;
  let matchedOperations = 0;
  let totalPaths = 0;

  for (const [url, pathItem] of Object.entries(spec?.paths ?? {})) {
    totalPaths++;
    const kept = {};
    let keptInPath = 0;
    for (const [key, value] of Object.entries(pathItem ?? {})) {
      if (!METHODS.has(key.toLowerCase())) {
        kept[key] = value;
        continue;
      }
      const operation = value;
      const folder = folderOf(pathItem, operation);
      const operationTags = tagsOf(operation);
      if (folder) availableFolders.add(folder);
      for (const tag of operationTags) availableTags.add(tag);

      const folderOk =
        wantedFolders.length === 0 ||
        wantedFolders.some((query) => matchesScope(folder, query));
      const tagOk =
        wantedTags.length === 0 ||
        operationTags.some((tag) =>
          wantedTags.some((query) => matchesScope(tag, query)),
        );
      if (!folderOk || !tagOk) continue;
      kept[key] = value;
      keptInPath++;
    }
    if (keptInPath > 0) {
      paths[url] = kept;
      matchedPaths++;
      matchedOperations += keptInPath;
    }
  }

  return {
    spec: { ...spec, paths },
    matchedPaths,
    matchedOperations,
    totalPaths,
    availableFolders: [...availableFolders].sort(),
    availableTags: [...availableTags].sort(),
  };
}
