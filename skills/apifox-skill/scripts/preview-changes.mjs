#!/usr/bin/env node
/** 比较已落盘的两份快照，不读取项目配置或请求远端。 */
import { readFileSync, writeFileSync, lstatSync } from "node:fs";
import { basename, resolve, extname } from "node:path";
import { performance } from "node:perf_hooks";
import { renderPreview } from "./lib/openapi-diff.mjs";
import { capture, openPreview } from "./lib/diff/browser.mjs";

const help = `用法：node scripts/preview-changes.mjs 旧.json 新.json [-o diff.html] [--open] [--png preview.png]
比较两份完整的 OpenAPI 3 JSON 快照或普通 JSON。仅本地处理，保留数组顺序，忽略对象键顺序。
-o / --out  默认输出当前目录的 api-diff.html，同名报告会覆盖。
--open      在本机浏览器打开生成的 HTML。
--png 文件.png  额外截取首屏（1280 × 900），必须提供输出路径。截图失败保留 HTML 并返回非零退出码。
打开或截图可通过进程环境变量 PREVIEW_BROWSER 指定 Chrome、Edge 或 Chromium 的绝对路径。
报告包含所展示的原文，分享前请对输入脱敏。`;

function snapshot(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(
      "无法读取 JSON 快照 " + path + "（" + (err.code || "格式错误") + "）",
    );
  }
}
function validateOutput(file, extension, inputs) {
  if (extname(file).toLowerCase() !== extension)
    throw new Error("输出文件需要 " + extension + " 扩展名");
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink > 1))
    throw new Error("输出必须是普通独立文件");
  if (
    inputs.some((s) => resolve(s).toLowerCase() === resolve(file).toLowerCase())
  )
    throw new Error("禁止覆盖输入文件");
}
async function main(args) {
  if (args.includes("--help") || args.includes("-h")) return console.log(help);
  const inputs = [];
  let out = "api-diff.html",
    png,
    open = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--open") open = true;
    else if (["--out", "-o", "--png"].includes(arg)) {
      if (!args[i + 1] || args[i + 1].startsWith("-"))
        throw new Error("缺少 " + arg + " 参数");
      if (arg === "--png") png = args[++i];
      else out = args[++i];
    } else if (arg.startsWith("-")) throw new Error("未知参数 " + arg);
    else inputs.push(arg);
  }
  if (inputs.length !== 2) throw new Error(help);
  validateOutput(out, ".html", inputs);
  if (png) validateOutput(png, ".png", inputs);
  const start = performance.now();
  const html = renderPreview(snapshot(inputs[0]), snapshot(inputs[1]), {
    leftName: basename(inputs[0]),
    rightName: basename(inputs[1]),
    token: process.env.APIFOX_API_KEY,
  });
  writeFileSync(out, html, { mode: 0o600 });
  const ms = (performance.now() - start).toFixed(2);
  console.log(
    `HTML ${resolve(out)} · ${Buffer.byteLength(html)} bytes · ${ms} ms`,
  );

  if (png) {
    await capture(out, png);
    console.log("PNG " + resolve(png));
  }
  if (open) await openPreview(out);
}
main(process.argv.slice(2)).catch((error) => {
  console.error("Diff preview failed:", error.message);
  process.exitCode = 1;
});
