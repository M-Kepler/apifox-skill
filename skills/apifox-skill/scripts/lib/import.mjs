/** OpenAPI 导入流程：限定变更集合、保存证据、检查并发修改，再写入并回读。 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { SKILL_ROOT, envValue } from "./config.mjs";
import { exportProjectOpenAPI, importProjectOpenAPI } from "./apifox.mjs";
import { planMultiContent, repairMultiContent } from "./multicontent.mjs";

import {
  preserveMultipartProse,
  planMultipart,
  repairMultipart,
} from "./multipart.mjs";

const METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "trace",
]);
const GENERATED_KEYS = new Set([
  "x-apifox-orders",
  "x-apifox-ignore-properties",
  "x-apifox-folder",
]);
const DATA_KEYS = new Set(["example", "examples", "default", "enum", "const"]);
const SCHEMA_MAP_KEYS = new Set([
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
function references(value, isMap = false) {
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
function schemaName(ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/components/schemas/"))
    throw new Error("引用必须指向本文件 components.schemas");
  return ref
    .slice("#/components/schemas/".length)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");
}

function operations(spec) {
  return Object.entries(spec.paths ?? {}).flatMap(([url, item]) =>
    Object.keys(item)
      .filter((method) => METHODS.has(method))
      .map((method) => `${method.toUpperCase()} ${url}`),
  );
}

/** 默认只导入模型；显式启用接口写入后才保留 paths。 */
function prepareSpec(source, schemaNames, includeEndpoints) {
  if (
    !source ||
    typeof source !== "object" ||
    !/^3\./.test(source.openapi) ||
    !source.info?.title ||
    !source.info?.version
  )
    throw new Error("输入必须是包含 info 的 OpenAPI 3 JSON");
  if (includeEndpoints) {
    const extra = Object.entries(source.components ?? {}).some(
      ([key, value]) => key !== "schemas" && Object.keys(value ?? {}).length,
    );
    const security =
      source.security?.length ||
      Object.values(source.paths ?? {}).some((item) =>
        Object.values(item).some((op) => op?.security?.length),
      );
    if (extra || security)
      throw new Error(
        "接口导入仅支持 schemas 组件和内联参数，不支持 security 或其他组件引用",
      );
  }
  const spec = structuredClone({
    openapi: source.openapi,
    info: source.info,
    paths: source.paths ?? {},
    components: source.components,
  });
  if (!includeEndpoints) {
    spec.paths = {};
    delete spec.webhooks;
    delete spec.security;
  }
  const available = spec.components?.schemas ?? {};
  const selected = new Set(
    schemaNames.length ? schemaNames : Object.keys(available),
  );
  const queue = [...selected];
  if (includeEndpoints)
    for (const ref of references(spec.paths)) queue.push(schemaName(ref));
  for (let i = 0; i < queue.length; i++) {
    const name = queue[i];
    if (!Object.hasOwn(available, name))
      throw new Error(`引用或选择的模型不存在：${name}`);
    selected.add(name);
    for (const ref of references(available[name])) {
      const child = schemaName(ref);
      if (!selected.has(child)) {
        selected.add(child);
        queue.push(child);
      }
    }
  }
  spec.components = {
    schemas: Object.fromEntries(
      [...selected].map((name) => [name, available[name]]),
    ),
  };
  if (!selected.size && !operations(spec).length)
    throw new Error("没有可导入的数据模型或接口");
  return spec;
}

/** 沿已有引用计算受影响接口，不要求重写这些接口。 */
function affectedEndpoints(before, names) {
  function reaches(value, seen = new Set()) {
    return references(value).some((ref) => {
      if (!ref.startsWith("#/components/schemas/")) return false;
      const name = schemaName(ref);
      if (names.has(name)) return true;
      if (seen.has(name)) return false;
      seen.add(name);
      return reaches(before.components?.schemas?.[name], seen);
    });
  }
  return Object.entries(before.paths ?? {}).flatMap(([url, item]) =>
    Object.entries(item)
      .filter(([method, value]) => METHODS.has(method) && reaches(value))
      .map(([method]) => `${method.toUpperCase()} ${url}`),
  );
}

