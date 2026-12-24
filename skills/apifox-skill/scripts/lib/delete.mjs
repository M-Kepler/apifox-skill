/** 按接口 ID 删除一个已核对身份的接口，默认备份预览，不自动回滚或重试。 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { SKILL_ROOT, envValue } from "./config.mjs";
import {
  exportProjectOpenAPI,
  exportedEndpointId,
  resolveProjectModule,
  getProjectEndpoint,
  deleteProjectEndpointById,
} from "./apifox.mjs";

import { METHODS } from "./openapi-refs.mjs";
import { checkPreview, savePreview } from "./preview.mjs";

/** Windows 忽略 POSIX mode；在写入完整接口备份前移除继承 ACL，只保留当前用户。 */
function protectEvidenceDir(dir) {
  if (process.platform !== "win32") return;
  const system32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const identity = execFileSync(path.join(system32, "whoami.exe"), [
    "/user",
    "/fo",
    "csv",
    "/nh",
  ], { encoding: "utf8", windowsHide: true });
  const match = identity.trim().match(/^"([^"]+)","(S-1-[0-9-]+)"$/);
  if (!match) throw new Error("无法取得当前 Windows 用户 SID，已停止备份和删除");
  const [, user, sid] = match;
  execFileSync(path.join(system32, "icacls.exe"), [
    dir,
    "/grant:r",
    `*${sid}:(OI)(CI)F`,
    "/inheritance:r",
  ], { stdio: "pipe", windowsHide: true });
  const acl = execFileSync(path.join(system32, "icacls.exe"), [dir], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (
    (acl.match(/:\(/g) ?? []).length !== 1 ||
    !acl.toLowerCase().includes(`${user.toLowerCase()}:(oi)(ci)(f)`)
  )
    throw new Error("Windows 备份目录权限不符合仅当前用户可访问，已停止备份和删除");
}

function verifyIdentity(result, { projectId, moduleId, endpointId }, method, url) {
  const data = result?.data;
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    String(data.id) !== String(endpointId) ||
    String(data.projectId) !== String(projectId) ||
    String(data.moduleId) !== moduleId ||
    typeof data.method !== "string" ||
    data.method.toLowerCase() !== method ||
    data.path !== url
  )
    throw new Error(
      "接口身份不符：请核对 endpointId、projectId、moduleId、Method 和 Path",
    );
}

function expectedProject(before, { projectId, endpointId }, method, url) {
  if (
    !before ||
    !/^3\./.test(before.openapi) ||
    !before.paths ||
    typeof before.paths !== "object" ||
    Array.isArray(before.paths) ||
    !Object.hasOwn(before.paths[url] ?? {}, method)
  )
    throw new Error("导出中目标接口不存在或项目格式不符，停止删除");
  const exportedId = exportedEndpointId(before.paths[url][method], projectId);
  if (exportedId !== undefined && exportedId !== String(endpointId))
    throw new Error("模块导出中的接口 ID 与目标不符，停止删除");
  const expected = structuredClone(before);
  delete expected.paths[url][method];
  if (!Object.keys(expected.paths[url]).length) delete expected.paths[url];
  return expected;
}

export async function deleteProjectEndpoint({
  projectId,
  moduleId,
  endpointId,
  expectedMethod,
  expectedPath,
  token,
  baseUrl,
  workDir,
  allowWrite = false,
  previewId,
}) {
  if (!/^\d+$/.test(projectId) || !/^\d+$/.test(endpointId))
    throw new Error("projectId 和 endpointId 必须是纯数字");
  const method =
    typeof expectedMethod === "string" ? expectedMethod.toLowerCase() : "";
  if (!METHODS.has(method))
    throw new Error("expectedMethod 必须是有效 HTTP 方法");
  if (typeof expectedPath !== "string" || !expectedPath.startsWith("/"))
    throw new Error("expectedPath 必须是以 / 开头的接口路径");
  if (typeof token !== "string" || !token) throw new Error("缺少 Apifox token");
  const { module } = await resolveProjectModule({ projectId, token, baseUrl, moduleId });
  moduleId = module.id;
  const root =
    workDir ||
    envValue("APIFOX_WORK_DIR") ||
    (envValue("AI_WORKDIR")
      ? path.join(envValue("AI_WORKDIR"), "skill", "apifox-skill")
      : path.join(SKILL_ROOT, ".output"));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(path.resolve(root), "delete-"));
  protectEvidenceDir(dir);
  const redact = (value) => String(value).replaceAll(token, "[REDACTED]");
  const save = (name, data) =>
    writeFileSync(
      path.join(dir, name),
      `${redact(JSON.stringify(data, null, 2))}\n`,
      { mode: 0o600 },
    );
  const options = { projectId, moduleId, endpointId, token, baseUrl };
  const read = () => exportProjectOpenAPI(options);
  let deleteStarted = false;
  try {
    const full = await getProjectEndpoint(options);
    save("endpoint-before.json", full);
    verifyIdentity(full, options, method, expectedPath);
    const before = await read();
    save("before.json", before);
    const expected = expectedProject(before, options, method, expectedPath);
    const plan = {
      endpointId,
      projectId,
      moduleId,
      method: method.toUpperCase(),
      path: expectedPath,
      folderId: full.data.folderId,
    };
    save("plan.json", plan);
    const baseline = { projectId, moduleId, baseUrl, before, endpointId, detail: full.data };
    if (!allowWrite) {
      const preview = savePreview(dir, token, baseline, expected);
      return { status: "preview", workDir: dir, moduleId, plan, ...preview };
    }
    checkPreview(previewId, baseline);
    const latest = await getProjectEndpoint(options);
    verifyIdentity(latest, options, method, expectedPath);
    if (!equal(full.data, latest.data))
      throw new Error("写入前检测到接口变更，请重新预览");
    if (!equal(before, await read()))
      throw new Error("写入前检测到模块变更，请重新预览");
    deleteStarted = true;
    const result = await deleteProjectEndpointById(options);
    save("delete-result.json", result);
    const after = await read();
    save("after.json", after);
    // 删除最后一个 operation 时，导出可能保留空 Path Item，也可能移除节点。
    const actual = structuredClone(after);
    if (
      actual.paths?.[expectedPath] &&
      !Object.keys(actual.paths[expectedPath]).length
    )
      delete actual.paths[expectedPath];
    if (!equal(expected, actual))
      throw new Error(
        "删除后回读验证失败：目标未删除或非目标接口、模型、项目字段发生变更",
      );
    const report = { status: "verified", workDir: dir, moduleId, plan };
    save("report.json", report);
    return report;
  } catch (error) {
    if (error.result !== undefined)
      save(
        deleteStarted ? "delete-result.json" : "endpoint-error.json",
        error.result,
      );
    if (deleteStarted) {
      try {
        save("after.json", await read());
      } catch {
        save("readback-error.json", {
          message: "删除后回读失败，远端状态尚未确认；不要直接重试删除",
        });
      }
    }
    save("error.json", { moduleId, message: redact(error.message), deleteStarted });
    throw new Error(`${redact(error.message)}；证据目录：${dir}`);
  }
}
