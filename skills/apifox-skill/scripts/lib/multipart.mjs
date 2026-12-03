// 某些私有部署导出 multipart 时会丢失表单说明和具名示例。只在实际回读出现缺项时补写。
import { isDeepStrictEqual as equal } from "node:util";
import { getProjectEndpoint, updateProjectEndpoint } from "./apifox.mjs";

const mediaType = "multipart/form-data";
const start = "<!-- apifox-skill:multipart:start -->";
const end = "<!-- apifox-skill:multipart:end -->";

function separate(description = "") {
  const i = description.indexOf(start);
  const j = description.indexOf(end);
  if (i === -1 && j === -1) return { prose: description, block: "" };
  if (
    i === -1 ||
    j < i ||
    description.indexOf(start, i + 1) !== -1 ||
    description.indexOf(end, j + 1) !== -1
  )
    throw new Error("multipart 说明区段标记不完整或重复，需核对接口说明");
  const prose = [
    description.slice(0, i).trimEnd(),
    description.slice(j + end.length).trimStart(),
  ]
    .filter(Boolean)
    .join("\n\n");
  return { prose, block: description.slice(i, j + end.length) };
}

// 旧版人工补偿没有区段标记，只迁移能由当前输入逐字还原的完整区段。
function recognizeLegacy(prose, body, media) {
  const heading = "### 请求示例\n\n下面按表单字段展示各次请求的内容。";
  if (prose.includes(start) || !prose.includes(heading)) return separate(prose);
  const sections = [
    "### 上传约定",
    body.description,
    media.schema?.description,
    heading,
  ];
  for (const [key, example] of Object.entries(media.examples ?? {})) {
    sections.push(
      "**" + key + "**" + (example.summary ? "　" + example.summary : ""),
      "```json\n" + JSON.stringify(example.value, null, 2) + "\n```",
    );
  }
  const legacy = sections.join("\n\n");
  if (
    !prose.includes(legacy) ||
    prose.indexOf(legacy) !== prose.lastIndexOf(legacy)
  )
    throw new Error("旧版 multipart 示例区段与本地输入不同，请先核对线上说明");
  return separate(
    prose.replace(legacy, () => [start, legacy, end].join("\n\n")),
  );
}

export function preserveMultipartProse(operation, previous) {
  const body = operation?.requestBody,
    media = body?.content?.[mediaType];
  if (!media || !previous?.description) return;
  const old = recognizeLegacy(previous.description, body, media);
  if (!old.block) {
    // 线上正文包含本地全文及人工附注时一并保留，普通部署仍可正常替换正文。
    if (
      operation.description === undefined ||
      (operation.description &&
        old.prose.startsWith(operation.description + "\n\n"))
    )
      operation.description = old.prose;
    return;
  }
  const current = recognizeLegacy(operation.description ?? "", body, media);
  let prose = current.prose;
  if (!prose || old.prose.includes(prose)) prose = old.prose;
  else if (old.prose && !prose.includes(old.prose))
    throw new Error("multipart 接口的本地与线上说明有冲突，请先合并两份正文");
  // 已有受管区段随导入一起更新，回读失败时也不会把已发布的示例留空。
  const hasDocs =
    body.description ||
    media.schema?.description ||
    Object.keys(media.examples ?? {}).length;
  const block = current.block || (hasDocs && renderBlock(body, media));
  operation.description = [prose, block].filter(Boolean).join("\n\n");
}

function renderBlock(body, media) {
  const sections = [body.description, media.schema?.description].filter(
    Boolean,
  );
  // 使用完整 Example Object；保留 name、summary、value 以及 externalValue 等合法写法。
  if (Object.keys(media.examples ?? {}).length)
    sections.push(
      "具名请求示例",
      "```json\n" + JSON.stringify(media.examples, null, 2) + "\n```",
    );
  const content = sections.join("\n\n");
  if (content.includes(start) || content.includes(end))
    throw new Error("multipart 文档内容与自动区段标记冲突");
  return [start, "### 上传约定", content, end].join("\n\n");
}

