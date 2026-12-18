/** 导入和预览共用同一套方法和引用识别规则。 */
export const METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "trace",
]);
export const DATA_KEYS = new Set([
  "example",
  "examples",
  "default",
  "enum",
  "const",
]);
export const SCHEMA_MAP_KEYS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "schemas",
  "responses",
  "content",
  "headers",
  "paths",
]);

/** 遍历 schema，跳过示例数据；示例中的 $ref 不代表模型引用。 */
export function references(value, isMap = false) {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    if (isMap) return references(child);
    if (key === "$ref") return [child];
    return DATA_KEYS.has(key)
      ? []
      : references(child, SCHEMA_MAP_KEYS.has(key));
  });
}

/** 只接受内置 schema 引用，引用定义必须一并提供，避免导入时展开或丢失。 */
export function schemaName(ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/"))
    throw new Error("引用必须指向本文件 components.schemas");
  return ref
    .slice("#/components/schemas/".length)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
}
