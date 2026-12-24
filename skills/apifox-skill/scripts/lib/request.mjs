const HTTP_METHODS = new Set(["get", "head", "post", "put", "patch", "delete"]);
const READ_ONLY_METHODS = new Set(["get", "head"]);
const MAX_RESPONSE_CHARS = 100_000;

// 单次请求和批量预览只接受同一条明确的环境记录。
export function selectEnvironment(environments, name) {
  const matches = environments.filter(
    (item) =>
      item.name === name || (item.id != null && String(item.id) === name),
  );
  if (matches.length > 1) throw new Error("环境不唯一，请使用唯一环境 ID");
  if (!matches.length) throw new Error("未找到指定环境，请核对名称或 ID");
  return matches[0];
}

// baseUrls 的键是服务 ID，和模块 ID 同名也不能直接推断继承关系。
export function selectServer(environment, moduleId, serverId) {
  const fallback = environment.baseUrls?.default || environment.baseUrl;
  const scoped = moduleId && environment.baseUrls?.[moduleId];
  if (serverId === undefined && scoped && fallback && scoped !== fallback) {
    throw new Error(
      `模块 ${moduleId} 与默认服务地址不同，请核对后指定 --server-id=default 或 --server-id=${moduleId}`,
    );
  }
  const id = serverId ?? (fallback ? "default" : moduleId);
  if (id === "default" && fallback) return { id, baseUrl: fallback };
  if (id === moduleId && scoped) return { id, baseUrl: scoped };
  throw new Error("所选环境没有可用的请求地址，请核对 --server-id 和环境配置");
}

// 预览门禁和传输层共用同一组只读方法。
export function isWrite(method) {
  return !READ_ONLY_METHODS.has(method.toLowerCase());
}

function pairs(entries, flag) {
  return entries.map((entry) => {
    const index = entry.indexOf("=");
    if (index < 1) throw new Error(`${flag} 必须使用 name=value 格式`);
    return [entry.slice(0, index), entry.slice(index + 1)];
  });
}

function interpolate(value, variables) {
  return String(value).replace(/{{\s*([^{}]+?)\s*}}/g, (_, name) => {
    const resolved = variables.get(name.toLowerCase());
    if (resolved === undefined || resolved === "")
      throw new Error(`环境变量未配置：${name}`);
    return String(resolved);
  });
}

function configuredHeaders(pathItem, operation, environment, variables) {
  const headers = new Headers();
  const parameters = [
    ...(environment.parameters?.header || []),
    ...(pathItem.parameters || []),
    ...(operation.parameters || []),
  ];
  for (const parameter of parameters) {
    if (
      parameter.in !== "header" ||
      parameter.enabled === false ||
      parameter.isEnabled === false
    )
      continue;
    const value =
      parameter.value ?? parameter.example ?? parameter.schema?.default;
    if (value === undefined || value === "") {
      if (parameter.required)
        throw new Error(`缺少必需请求头：${parameter.name}`);
      continue;
    }
    headers.set(parameter.name, interpolate(value, variables));
  }
  return headers;
}

function pathFromTemplate(template, entries) {
  let result = template;
  const values = new Map(pairs(entries, "--path-param"));
  result = result.replace(/{([^{}]+)}/g, (_, name) => {
    if (!values.has(name)) throw new Error(`缺少路径参数：${name}`);
    const value = values.get(name);
    if (value === "." || value === "..")
      throw new Error(`路径参数 ${name} 不能是 . 或 ..`);
    return encodeURIComponent(value);
  });
  return result;
}

/** 预览与实际发送使用相同的接口、环境和参数校验。 */
export function prepareRequest({
  spec,
  environments,
  environmentName,
  moduleId,
  serverId,
  method,
  path,
  pathParams = [],
  query = [],
  body,
  allowWrite = false,
  literalQuery = false,
}) {
  const normalizedMethod = method.toLowerCase();
  if (!HTTP_METHODS.has(normalizedMethod))
    throw new Error(`不支持的 HTTP 方法：${method}`);
  if (isWrite(method) && !allowWrite) {
    throw new Error(
      `${method.toUpperCase()} 可能修改数据；明确授权后使用 --allow-write`,
    );
  }
  const pathItem = spec.paths?.[path];
  const operation = pathItem?.[normalizedMethod];
  if (!operation)
    throw new Error(`文档中不存在 ${method.toUpperCase()} ${path}`);

  const environment = selectEnvironment(environments, environmentName);
  const server = selectServer(environment, moduleId, serverId);
  const { baseUrl } = server;
  const base = new URL(baseUrl);
  if (!["http:", "https:"].includes(base.protocol))
    throw new Error("环境请求地址必须使用 http(s)");
  const variables = new Map(
    (environment.variables || []).map((item) => [
      item.name.toLowerCase(),
      item.value,
    ]),
  );
  const headers = configuredHeaders(
    pathItem,
    operation,
    environment,
    variables,
  );
  const requestPath = pathFromTemplate(path, pathParams);
  const url = new URL(
    `${base.pathname.replace(/\/$/, "")}${requestPath}`,
    base,
  );
  if (url.origin !== base.origin || url.username || url.password || url.hash)
    throw new Error("请求地址必须属于目标环境");
  // 从上一条响应提取的值只作数据，不能触发环境变量二次展开。
  for (const [name, value] of pairs(query, "--query"))
    url.searchParams.append(
      name,
      literalQuery ? value : interpolate(value, variables),
    );
  if (body !== undefined) {
    if (READ_ONLY_METHODS.has(normalizedMethod))
      throw new Error(`${method.toUpperCase()} 请求不能带 --body-file`);
    headers.set("Content-Type", "application/json");
  }

  return {
    environment: environment.name,
    moduleId,
    serverId: server.id,
    method: normalizedMethod.toUpperCase(),
    path,
    url,
    headers,
    body,
  };
}

/** 单次调用结果包含所选 moduleId 和 serverId，批量执行另存传输摘要。 */
export async function sendRequest(
  { environment, moduleId, serverId, method, path, url, headers, body },
  timeoutMs = 20_000,
) {
  const started = Date.now();
  const response = await fetch(url, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const contentType = response.headers.get("content-type") || "";
  let data;
  let truncated = false;
  let isJson = false;
  if (/json|text|xml|javascript/i.test(contentType)) {
    const raw = await response.text();
    truncated = raw.length > MAX_RESPONSE_CHARS;
    const shown = raw.slice(0, MAX_RESPONSE_CHARS);
    if (/json/i.test(contentType) && !truncated) {
      try {
        data = JSON.parse(shown);
        isJson = true;
      } catch {
        data = shown;
      }
    } else {
      data = shown;
    }
  } else {
    await response.body?.cancel();
    data = "[非文本响应，未输出响应体]";
  }
  const result = {
    environment,
    moduleId,
    serverId,
    method,
    path,
    status: response.status,
    durationMs: Date.now() - started,
    contentType,
    truncated,
    data,
  };
  return { result, isJson, requestId: response.headers.get("x-request-id") };
}

/** 发送一条文档中定义的请求。 */
export async function runRequest(options) {
  return (await sendRequest(prepareRequest(options), options.timeoutMs)).result;
}
