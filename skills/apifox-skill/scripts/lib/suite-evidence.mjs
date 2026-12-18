import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";

// 凭据和常见个人信息一律用占位符。对响应中回显的变量值也做替换。
export const privateKey =
  /(?:token|authorization|password|passphrase|passwd|secret|api[-_]?key|cookie|session|signature|credential|mobile|phone|email|id[-_]?card|(?:^|[.\{])(?:auth|pwd|key)(?:[.\}]|$))/i;
const hidden = "{{redacted}}";

// 收集嵌套敏感字段，避免同一个值在断言或回查参数中被再次写出。
export function redactor(config, environment) {
  const values = new Set();
  function remember(value) {
    if (value && typeof value === "object")
      Object.values(value).forEach(remember);
    else if (typeof value === "string" && value) {
      values.add(value);
      values.add(
        encodeURIComponent(
          new TextDecoder().decode(new TextEncoder().encode(value)),
        ),
      );
    }
  }
  remember(config.token);
  for (const variable of environment.variables ?? []) remember(variable.value);
  function learn(data) {
    if (!data || typeof data !== "object") return;
    for (const [key, v] of Object.entries(data)) {
      if (privateKey.test(key)) remember(v);
      else learn(v);
    }
  }
  function mask(value) {
    if (typeof value !== "string") return value;
    if (/^(Bearer|Basic|Token)\s+\S+/i.test(value)) return hidden;
    for (const secret of values) {
      if (value.includes(secret)) return hidden;
    }
    return value;
  }
  function clean(value) {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return mask(value);
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        mask(k),
        privateKey.test(k) ? hidden : clean(v),
      ]),
    );
  }
  return { learn, clean, mask, remember };
}

// 保留复验需要的请求结构，凭据由重放者在本地填充。
export function captureRequest(request, redact) {
  const { method, url, headers, body, path } = request;
  const pairs = Array.from(headers, ([name, value]) => {
    if (name === "content-type") return { name, value: redact.mask(value) };
    redact.remember(value);
    const scheme = /^(Bearer |Basic |Token )/i.exec(value)?.[1] ?? "";
    if (scheme) redact.remember(value.slice(scheme.length));
    return { name, value: scheme + "{{" + name.replace(/[^\w-]/g, "_") + "}}" };
  });
  const query = new URLSearchParams();
  for (const [key, value] of url.searchParams)
    query.append(
      redact.mask(key),
      privateKey.test(key) ? hidden : redact.mask(value),
    );
  const route =
    privateKey.test(path) || redact.mask(url.pathname) === hidden
      ? "/" + hidden
      : url.pathname;
  const address =
    url.origin + route + (query.toString() ? "?" + query.toString() : "");
  const record = { method, url: address, headers: pairs };
  if (body !== undefined)
    record.body = { kind: "json", value: redact.clean(JSON.parse(body)) };
  return record;
}

// 非 JSON、截断和二进制内容只保留元数据，防止无法按字段脱敏的文本进入文件。
export function captureResponse({ result, isJson, requestId }, redact) {
  const { status, durationMs, contentType, truncated, data } = result;
  if (isJson) redact.learn(data);
  return {
    status,
    durationMs,
    contentType: redact.mask(contentType),
    requestId: redact.mask(requestId),
    truncated,
    ...(isJson ? { data: redact.clean(data) } : { omitted: true }),
  };
}

// 逐次追加，避免每一步反复重写整批响应。中断时按 begin/result 对照未决请求。
export function startReport(out, metadata) {
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(resolve(out), "suite-"));
  const evidenceFile = join(dir, "evidence.json");
  const report = {
    ...metadata,
    startedAt: new Date().toISOString(),
    status: "running",
    steps: [],
    requests: [],
  };
  function log(event) {
    appendFileSync(join(dir, "events.jsonl"), JSON.stringify(event) + "\n", {
      mode: 0o600,
    });
  }
  function finish() {
    writeFileSync(evidenceFile, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    });
  }
  log({ event: "start", ...metadata, startedAt: report.startedAt });
  return { report, evidenceFile, log, finish };
}
