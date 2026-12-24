/** 每次预览使用本次证据目录；确认后绑定同一项目、模块、基线和实际写入输入。 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { renderPreview } from "./openapi-diff.mjs";

// 对象键的返回顺序不是编辑，数组顺序和所有字段值参与校验。凭据不进入预览标识。
export function previewDigest(data) {
  const normalized = JSON.stringify(data, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
  return createHash("sha256").update(normalized).digest("hex");
}

export function checkPreview(confirmed, data) {
  if (confirmed !== undefined && confirmed !== previewDigest(data))
    throw new Error("预览已过期或目标、输入发生变化，请重新预览并确认");
}

export function savePreview(dir, token, baseline, after) {
  const { projectId, moduleId, endpointId, before } = baseline;
  const scope = `项目 ${projectId} · 模块 ${moduleId}`;
  const identity = endpointId ? `${scope} · 接口 ID ${endpointId}` : scope;
  const previewFile = path.join(dir, "preview.html");
  const html = renderPreview(before, after, {
    token,
    identity,
    leftName: identity,
    rightName: endpointId ? "删除接口定义" : "导入后预计内容",
  });
  writeFileSync(previewFile, html, { mode: 0o600, flag: "wx" });
  return { previewFile, previewId: previewDigest(baseline) };
}

// 只在明确要求时启动浏览器。默认生成一份可反复打开的 HTML。
export async function showPreview(result, { open, png }) {
  if (result.status !== "preview" || (!open && !png)) return;
  const { openPreview, capture } = await import("./diff/browser.mjs");
  if (open) await openPreview(result.previewFile);
  if (png) {
    const image = path.join(result.workDir, "preview.png");
    try {
      await capture(result.previewFile, image);
      result.previewImage = image;
    } catch (error) {
      console.error("PNG capture failed:", error.message);
      result.previewImageError = "截图失败，请查看 HTML 预览";
    }
  }
}