function changes(incoming, existing) {
  return {
    created: Object.keys(incoming).filter(
      (name) => !Object.hasOwn(existing, name),
    ),
    updated: Object.keys(incoming).filter((name) =>
      Object.hasOwn(existing, name),
    ),
  };
}

/** Apifox 自动添加的显示顺序等字段不影响 JSON 结构，其余字段必须精确匹配。 */
function canonical(value, isMap = false) {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          isMap || (!GENERATED_KEYS.has(key) && key !== "x-proto-field"),
      )
      .map(([key, child]) => [
        key,
        !isMap && DATA_KEYS.has(key)
          ? child
          : canonical(child, !isMap && SCHEMA_MAP_KEYS.has(key)),
      ]),
  );
}

/** 参数对象的 required:false 可被服务端省略，schema.required 不适用此规则。 */
function normalizeParameter(parameter) {
  const copy = structuredClone(parameter);
  if (
    ["header", "query", "cookie"].includes(copy.in) &&
    copy.required === false
  )
    delete copy.required;
  normalizeExamples(copy);
  for (const media of Object.values(copy.content ?? {}))
    normalizeExamples(media);
  return copy;
}

/** 只处理 OpenAPI Example Object 的标题，绝不进入 value 业务数据。 */
function normalizeExamples(container) {
  for (const [name, example] of Object.entries(container.examples ?? {})) {
    if (example && typeof example === "object" && example.summary === name)
      delete example.summary;
  }
}

/** 所有已有接口均有同名头，且可选定义至少被两个接口使用，才允许继承。
 * 旧接口可对公共头另设必填等约束，不能因此接纳任意新定义。
 */
function sharedHeaders(before) {
  const headers = Object.values(before.paths ?? {}).flatMap((item) =>
    Object.entries(item)
      .filter(([method]) => METHODS.has(method))
      .map(([, op]) =>
        (op.parameters ?? [])
          .filter((p) => p.in === "header")
          .map(normalizeParameter),
      ),
  );
  if (headers.length < 2) return [];
  const candidates = [];
  for (const candidate of headers.flat()) {
    if (
      candidate.required === true ||
      candidates.some((p) => equal(p, candidate))
    )
      continue;
    const everywhere = headers.every((params) =>
      params.some((p) => p.name === candidate.name),
    );
    const occurrences = headers.filter((params) =>
      params.some((p) => equal(p, candidate)),
    ).length;
    if (everywhere && occurrences >= 2) candidates.push(candidate);
  }
  return candidates;
}

/** 仅规范化目标 operation 的已知默认值；非目标内容仍逐字比较。 */
function normalizeOperation(operation, allowEmptySecurity) {
  const copy = canonical(structuredClone(operation));
  delete copy["x-run-in-apifox"];
  if (copy.deprecated === false) delete copy.deprecated;
  // 根级有认证时，security:[] 会关闭认证，不能视作缺省值。
  if (
    allowEmptySecurity &&
    Array.isArray(copy.security) &&
    !copy.security.length
  )
    delete copy.security;
  if (copy.parameters)
    copy.parameters = copy.parameters.map(normalizeParameter);
  if (copy.parameters?.length === 0) delete copy.parameters;
  const body = copy.requestBody;
  if (body?.required === false) delete body.required;
  for (const media of Object.values(body?.content ?? {}))
    normalizeExamples(media);
  for (const response of Object.values(copy.responses ?? {})) {
    if (
      response.headers &&
      !Array.isArray(response.headers) &&
      typeof response.headers === "object" &&
      Object.keys(response.headers).length === 0
    )
      delete response.headers;
    // 响应显示名和顺序由 Apifox 生成，不能把同名 schema 属性或示例数据忽略。
    delete response["x-apifox-name"];
    delete response["x-apifox-ordering"];
    for (const media of Object.values(response.content ?? {}))
      normalizeExamples(media);
  }
  return copy;
}