function missing(target, actual, key) {
  if (!Object.hasOwn(target, key) || Object.hasOwn(actual, key)) return false;
  delete target[key];
  return true;
}

// 生成一份独立的导出期望值。只接纳源中有、回读中缺少的说明，不覆盖服务端返回的不同值。
export function planMultipart(expected, actual, projectId, method, url) {
  const body = expected.requestBody;
  const media = body?.content?.[mediaType];
  const readBody = actual?.requestBody;
  const readMedia = readBody?.content?.[mediaType];
  if (!media || !readMedia || !equal(expected.description, actual.description))
    return;
  const block = renderBlock(body, media);
  const omitted = [];
  if (missing(body, readBody, "description"))
    omitted.push("requestBody.description");
  if (
    media.schema &&
    readMedia.schema &&
    missing(media.schema, readMedia.schema, "description")
  )
    omitted.push("schema.description");
  if (
    media.examples &&
    (readMedia.examples === undefined ||
      (readMedia.examples !== null &&
        typeof readMedia.examples === "object" &&
        !Array.isArray(readMedia.examples)))
  ) {
    const absent = Object.keys(media.examples).filter(
      (k) => !Object.hasOwn(readMedia.examples ?? {}, k),
    );
    for (const key of absent) {
      omitted.push("examples." + key);
      delete media.examples[key];
    }
    if (readMedia.examples === undefined && !Object.keys(media.examples).length)
      delete media.examples;
  }
  if (!omitted.length) return;
  const base = separate(actual.description);
  const description = [base.prose, block].filter(Boolean).join("\n\n");
  // 仅处理此部署在表单数组字段上生成的空字符串占位。稍后按原生参数身份移除并回读。
  const placeholders = Object.keys(media.schema?.properties ?? {}).filter(
    (key) => {
      const field = media.schema.properties[key],
        received = readMedia.schema?.properties?.[key];
      return (
        field.type === "array" &&
        !Object.hasOwn(field, "example") &&
        received?.example === ""
      );
    },
  );
  const match = /\/project\/(\d+)\/apis\/api-(\d+)-run$/.exec(
    actual["x-run-in-apifox"] ?? "",
  );
  if (!match || match[1] !== String(projectId))
    throw new Error("multipart 回读缺少同项目接口 ID");
  return {
    method,
    url,
    endpointId: match[2],
    description,
    placeholders,
    omitted,
  };
}

export async function repairMultipart(connection, plan, operation, save) {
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
    throw new Error("multipart 修复前接口身份或正文已变更");
  const patch = {};
  if (before.description !== plan.description)
    patch.description = plan.description;
  if (plan.placeholders.length) {
    const body = structuredClone(before.requestBody);
    if (body?.type !== mediaType || !Array.isArray(body.parameters))
      throw new Error("multipart 原生表单与导出不符");
    for (const name of plan.placeholders) {
      const params = body.parameters.filter((p) => p.name === name);
      if (params.length !== 1 || params[0].example !== "")
        throw new Error("multipart 原生字段示例与导出不符");
      delete params[0].example;
    }
    patch.requestBody = body;
  }
  if (!Object.keys(patch).length) return;
  save("multipart-" + plan.endpointId + "-before.json", before);
  save("multipart-" + plan.endpointId + "-patch.json", patch);
  if (!equal(before, await read()))
    throw new Error("multipart 写入前接口已变更");
  await updateProjectEndpoint(options, patch);
  const after = await read();
  save("multipart-" + plan.endpointId + "-after.json", after);
  const wanted = { ...before, ...patch };
  for (const key of ["updatedAt", "editorId"]) {
    delete wanted[key];
    delete after[key];
  }
  if (!equal(wanted, after))
    throw new Error("multipart 修复后原生接口回读不符");
}
