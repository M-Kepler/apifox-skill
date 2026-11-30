#!/usr/bin/env node

import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = process.env.CLAUDE_SKILL_DIR || path.resolve(__dirname, "../..");

/** Read the Apifox connection from the current process environment. */
export function readConfig() {
  const token = process.env.APIFOX_API_KEY?.trim();
  const projectId = process.env.APIFOX_EBOOK_PROJECT_ID?.trim();
  const baseUrl = process.env.APIFOX_API_BASE_URL?.trim() || "https://api.apifox.com";

  if (!token) throw new Error("缺少环境变量 APIFOX_API_KEY");
  if (!/^(afs-|afxp_|afpp_)/.test(token)) {
    throw new Error("APIFOX_API_KEY 格式无效：应以 afs-、afxp_ 或 afpp_ 开头");
  }
  if (!projectId) throw new Error("缺少环境变量 APIFOX_EBOOK_PROJECT_ID");
  if (!/^\d+$/.test(projectId)) throw new Error("APIFOX_EBOOK_PROJECT_ID 必须是纯数字");

  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("APIFOX_API_BASE_URL 必须是有效的 http(s) 地址");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("APIFOX_API_BASE_URL 必须是有效的 http(s) 地址，且不能包含账号、查询参数或片段");
  }

  return {
    token,
    baseUrl: url.toString().replace(/\/$/, ""),
    projects: [{ id: projectId, name: `project-${projectId}` }],
  };
}

export function checkConfig() {
  try {
    return { ok: true, config: readConfig() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Match the configured project by ID or its generated name. */
export function findProject(cfg, idOrName) {
  const project = cfg.projects[0];
  const term = String(idOrName || "").trim().toLowerCase();
  if (!term || term === project.id || term === project.name.toLowerCase()) return project;
  throw new Error(`未找到项目：${idOrName}。当前项目：${project.name}(${project.id})`);
}