/** 从实际参数中剔除有历史证据、且输入未显式声明的公共头。 */
function verifyOperation(
  expected,
  actual,
  common,
  allowEmptySecurity,
  pathParameters,
) {
  if (!actual || typeof actual !== "object") return false;
  const wanted = normalizeOperation(expected, allowEmptySecurity);
  const received = normalizeOperation(actual, allowEmptySecurity);
  if (received.parameters) {
    const consumed = new Set();
    received.parameters = received.parameters.filter((param) => {
      const explicit = [...(wanted.parameters ?? []), ...pathParameters].some(
        (item) => item.in === param.in && item.name === param.name,
      );
      const index = common.findIndex((item) => equal(item, param));
      if (explicit || index < 0 || consumed.has(param.name)) return true;
      consumed.add(param.name);
      return false;
    });
    if (!received.parameters.length) delete received.parameters;
  }
  return equal(wanted, received);
}

/** 目标接口允许已证实的默认值差异，其余 operation、path 字段严格不变。 */
function verifyPaths(before, after, spec) {
  const expected = structuredClone(before.paths ?? {});
  const actual = structuredClone(after.paths ?? {});
  const common = sharedHeaders(before).map((header) => canonical(header));
  for (const [url, item] of Object.entries(spec.paths ?? {})) {
    expected[url] = { ...expected[url], ...item };
    for (const [method, operation] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      if (
        !verifyOperation(
          operation,
          actual[url]?.[method],
          common,
          !before.security?.length,
          expected[url].parameters ?? [],
        )
      )
        throw new Error(
          `回读验证失败：接口 ${method.toUpperCase()} ${url} 与预期不符`,
        );
      // 只把已验证的目标换成期望值，再严格比较完整 paths，避免忽略非目标元数据。
      actual[url][method] = structuredClone(operation);
    }
  }
  if (!equal(expected, actual))
    throw new Error("回读验证失败：非目标接口或路径字段发生变更");
}

/** 校验回读结果的模型集合、目标内容及所有不在写入范围内的字段。 */
function verifyReadback(before, after, spec, includeEndpoints) {
  const wanted = spec.components.schemas;
  const schemas = after.components?.schemas ?? {};
  const expectedNames = [
    ...new Set([
      ...Object.keys(before.components?.schemas ?? {}),
      ...Object.keys(wanted),
    ]),
  ].sort();
  if (!equal(Object.keys(schemas).sort(), expectedNames))
    throw new Error("回读验证失败：数据模型集合不符，可能存在同名匹配冲突");
  for (const [name, expected] of Object.entries(wanted)) {
    if (!equal(canonical(schemas[name]), canonical(expected)))
      throw new Error(`回读验证失败：模型 ${name} 与输入不符`);
  }
  for (const [name, value] of Object.entries(
    before.components?.schemas ?? {},
  )) {
    if (!Object.hasOwn(wanted, name) && !equal(schemas[name], value))
      throw new Error(`回读验证失败：非目标模型 ${name} 发生变更`);
  }
  if (!includeEndpoints) {
    if (!equal(before.paths, after.paths))
      throw new Error("回读验证失败：非目标接口发生变更");
  } else {
    verifyPaths(before, after, spec);
  }
  const rest = (value) => {
    const copy = structuredClone(value);
    delete copy.paths;
    if (copy.components) delete copy.components.schemas;
    if (copy.components && !Object.keys(copy.components).length)
      delete copy.components;
    return copy;
  };
  if (!equal(rest(before), rest(after)))
    throw new Error("回读验证失败：非目标项目字段发生变更");
}

