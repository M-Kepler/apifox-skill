import { createHash } from "node:crypto";
import { prepareRequest } from "./request.mjs";
import { jsonPath } from "./suite-checks.mjs";

// 计划只接收声明式请求。固定方法和路径，动态值只能进入参数、正文和 JSON 预期值。
const namePattern = /^[A-Za-z_][\w-]*$/;
const inputKeys = [
  "id",
  "method",
  "path",
  "pathParams",
  "query",
  "body",
  "assertions",
  "extract",
  "dependsOn",
];
const assertionKeys = new Map([
  ["http_status", ["type", "equals"]],
  ["json_path", ["type", "path", "equals"]],
  ["array_length", ["type", "path", "min", "max", "equals"]],
  ["openapi_schema", ["type"]],
]);

// 拒绝拼错的字段，避免漏掉断言、参数或依赖。
function object(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected an object");
  if (allowed && Object.keys(value).some((k) => !allowed.includes(k)))
    throw new Error("Unknown plan field");
  return value;
}

// 预检也遍历相同的变量，保证未定义或前向引用在首次发送前被发现。
function substitute(value, resolve) {
  if (Array.isArray(value)) return value.map((v) => substitute(v, resolve));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substitute(v, resolve)]),
    );
  if (typeof value !== "string" || !value.includes("{{")) return value;
  const name = /^\{\{([a-zA-Z_][\w-]*)\}\}$/.exec(value)?.[1];
  if (!name) throw new Error("Expected a full {{variable}} value");
  return resolve(name);
}

// 重复 Query 保留输入顺序，路径参数必须与模板严格一致。
function encodeParams(params, path) {
  const entries = Object.entries(object(params));
  const keys = [
    ...new Set([...(path ?? "").matchAll(/\{([^{}]+)\}/g)].map((m) => m[1])),
  ];
  if (
    path &&
    (entries.length !== keys.length ||
      keys.some((k) => !Object.hasOwn(params, k)))
  )
    throw new Error("Path parameters do not match template");
  return entries.flatMap(([k, v]) => {
    const values = !path && Array.isArray(v) ? v : [v];
    if (!k || k.includes("=") || !values.length)
      throw new Error("Invalid parameter");
    return values.map((item) => {
      if (
        !["boolean", "number", "string"].includes(typeof item) ||
        (path && item === "")
      )
        throw new Error("Invalid parameter value");
      return k + "=" + item;
    });
  });
}

// 参数只求值一次，JSON 正文保留数字与布尔类型。
export function buildStep(context, step, resolve) {
  const pathParams = substitute(step.pathParams, resolve);
  const query = substitute(step.query, resolve);
  const body = substitute(step.body, resolve);
  const assertions = step.assertions.map((a) =>
    a.type === "json_path"
      ? { ...a, equals: substitute(a.equals, resolve) }
      : a,
  );
  const request = prepareRequest({
    ...context,
    method: step.method,
    path: step.path,
    pathParams: encodeParams(pathParams, step.path),
    query: encodeParams(query),
    body: JSON.stringify(body),
    literalQuery: true,
  });
  return { request, assertions };
}

// 断言规则本身错误时整批拒绝，不能在写入后才发现。
function validateAssertions(assertions) {
  if (!Array.isArray(assertions)) throw new Error("Expected assertions array");
  let status = false;
  for (const a of assertions) {
    const allowed = assertionKeys.get(a?.type);
    if (!allowed) throw new Error("Unknown assertion");
    object(a, allowed);
    if (a.type === "http_status") {
      if (
        status ||
        !Number.isInteger(a.equals) ||
        a.equals < 100 ||
        a.equals > 599
      )
        throw new Error("Invalid HTTP status assertion");
      status = true;
    }
    if (a.type === "json_path" || a.type === "array_length") jsonPath(a.path);
    if (a.type === "json_path" && !Object.hasOwn(a, "equals"))
      throw new Error("Missing equals");
    if (a.type === "array_length") {
      const bounds = [a.min, a.max, a.equals].filter((v) => v !== undefined);
      if (
        !bounds.length ||
        bounds.some((v) => !Number.isSafeInteger(v) || v < 0) ||
        a.min > a.max ||
        (a.equals !== undefined && bounds.length !== 1)
      )
        throw new Error("Invalid array length");
    }
  }
}

// 保护整批计划和目标身份，包含环境配置变化。标识不代表已得到人工确认。
export function compilePlan(plan, context, { projectId, baseUrl }) {
  const { steps } = object(plan, ["steps"]);
  if (!Array.isArray(steps) || !steps.length)
    throw new Error("A non-empty steps array is required");
  const ids = new Set(),
    producers = new Map();
  const compiled = steps.map((raw, index) => {
    try {
      const step = {
        query: {},
        pathParams: {},
        assertions: [],
        extract: {},
        dependsOn: [],
        ...object(raw, inputKeys),
      };
      const { id, method, path, dependsOn } = step;
      if (typeof id !== "string" || !namePattern.test(id) || ids.has(id))
        throw new Error("Invalid or duplicate step ID");
      if (
        typeof method !== "string" ||
        typeof path !== "string" ||
        !/^\/(?!\/)/.test(path) ||
        /[?#\\\s]/.test(path) ||
        path.split("/").some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment))
      )
        throw new Error("Invalid method or path");
      if (!Array.isArray(dependsOn) || dependsOn.some((d) => !ids.has(d)))
        throw new Error("Expected preceding step dependencies");
      validateAssertions(step.assertions);
      const dependencies = new Set(dependsOn);
      // 仅构造请求以校验文档、环境和头部。预检阶段不执行网络请求。
      buildStep({ ...context, allowWrite: true }, step, (name) => {
        if (!producers.has(name)) throw new Error("Undefined variable");
        dependencies.add(producers.get(name));
        return "sample";
      });
      for (const [name, source] of Object.entries(object(step.extract))) {
        if (!namePattern.test(name) || producers.has(name))
          throw new Error("Invalid or duplicate variable");
        jsonPath(source);
        producers.set(name, id);
      }
      ids.add(id);
      return {
        ...step,
        method: method.toUpperCase(),
        dependsOn: [...dependencies],
      };
    } catch (error) {
      // 远端环境或请求头构造异常可能带入值，只向外报告步骤位置。
      throw new Error(
        "Invalid step " +
          (index + 1) +
          ": " +
          (error.constructor === Error
            ? error.message
            : "invalid request configuration"),
      );
    }
  });
  const previewId = createHash("sha256")
    .update(
      JSON.stringify([
        baseUrl,
        projectId,
        context.moduleId,
        context.serverId,
        context.environments,
        context.spec,
        plan,
      ]),
    )
    .digest("hex");
  return { steps: compiled, previewId };
}
