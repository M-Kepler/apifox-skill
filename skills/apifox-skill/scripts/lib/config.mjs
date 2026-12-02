import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = process.env.CLAUDE_SKILL_DIR || path.resolve(scriptDir, "../..");
export const ENV_PATH = path.join(SKILL_ROOT, ".env");

function envFileValues() {
  if (!existsSync(ENV_PATH)) return {};
  const values = {};
  for (const line of readFileSync(ENV_PATH, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) throw new Error(`.env 格式无效：${ENV_PATH}`);
    const [, key, raw] = match;
    if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
      values[key] = raw.slice(1, -1);
    } else {
      values[key] = raw.replace(/\s+#.*$/, "").trim();
    }
  }
  return values;
}

export function envValue(key) {
  if (process.env[key]?.trim()) return process.env[key].trim();
  return envFileValues()[key]?.trim() || undefined;
}

export function projectId(value) {
  const id = String(value || envValue("APIFOX_PROJECT_ID") || "").trim();
  if (!/^\d+$/.test(id)) {
    throw new Error("项目 ID 必须是纯数字；请设置 APIFOX_PROJECT_ID 或传入 --project-id");
  }
  return id;
}

export function readConfig({ projectId: explicitProjectId } = {}) {
  const token = envValue("APIFOX_API_KEY");
  if (!token) throw new Error("缺少环境变量 APIFOX_API_KEY");
  if (!/^(afs-|afxp_|afpp_)/.test(token)) {
    throw new Error("APIFOX_API_KEY 格式无效：应以 afs-、afxp_ 或 afpp_ 开头");
  }
  const baseUrl = envValue("APIFOX_API_BASE_URL") || "https://api.apifox.com";
  let url;
  try {
    url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("invalid URL");
    }
  } catch {
    throw new Error("APIFOX_API_BASE_URL 必须是有效的 http(s) 地址，且不能包含账号、查询参数或片段");
  }
  return {
    token,
    projectId: projectId(explicitProjectId || undefined),
    baseUrl: url.toString().replace(/\/$/, ""),
  };
}

export function checkConfig() {
  try {
    return { ok: true, config: readConfig() };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}