// OpenAPI 3.0 把 3.1 的单类型加 null 表示成 nullable。只匹配成对的 Schema 节点。
function alignNullable(schema, exported) {
  if (!schema || !exported) return;
  if (
    Array.isArray(schema.type) &&
    schema.type.length === 2 &&
    schema.type.includes("null") &&
    !Object.hasOwn(schema, "nullable") &&
    exported.nullable === true &&
    schema.type.find((type) => type !== "null") === exported.type
  ) {
    schema.type = exported.type;
    schema.nullable = true;
  }
  for (const [key, field] of Object.entries(schema.properties ?? {}))
    alignNullable(field, exported.properties?.[key]);
  alignNullable(schema.items, exported.items);
}

// 先校验整个项目，再定点补写，避免请求结构或其它资源已发生变化时继续修改。
async function verifyEndpointImport(
  before,
  after,
  spec,
  connection,
  save,
  read,
) {
  const projected = structuredClone(spec);
  const plans = [];
  const mediaPlans = [];
  for (const [url, item] of Object.entries(projected.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!METHODS.has(method)) continue;
      const actual = after.paths?.[url]?.[method];
      const mediaPlan = planMultiContent(
        operation,
        actual,
        connection.projectId,
        method,
        url,
      );
      if (mediaPlan) mediaPlans.push(mediaPlan);
      const plan = planMultipart(
        operation,
        actual,
        connection.projectId,
        method,
        url,
      );
      if (!plan) continue;
      if (spec.openapi.startsWith("3.1.") && after.openapi.startsWith("3.0.")) {
        for (const [code, response] of Object.entries(
          operation.responses ?? {},
        ))
          for (const [type, media] of Object.entries(response.content ?? {}))
            alignNullable(
              media.schema,
              actual.responses?.[code]?.content?.[type]?.schema,
            );
      }
      plans.push(plan);
    }
  }
  if (!plans.length && !mediaPlans.length) {
    verifyReadback(before, after, projected, true);
    return { multipart: [], multiContent: [] };
  }
  const initial = structuredClone(after);
  // 只在已确认的合并位置放回完整媒体列表，其余项目内容仍先通过严格校验。
  for (const plan of mediaPlans)
    for (const response of plan.responses)
      initial.paths[plan.url][plan.method].responses[response.code].content =
        structuredClone(response.content);
  for (const plan of plans) {
    const operation = initial.paths[plan.url][plan.method];
    for (const name of plan.placeholders)
      delete operation.requestBody.content["multipart/form-data"].schema
        .properties[name].example;
  }
  verifyReadback(before, initial, projected, true);
  if (mediaPlans.length) {
    save("multicontent-plan.json", mediaPlans);
    if (!equal(after, await read())) throw new Error("多媒体修复前项目已变更");
    for (const plan of mediaPlans)
      await repairMultiContent(
        connection,
        plan,
        after.paths[plan.url][plan.method],
        save,
      );
  }
  save("multipart-plan.json", plans);
  for (const plan of plans) {
    const actual = after.paths[plan.url][plan.method];
    await repairMultipart(connection, plan, actual, save);
    projected.paths[plan.url][plan.method].description = plan.description;
  }
  const final = await read();
  save("after.json", final);
  verifyReadback(before, final, projected, true);
  return {
    multipart: plans.map(({ method, url, omitted }) => ({
      method,
      url,
      omitted,
    })),
    multiContent: mediaPlans.map(({ method, url, responses }) => ({
      method,
      url,
      responses: responses.map(({ code, content }) => ({
        code,
        mediaTypes: Object.keys(content),
      })),
    })),
  };
}

