#!/usr/bin/env node

/**
 * Minimal Apifox Open API client.
 *
 * Mirrors the core behavior of apifox-mcp-server without the MCP protocol
 * overhead. Reads project detail, export-openapi, environments and docs-sites.
 */

const API_VERSION = "2024-03-28";
const DEFAULT_TIMEOUT_MS = 60_000;

function defaultBaseUrl() {
  return process.env.APIFOX_API_BASE_URL || "https://api.apifox.com";
}

/**
 * Fetch with timeout using AbortController.
 * @param {string|URL} url
 * @param {RequestInit & { timeoutMs?: number }} init
 */
async function fetchWithTimeout(url, init = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, ...rest } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build request headers for Apifox API.
 * @param {string} token
 */
function authHeaders(token) {
  return {
    "User-Agent": "apifox-skill/1.0",
    "X-Apifox-Version": API_VERSION,
    "X-Apifox-Api-Version": API_VERSION,
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

/** 导入走公开的 /v1 路由；私有部署的导出路由 /api/v1 不能据此拼接。 */
export async function importProjectOpenAPI({
  projectId,
  token,
  spec,
  options,
  baseUrl = defaultBaseUrl(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const res = await fetchWithTimeout(
    new URL(`/v1/projects/${projectId}/import-openapi`, baseUrl),
    {
      method: "POST",
      redirect: "manual",
      headers: authHeaders(token),
      body: JSON.stringify({ input: JSON.stringify(spec), options }),
      timeoutMs,
    },
  );
  // 不输出服务端原始响应：它可能包含反射的请求或凭据。
  if (!res.ok)
    throw new Error(
      `Apifox import HTTP ${res.status}；未重试，请核对部署路径和版本`,
    );
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw new Error("Apifox 导入响应不是 JSON，不能认定写入成功");
  let result;
  try {
    result = await res.json();
  } catch {
    throw new Error("Apifox 导入响应 JSON 无效");
  }
  const counters = result.data?.counters;
  const fail = (message) => {
    throw Object.assign(new Error(message), { result });
  };
  if (
    result.success === false ||
    !counters ||
    typeof counters !== "object" ||
    Array.isArray(counters)
  )
    fail("Apifox 导入失败：缺少有效统计");
  if (
    Object.entries(counters).some(
      ([key, value]) =>
        !Number.isSafeInteger(value) ||
        value < 0 ||
        (key.endsWith("Failed") && value > 0),
    )
  )
    fail("Apifox 导入失败：存在失败项或无效统计");
  const errors = result.data.errors;
  if (
    errors &&
    (Array.isArray(errors) ? errors.length > 0 : Object.keys(errors).length > 0)
  )
    fail("Apifox 导入失败：响应包含错误项");
  return result;
}

/** 定点接口请求沿用兼容版本头；不重定向、不重试、不反射服务端原始响应。 */
async function endpointRequest(
  {
    projectId,
    endpointId,
    token,
    baseUrl = defaultBaseUrl(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
  },
  method,
  body,
) {
  if (!/^\d+$/.test(projectId) || !/^\d+$/.test(endpointId))
    throw new Error("projectId 和 endpointId 必须是纯数字");
  let res;
  try {
    res = await fetchWithTimeout(
      new URL(`/api/v1/projects/${projectId}/http-apis/${endpointId}`, baseUrl),
      {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        headers: { ...authHeaders(token), "X-Project-Id": String(projectId) },
        timeoutMs,
      },
    );
  } catch {
    throw new Error(
      `Apifox 接口 ${method} 请求失败；未重试，远端状态需回读确认`,
    );
  }
  if (!res.ok)
    throw new Error(`Apifox 接口 ${method} HTTP ${res.status}；未重试`);
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw new Error(`Apifox 接口 ${method} 响应不是 JSON`);
  let result;
  try {
    result = await res.json();
  } catch {
    throw new Error(`Apifox 接口 ${method} 响应 JSON 无效`);
  }
  if (!result || result.success !== true)
    throw Object.assign(
      new Error(`Apifox 接口 ${method} 失败：success 必须为 true`),
      { result },
    );
  return result;
}

export function getProjectEndpoint(options) {
  return endpointRequest(options, "GET");
}

export function updateProjectEndpoint(options, patch) {
  return endpointRequest(options, "PUT", patch);
}

export function deleteProjectEndpointById(options) {
  return endpointRequest(options, "DELETE");
}

/**
 * GET /api/v1/projects/{projectId}
 *
 * 项目详情是唯一可信的项目身份来源：导出 spec 的 info.title 在部分部署里
 * 是模块名，不能当作项目名。同时按项目详情里的 id 复核目标身份。
 */
export async function getProject({
  projectId,
  token,
  baseUrl = defaultBaseUrl(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!/^\d+$/.test(String(projectId)))
    throw new Error("projectId 必须是纯数字");
  const res = await fetchWithTimeout(
    new URL(`/api/v1/projects/${projectId}`, baseUrl),
    {
      redirect: "manual",
      headers: { ...authHeaders(token), "X-Project-Id": String(projectId) },
      timeoutMs,
    },
  );
  if (!res.ok) throw new Error(`读取项目详情失败：HTTP ${res.status}`);
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw new Error("项目详情响应不是 JSON");
  const result = await res.json();
  if (result.success !== true || !result.data)
    throw new Error("项目详情响应格式无效");
  const id = String(result.data.id ?? "");
  const name = String(result.data.name ?? "").trim();
  if (id !== String(projectId))
    throw new Error(
      `项目详情身份不匹配：期望 ${projectId}，实际 ${id || "(空)"}`,
    );
  if (!name) throw new Error("项目详情缺少有效的项目名称");
  return { id, name };
}

/**
 * POST /api/v1/projects/{projectId}/export-openapi
 *
 * @param {{ projectId: string, token: string, baseUrl?: string, timeoutMs?: number }} opts
 * @returns {Promise<object>}
 */
export async function exportProjectOpenAPI({
  projectId,
  token,
  baseUrl = defaultBaseUrl(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const url = new URL(`/api/v1/projects/${projectId}/export-openapi`, baseUrl);
  const res = await fetchWithTimeout(url, {
    method: "POST",
    redirect: "manual",
    headers: authHeaders(token),
    body: JSON.stringify({ scope: { type: "ALL" } }),
    timeoutMs,
  });

  if (!res.ok) {
    throw new Error(`Apifox API 请求失败 (HTTP ${res.status})`);
  }
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw new Error("Apifox 导出响应不是 JSON");
  return res.json();
}

/** Read the project's configured environments without exposing their variables in logs. */
export async function listProjectEnvironments({
  projectId,
  token,
  baseUrl = defaultBaseUrl(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const url = new URL(`/api/v1/projects/${projectId}/environments`, baseUrl);
  const res = await fetchWithTimeout(url, {
    headers: authHeaders(token),
    timeoutMs,
  });
  if (!res.ok) {
    throw new Error(`读取 Apifox 环境失败 (${res.status} ${res.statusText})`);
  }
  const result = await res.json();
  if (!result.success || !Array.isArray(result.data)) {
    throw new Error("Apifox 环境响应格式无效");
  }
  return result.data;
}

/**
 * Fetch a remote OpenAPI/Swagger file.
 *
 * @param {{ url: string, timeoutMs?: number }} opts
 * @returns {Promise<object>}
 */
export async function fetchRemoteOAS({ url, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const res = await fetchWithTimeout(url, {
    headers: { "User-Agent": "apifox-skill/1.0" },
    timeoutMs,
  });
  if (!res.ok) {
    throw new Error(
      `远程 OAS 文件请求失败 (${res.status} ${res.statusText}): ${url}`,
    );
  }
  return res.json();
}

/** 只读列出项目的文档站；返回必要元信息，避免暴露站点访问设置。 */
export async function listProjectDocsSites({
  projectId,
  token,
  baseUrl = defaultBaseUrl(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!/^\d+$/.test(String(projectId)))
    throw new Error("projectId 必须是纯数字");
  const res = await fetchWithTimeout(
    new URL(`/api/v1/projects/${projectId}/docs-sites`, baseUrl),
    {
      redirect: "manual",
      headers: { ...authHeaders(token), "X-Project-Id": String(projectId) },
      timeoutMs,
    },
  );
  if (!res.ok) throw new Error(`读取项目文档站失败：HTTP ${res.status}`);
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw new Error("文档站列表响应不是 JSON");
  const result = await res.json();
  if (result.success !== true || !Array.isArray(result.data))
    throw new Error("文档站列表响应格式无效");
  return result.data.map((site) => ({
    id: String(site.id),
    projectId: String(site.projectId),
    name: site.name,
    status: site.status,
  }));
}
