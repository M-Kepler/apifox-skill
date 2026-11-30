const HTTP_METHODS = new Set(["get", "head", "post", "put", "patch", "delete"]);
const READ_ONLY_METHODS = new Set(["get", "head"]);
const MAX_RESPONSE_CHARS = 100_000;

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
    if (resolved === undefined || resolved === "") throw new Error(`环境变量未配置：${name}`);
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
    if (parameter.in !== "header" || parameter.enabled === false || parameter.isEnabled === false) continue;
    const value = parameter.value ?? parameter.example ?? parameter.schema?.default;
    if (value === undefined || value === "") {
      if (parameter.required) throw new Error(`缺少必需请求头：${parameter.name}`);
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
    if (value === "." || value === "..") throw new Error(`路径参数 ${name} 不能是 . 或 ..`);
    return encodeURIComponent(value);
  });
  return result;
}

/** Send exactly one documented endpoint using a named Apifox environment. */
export async function runRequest({ spec, environments, environmentName, method, path, pathParams = [], query = [], body, allowWrite = false, timeoutMs = 20_000 }) {
  const normalizedMethod = method.toLowerCase();
  if (!HTTP_METHODS.has(normalizedMethod)) throw new Error(`不支持的 HTTP 方法：${method}`);
  if (!READ_ONLY_METHODS.has(normalizedMethod) && !allowWrite) {
    throw new Error(`${method.toUpperCase()} 可能修改数据；明确授权后使用 --allow-write`);
  }
  const pathItem = spec.paths?.[path];
  const operation = pathItem?.[normalizedMethod];
  if (!operation) throw new Error(`文档中不存在 ${method.toUpperCase()} ${path}`);

  const environment = environments.find((item) => item.name === environmentName || String(item.id) === environmentName);
  if (!environment) throw new Error(`未找到环境：${environmentName}；可用环境：${environments.map((item) => item.name).join("、")}`);
  const baseUrl = environment.baseUrls?.default || environment.baseUrl;
  if (!baseUrl) throw new Error(`环境 ${environment.name} 没有默认请求地址`);
  const base = new URL(baseUrl);
  if (!["http:", "https:"].includes(base.protocol)) throw new Error("环境请求地址必须使用 http(s)");
  const variables = new Map((environment.variables || []).map((item) => [item.name.toLowerCase(), item.value]));
  const headers = configuredHeaders(pathItem, operation, environment, variables);
  const requestPath = pathFromTemplate(path, pathParams);
  const url = new URL(`${base.pathname.replace(/\/$/, "")}${requestPath}`, base);
  for (const [name, value] of pairs(query, "--query")) url.searchParams.append(name, interpolate(value, variables));
  if (body !== undefined) {
    if (READ_ONLY_METHODS.has(normalizedMethod)) throw new Error(`${method.toUpperCase()} 请求不能带 --body-file`);
    headers.set("Content-Type", "application/json");
  }

  const started = Date.now();
  const response = await fetch(url, {
    method: normalizedMethod.toUpperCase(),
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const contentType = response.headers.get("content-type") || "";
  let data;
  let truncated = false;
  if (/json|text|xml|javascript/i.test(contentType)) {
    const raw = await response.text();
    truncated = raw.length > MAX_RESPONSE_CHARS;
    const shown = raw.slice(0, MAX_RESPONSE_CHARS);
    if (/json/i.test(contentType) && !truncated) {
      try { data = JSON.parse(shown); } catch { data = shown; }
    } else {
      data = shown;
    }
  } else {
    await response.body?.cancel();
    data = "[非文本响应，未输出响应体]";
  }
  return {
    environment: environment.name,
    method: normalizedMethod.toUpperCase(),
    path,
    status: response.status,
    durationMs: Date.now() - started,
    contentType,
    truncated,
    data,
  };
}
