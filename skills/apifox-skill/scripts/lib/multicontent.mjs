// 私有部署可能只保留首个响应媒体类型，却把末尾 schema 合并到其中。
import { isDeepStrictEqual as equal } from "node:util";
import { getProjectEndpoint, updateProjectEndpoint } from "./apifox.mjs";

/** 只识别已实测的合并形态，未知的字段或 schema 差异继续交给完整回读拒绝。 */
export function planMultiContent(expected, actual, projectId, method, url) {
  const responses = [];
  for (const [code, response] of Object.entries(expected.responses ?? {})) {
    const entries = Object.entries(response.content ?? {});
    const received = actual?.responses?.[code]?.content;
    if (entries.length < 2 || equal(response.content, received)) continue;
    const [first] = entries[0];
    const [, lastMedia] = entries.at(-1);
    if (
      !received ||
      Object.keys(received).length !== 1 ||
      !equal(received[first], lastMedia) ||
      entries.some(
        ([, media]) =>
          !media.schema || Object.keys(media).some((key) => key !== "schema"),
      )
    )
      continue;
    responses.push({ code, content: structuredClone(response.content) });
  }
  if (!responses.length) return;
  const match = /\/project\/(\d+)\/apis\/api-(\d+)-run$/.exec(
    actual["x-run-in-apifox"] ?? "",
  );
  if (!match || match[1] !== String(projectId))
    throw new Error("多媒体响应回读缺少同项目接口 ID");
  return { method, url, endpointId: match[2], responses };
}

/** 原生模型 ID 只从当前响应的引用取得，不按名称猜测或展开公共模型。 */
function nativeMedia(mediaType, schema, retained, native) {
  let jsonSchema;
  if (equal(schema, { type: "string", format: "binary" }))
    jsonSchema = structuredClone(schema);
  else if (
    equal(schema, retained) &&
    Object.keys(schema).length === 1 &&
    typeof schema.$ref === "string" &&
    /^#\/components\/schemas\//.test(schema.$ref) &&
    Object.keys(native).length === 1 &&
    /^#\/definitions\/\d+$/.test(native.$ref)
  )
    jsonSchema = structuredClone(native);
  else throw new Error("多媒体响应 schema 无法安全映射到原生模型");
  const contentType = /^application\/(?:json|[^/;]+\+json)$/.test(mediaType)
    ? "json"
    : "raw";
  return { contentType, mediaType, jsonSchema };
}

/** 保留原响应 ID 和私有字段，只修复主媒体及 additionalContent。 */
function repairResponses(original, plan) {
  if (!Array.isArray(original)) throw new Error("多媒体原生响应列表无效");
  const responses = structuredClone(original);
  for (const target of plan.responses) {
    const matches = responses.filter(
      (response) => String(response.code) === target.code,
    );
    if (matches.length !== 1) throw new Error("多媒体原生响应状态码不唯一");
    const response = matches[0];
    const entries = Object.entries(target.content);
    const [first] = entries[0];
    const retained = entries.at(-1)[1].schema;
    if (
      response.mediaType !== first ||
      (response.additionalContent && response.additionalContent !== "[]")
    )
      throw new Error("多媒体原生响应与导出的合并形态不符");
    const media = entries.map(([type, item]) =>
      nativeMedia(type, item.schema, retained, response.jsonSchema),
    );
    const last = media.at(-1);
    if (
      !equal(last.jsonSchema, response.jsonSchema) ||
      last.contentType !== response.contentType
    )
      throw new Error("多媒体原生响应与导出 schema 不符");
    Object.assign(response, media[0]);
    response.additionalContent = JSON.stringify(media.slice(1));
  }
  return responses;
}

/** 写入前重读原生详情，写入后同时核对所有私有字段；失败不重试。 */
export async function repairMultiContent(connection, plan, operation, save) {
  const options = { ...connection, endpointId: plan.endpointId };
  const read = async () => (await getProjectEndpoint(options)).data;
  const before = await read();
  if (
    String(before?.id) !== plan.endpointId ||
    String(before.projectId) !== String(connection.projectId) ||
    before.method?.toLowerCase() !== plan.method ||
    before.path !== plan.url ||
    (before.description ?? "") !== (operation.description ?? "")
  )
    throw new Error("多媒体修复前接口身份或正文已变更");
  const patch = { responses: repairResponses(before.responses, plan) };
  const prefix = "multicontent-" + plan.endpointId;
  save(prefix + "-before.json", before);
  save(prefix + "-patch.json", patch);
  if (!equal(before, await read())) throw new Error("多媒体写入前接口已变更");
  await updateProjectEndpoint(options, patch);
  const after = await read();
  save(prefix + "-after.json", after);
  const wanted = { ...before, ...patch };
  for (const key of ["updatedAt", "editorId"]) {
    delete wanted[key];
    delete after[key];
  }
  if (!equal(wanted, after)) throw new Error("多媒体修复后原生接口回读不符");
}
