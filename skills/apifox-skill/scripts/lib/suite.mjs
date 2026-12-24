import { isWrite, selectEnvironment, selectServer, sendRequest } from "./request.mjs";
import { buildStep, compilePlan } from "./suite-plan.mjs";
import { readValue, checkResponse } from "./suite-checks.mjs";
import {
  captureRequest,
  captureResponse,
  privateKey,
  redactor,
  startReport,
} from "./suite-evidence.mjs";

// 只有所有断言都通过才能发布变量，避免失败响应中的 ID 被后续步骤用于写入。
function evaluate(response, assertions, step, state) {
  const checks = checkResponse(assertions, response, state.context.spec);
  const extracted = new Map();
  for (const [name, path] of Object.entries(step.extract)) {
    const value = response.isJson
      ? readValue(response.result.data, path)
      : undefined;
    const unsafe =
      response.result.truncated ||
      privateKey.test(path) ||
      state.redact.mask(value) !== value ||
      (typeof value === "number" &&
        (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value))));
    const passed = unsafe
      ? null
      : ["string", "number", "boolean"].includes(typeof value) && value !== "";
    checks.push({ type: "extract", path, passed });
    if (passed) extracted.set(name, value);
  }
  const passed = checks.every((c) => c.passed);
  if (passed)
    for (const [name, value] of extracted) state.values.set(name, value);
  return {
    status: passed
      ? "passed"
      : checks.some((c) => c.passed === false)
        ? "failed"
        : "blocked",
    checks: checks.map((c) => {
      if (c.path && privateKey.test(c.path))
        return { type: c.type, path: c.path, passed: c.passed };
      return state.redact.clean(c);
    }),
  };
}

// 依赖失败时跳过消费者；传输状态未知时仍可执行独立的只读回查。
async function execute(step, state) {
  const { context, redact, journal } = state;
  const dependency = step.dependsOn.find((id) => !state.passed.has(id));
  if (dependency)
    return {
      status: "blocked",
      reason: "Dependency did not pass: " + dependency,
    };
  const write = isWrite(step.method);
  if (write && state.uncertain)
    return { status: "blocked", reason: "Reconcile previous write first" };
  let prepared;
  try {
    prepared = buildStep(context, step, (name) => state.values.get(name));
  } catch {
    return { status: "blocked", reason: "Invalid resolved request" };
  }
  const { request, assertions } = prepared;
  const record = {
    id: step.id,
    startedAt: new Date().toISOString(),
    request: captureRequest(request, redact),
  };
  journal.report.requests.push(record);
  journal.log({ event: "begin", ...record });
  let response;
  try {
    response = await sendRequest(request);
  } catch (error) {
    if (write) state.uncertain = true;
    record.error =
      error.name === "TimeoutError" ? "Request timed out" : "Transport error";
    return { status: "blocked", reason: record.error };
  }
  record.response = captureResponse(response, redact);
  // 服务端或网关报错时无法判明是否已写入，保留只读回查机会。
  if (write && response.result.status >= 500) state.uncertain = true;
  try {
    return evaluate(response, assertions, step, state);
  } catch {
    return {
      status: "blocked",
      reason: "Invalid response schema or assertion",
    };
  }
}

// 预览不展示原始输入，调用者根据本地计划和此处核实的身份向用户展示影响。
export async function runSuite({
  plan,
  config,
  moduleId,
  serverId,
  spec,
  environments,
  environmentName,
  allowWrite = false,
  previewId,
  preview = false,
  out,
}) {
  const environment = selectEnvironment(environments, environmentName);
  const server = selectServer(environment, moduleId, serverId);
  const context = {
    moduleId,
    serverId: server.id,
    spec,
    environments: [environment],
    environmentName,
    allowWrite,
  };
  const compiled = compilePlan(plan, context, config);
  const metadata = {
    projectId: config.projectId,
    moduleId,
    serverId: server.id,
    environment: environment.name,
    environmentId: environment.id,
    previewId: compiled.previewId,
  };
  const writes = compiled.steps.some((step) => isWrite(step.method));
  if (allowWrite && (!writes || preview || previewId !== compiled.previewId))
    throw new Error("Write requires matching preview ID and confirmed plan");
  if (preview || (writes && !allowWrite)) {
    return {
      ...metadata,
      status: "preview",
      plan: compiled.steps.map(({ id, method, path, dependsOn }) => ({
        id,
        method,
        path,
        dependsOn,
      })),
    };
  }
  const redact = redactor(config, environment);
  redact.learn(plan);
  const journal = startReport(out, metadata);
  const state = {
    context,
    journal,
    redact,
    passed: new Set(),
    values: new Map(),
    uncertain: false,
  };
  const { report, evidenceFile } = journal;
  // 步骤按声明顺序执行，不自动重发，不并行修改共享资源。
  for (const step of compiled.steps) {
    const result = await execute(step, state);
    if (result.status === "passed") state.passed.add(step.id);
    report.steps.push({ id: step.id, ...result });
    const request = report.requests.at(-1);
    journal.log({
      event: "result",
      id: step.id,
      ...result,
      ...(request?.id === step.id
        ? { response: request.response, error: request.error }
        : {}),
    });
  }
  const steps = report.steps.map(({ id, status, reason }) => ({
    id,
    status,
    reason,
  }));
  report.status = steps.some((s) => s.status === "failed")
    ? "failed"
    : state.passed.size === steps.length
      ? "passed"
      : "blocked";
  report.finishedAt = new Date().toISOString();
  journal.finish();
  return { ...metadata, status: report.status, evidenceFile, steps };
}
