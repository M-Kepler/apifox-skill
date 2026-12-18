import { isDeepStrictEqual } from "node:util";

// 仅解析字段与数组下标，禁止将计划内容当成脚本执行。
export function jsonPath(path) {
  if (
    typeof path !== "string" ||
    !/^\$(?:\.[a-zA-Z_][\w-]*|\[(?:0|[1-9]\d*)\])*$/.test(path)
  )
    throw new Error("JSON path must use $.field or [index]");
  return [...path.matchAll(/\.([\w-]+)|\[(\d+)\]/g)].map(
    ([, key, index]) => key ?? Number(index),
  );
}

// JSON null 是可断言的值，与缺少字段区分。
export function readValue(data, path) {
  for (const part of jsonPath(path)) {
    if (
      data === null ||
      typeof data !== "object" ||
      Array.isArray(data) !== (typeof part === "number") ||
      !Object.hasOwn(data, part)
    )
      return undefined;
    data = data[part];
  }
  return data;
}

// 未实现的约束不能被静默忽略。说明性字段不参与完整性判断。
const supported = new Set(
  "type properties required items nullable enum additionalProperties allOf minItems maxItems minLength maxLength minimum maximum title description example default deprecated".split(
    " ",
  ),
);
const kinds = {
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  array: Array.isArray,
  number: Number.isFinite,
  integer: Number.isInteger,
  boolean: (v) => typeof v === "boolean",
  string: (v) => typeof v === "string",
  null: (v) => v === null,
};

// 不支持的契约阻塞当前检查，不能当作服务端返回错误。
class UnsupportedSchema extends Error {}

// 只核验文档内可确定的结构，返回首个不匹配位置，不解析外部模型。
function mismatch(value, schema, spec, at = "$", depth = 0) {
  if (depth > 64 || !kinds.object(schema))
    throw new UnsupportedSchema(at + " invalid or recursive schema");
  if (Object.hasOwn(schema, "$ref")) {
    const name = /^#\/components\/schemas\/([^/]+)$/
      .exec(schema.$ref)?.[1]
      ?.replaceAll("~1", "/")
      .replaceAll("~0", "~");
    if (
      !name ||
      !Object.hasOwn(spec.components?.schemas ?? {}, name) ||
      Object.keys(schema).some(
        (k) => !["$ref", "description", "title"].includes(k),
      )
    )
      throw new UnsupportedSchema(at + " unsupported reference");
    return mismatch(value, spec.components.schemas[name], spec, at, depth + 1);
  }
  const unsupported = Object.keys(schema).find(
    (k) => !supported.has(k) && !k.startsWith("x-"),
  );
  if (unsupported)
    throw new UnsupportedSchema(at + " unsupported keyword " + unsupported);
  if (
    schema.type !== undefined &&
    (typeof schema.type !== "string" || !Object.hasOwn(kinds, schema.type))
  )
    throw new UnsupportedSchema(at + " unsupported type");
  if (schema.enum && !schema.enum.some((v) => isDeepStrictEqual(v, value)))
    return at + " enum";
  if (
    value === null &&
    schema.nullable === true &&
    spec.openapi?.startsWith("3.0") &&
    schema.type
  )
    return;
  if (schema.type !== undefined && !kinds[schema.type](value))
    return at + " type";
  // 合并模型的每个分支都要满足。
  for (const branch of schema.allOf ?? []) {
    const reason = mismatch(value, branch, spec, at, depth + 1);
    if (reason) return reason;
  }
  if (kinds.object(value)) {
    for (const key of schema.required ?? [])
      if (!Object.hasOwn(value, key)) return at + "." + key + " required";
    for (const [key, child] of Object.entries(value)) {
      const props = schema.properties ?? {};
      const rule = Object.hasOwn(props, key)
        ? props[key]
        : schema.additionalProperties;
      if (rule === false) return at + " additional property";
      if (rule !== undefined && rule !== true) {
        const reason = mismatch(child, rule, spec, at + "." + key, depth + 1);
        if (reason) return reason;
      }
    }
  }
  if (Array.isArray(value)) {
    if (value.length < schema.minItems || value.length > schema.maxItems)
      return at + " item count";
    if (schema.items !== undefined)
      for (const [index, item] of value.entries()) {
        const reason = mismatch(
          item,
          schema.items,
          spec,
          at + "[" + index + "]",
          depth + 1,
        );
        if (reason) return reason;
      }
  }
  if (
    typeof value === "number" &&
    (value < schema.minimum || value > schema.maximum)
  )
    return at + " range";
  if (
    typeof value === "string" &&
    ([...value].length < schema.minLength ||
      [...value].length > schema.maxLength)
  )
    return at + " length";
}

// 根据实际 HTTP 状态和媒体类型选择对应的响应模型。
function schemaMismatch(spec, result) {
  const responses =
    spec.paths[result.path][result.method.toLowerCase()].responses;
  const response =
    responses?.[result.status] ??
    responses?.[Math.floor(result.status / 100) + "XX"] ??
    responses?.default;
  const type = result.contentType.split(";")[0].trim().toLowerCase();
  const schema = response?.content?.[type]?.schema;
  if (!schema) throw new UnsupportedSchema("No matching response schema");
  return mismatch(result.data, schema, spec);
}

// 无显式状态断言时默认只接受 2xx。负向用例可明确指定错误状态。
export function checkResponse(assertions, { result, isJson }, spec) {
  const checks = [];
  if (!assertions.some((a) => a.type === "http_status"))
    checks.push({
      type: "http_status",
      expected: "2xx",
      actual: result.status,
      passed: result.status >= 200 && result.status < 300,
    });
  for (const { type, path, equals, min, max } of assertions) {
    if (type === "http_status") {
      checks.push({
        type,
        expected: equals,
        actual: result.status,
        passed: result.status === equals,
      });
      continue;
    }
    if (!isJson) {
      checks.push({
        type,
        path,
        passed: result.truncated ? null : false,
        reason: result.truncated ? "JSON truncated" : "Complete JSON required",
      });
      continue;
    }
    if (type === "openapi_schema") {
      try {
        const reason = schemaMismatch(spec, result);
        checks.push({ type, passed: !reason, reason });
      } catch (error) {
        if (!(error instanceof UnsupportedSchema)) throw error;
        checks.push({ type, passed: null, reason: error.message });
      }
      continue;
    }
    const value = readValue(result.data, path);
    if (type === "json_path") {
      checks.push({
        type,
        path,
        expected: equals,
        actual: value,
        passed: isDeepStrictEqual(value, equals),
      });
    } else {
      const actual = Array.isArray(value) ? value.length : undefined;
      const passed =
        actual !== undefined &&
        (equals === undefined || actual === equals) &&
        actual >= (min ?? 0) &&
        actual <= (max ?? Infinity);
      checks.push({
        type,
        path,
        expected: { equals, min, max },
        actual,
        passed,
      });
    }
  }
  return checks;
}