/** 每次调用生成独立目录，失败时不清理，便于检查实际写入状态。 */
export async function syncProjectOpenAPI({
  projectId,
  token,
  baseUrl,
  spec: source,
  workDir,
  allowWrite = false,
  includeEndpoints = false,
  schemaNames = [],
  schemaBehavior = "OVERWRITE_EXISTING",
}) {
  if (!/^\d+$/.test(projectId)) throw new Error("projectId 必须是纯数字");
  if (schemaBehavior !== "OVERWRITE_EXISTING")
    throw new Error("模型覆盖方式仅支持 OVERWRITE_EXISTING");
  const spec = prepareSpec(source, schemaNames, includeEndpoints);
  const root =
    workDir ||
    envValue("APIFOX_WORK_DIR") ||
    (envValue("AI_WORKDIR")
      ? path.join(envValue("AI_WORKDIR"), "skill", "apifox-skill")
      : path.join(SKILL_ROOT, ".output"));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(path.resolve(root), "import-"));
  const save = (name, data) =>
    writeFileSync(
      path.join(dir, name),
      `${JSON.stringify(data, null, 2).replaceAll(token, "[REDACTED]")}\n`,
      { mode: 0o600 },
    );
  const read = () => exportProjectOpenAPI({ projectId, token, baseUrl });
  let importStarted = false;
  try {
    const before = await read();
    save("before.json", before);
    for (const [url, item] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(item))
        if (METHODS.has(method))
          preserveMultipartProse(operation, before.paths?.[url]?.[method]);
    }
    save("input.json", spec);
    const plan = {
      schemas: changes(
        spec.components.schemas,
        before.components?.schemas ?? {},
      ),
      endpoints: operations(spec),
      affectedEndpoints: affectedEndpoints(
        before,
        new Set(Object.keys(spec.components.schemas)),
      ),
    };
    save("plan.json", plan);
    if (!allowWrite)
      return { status: "preview", workDir: dir, projectId, plan };
    // 写入前重新读取，避免覆盖准备期间其他人的编辑；不自动重试写请求。
    if (!equal(before, await read()))
      throw new Error("写入前检测到远端变更，请重新预览");
    const options = {
      endpointOverwriteBehavior: includeEndpoints
        ? "OVERWRITE_EXISTING"
        : "KEEP_EXISTING",
      schemaOverwriteBehavior: schemaBehavior,
      updateFolderOfChangedEndpoint: false,
      prependBasePath: false,
      deleteUnmatchedResources: false,
    };
    importStarted = true;
    const result = await importProjectOpenAPI({
      projectId,
      token,
      baseUrl,
      spec,
      options,
    });
    save("import-result.json", result);
    const counters = result.data.counters;
    const endpointUpdated = Object.entries(spec.paths ?? {}).reduce(
      (count, [url, item]) =>
        count +
        Object.keys(item).filter(
          (method) =>
            METHODS.has(method) &&
            Object.hasOwn(before.paths?.[url] ?? {}, method),
        ).length,
      0,
    );
    const expected = {
      schemaCreated: plan.schemas.created.length,
      schemaUpdated: plan.schemas.updated.length,
      endpointCreated: plan.endpoints.length - endpointUpdated,
      endpointUpdated,
    };
    const after = await read();
    save("after.json", after);
    if (
      Object.entries(expected).some(([key, value]) => counters[key] !== value)
    )
      throw new Error("导入统计与计划不符，需检查模型匹配和覆盖范围");
    let repairs = { multipart: [], multiContent: [] };
    if (includeEndpoints)
      repairs = await verifyEndpointImport(
        before,
        after,
        spec,
        { projectId, token, baseUrl },
        save,
        read,
      );
    else verifyReadback(before, after, spec, false);
    const report = {
      status: "verified",
      workDir: dir,
      projectId,
      plan,
      counters,
      ...(repairs.multipart.length ? { multipart: repairs.multipart } : {}),
      ...(repairs.multiContent.length
        ? { multiContent: repairs.multiContent }
        : {}),
    };
    save("report.json", report);
    return report;
  } catch (error) {
    if (error.result) save("import-result.json", error.result);
    // 即使导入部分失败，也尽力回读已生效内容；不会重发写请求。
    if (importStarted) {
      try {
        save("after.json", await read());
      } catch {
        save("readback-error.json", {
          message: "导入后回读失败，远端状态尚未确认",
        });
      }
    }
    save("error.json", {
      message: error.message.replaceAll(token, "[REDACTED]"),
    });
    throw new Error(
      `${error.message.replaceAll(token, "[REDACTED]")}；证据目录：${dir}`,
    );
  }
}
