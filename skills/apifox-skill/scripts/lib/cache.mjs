#!/usr/bin/env node

/**
 * Local cache for Apifox API docs.
 *
 * Stores downloaded OpenAPI specs under data/cache/ within the skill root.
 * 缓存按项目和模块分目录存放：projects/<项目>/modules/<模块>/，模块列表存于 modules.json。
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import path from "node:path";
import { pickModule } from "./apifox.mjs";
import { METHODS } from "./openapi-refs.mjs";
import { SKILL_ROOT } from "./config.mjs";
import { folderOf, tagsOf } from "./filter.mjs";

export const CACHE_ROOT = path.join(SKILL_ROOT, "data", "cache");

function projectDir(projectId) {
  return path.join(CACHE_ROOT, "projects", String(projectId));
}

function moduleDir(projectId, moduleId) {
  return path.join(projectDir(projectId), "modules", String(moduleId));
}

export function modulesPath(projectId) {
  return path.join(projectDir(projectId), "modules.json");
}

export function originalPath(projectId, moduleId) {
  return path.join(moduleDir(projectId, moduleId), "original.json");
}

export function indexPath(projectId, moduleId) {
  return path.join(moduleDir(projectId, moduleId), "index.json");
}

export function metadataPath(projectId, moduleId) {
  return path.join(moduleDir(projectId, moduleId), "metadata.json");
}

/**
 * Ensure cache directory exists.
 * @param {string} projectId
 */
export function ensureProjectDir(projectId) {
  mkdirSync(projectDir(projectId), { recursive: true });
}

/**
 * Write spec data to cache.
 *
 * 项目名与导出的 spec 是两个身份来源：项目名取项目详情，spec 的 info.title
 * 是模块名，单独记为 moduleTitle，不再冒充项目名。
 *
 * @param {string} projectId
 * @param {string} moduleId
 * @param {object} spec
 * @param {{ projectName?: string, moduleName?: string }} [identity]
 * @returns {{ original: string, index: string, metadata: object }}
 */
export function writeProjectCache(
  projectId,
  moduleId,
  spec,
  { projectName = "", moduleName = "" } = {},
) {
  mkdirSync(moduleDir(projectId, moduleId), { recursive: true });
  const original = originalPath(projectId, moduleId);
  const index = indexPath(projectId, moduleId);
  const metadata = metadataPath(projectId, moduleId);

  const summary = buildIndex(spec);
  const meta = {
    projectId,
    projectName,
    moduleId: String(moduleId),
    moduleName,
    moduleTitle: spec.info?.title || "",
    fetchedAt: new Date().toISOString(),
    version: spec.info?.version || "",
    pathCount: summary.pathCount,
    operationCount: summary.operationCount,
  };

  writeFileSync(original, `${JSON.stringify(spec, null, 2)}\n`);
  writeFileSync(index, `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(metadata, `${JSON.stringify(meta, null, 2)}\n`);

  return { original, index, metadata: meta };
}

/** 保存项目模块列表，供离线读取和解析默认模块。 */
export function writeModules(projectId, modules) {
  ensureProjectDir(projectId);
  writeFileSync(modulesPath(projectId), `${JSON.stringify(modules, null, 2)}\n`);
}

/** 读取已缓存的模块列表。 */
export function readModules(projectId) {
  const p = modulesPath(projectId);
  if (!existsSync(p)) {
    throw new Error(
      `项目 ${projectId} 的模块信息不存在。请先运行 fetch-project 拉取文档（旧版缓存需重新拉取）。`,
    );
  }
  return JSON.parse(readFileSync(p, "utf8"));
}

/**
 * 按缓存模块列表解析显式模块或默认模块。
 * @param {string} projectId
 * @param {string} [moduleId]
 * @param {object[]} [modules]
 */
export function resolveCachedModule(projectId, moduleId, modules = readModules(projectId)) {
  const selected = pickModule(modules, moduleId);
  const id = String(selected.id);
  if (!hasProjectCache(projectId, id)) {
    throw new Error(
      `模块 ${id} 尚未拉取。请运行 fetch-project.mjs --project-id=${projectId} --module-id=${id}`,
    );
  }
  return { id, name: selected.name || "" };
}

/**
 * Build a lightweight index of paths and schemas.
 * @param {object} spec
 */
export function buildIndex(spec) {
  const paths = Object.entries(spec.paths || {}).map(([pathUrl, pathItem]) => ({
    path: pathUrl,
    methods: Object.entries(pathItem || {})
      .filter(([method]) => METHODS.has(method.toLowerCase()))
      .map(([method, op]) => ({
        method: method.toUpperCase(),
        operationId: op.operationId || "",
        summary: op.summary || "",
        description: op.description || "",
        folder: folderOf(pathItem, op),
        tags: tagsOf(op),
      })),
  }));

  const schemas = Object.keys(spec.components?.schemas || {});

  return {
    title: spec.info?.title || "",
    version: spec.info?.version || "",
    pathCount: paths.length,
    operationCount: paths.reduce((n, item) => n + item.methods.length, 0),
    schemaCount: schemas.length,
    paths,
    schemas,
  };
}

/**
 * Read cached original spec.
 * @param {string} projectId
 * @param {string} moduleId
 * @returns {object}
 */
export function readProjectCache(projectId, moduleId) {
  const p = originalPath(projectId, moduleId);
  if (!existsSync(p)) {
    throw new Error(
      `项目 ${projectId} 模块 ${moduleId} 的缓存不存在。请先运行 fetch-project 拉取文档。`,
    );
  }
  return JSON.parse(readFileSync(p, "utf8"));
}

/**
 * Read cached index.
 * @param {string} projectId
 * @param {string} moduleId
 * @returns {object}
 */
export function readProjectIndex(projectId, moduleId) {
  const p = indexPath(projectId, moduleId);
  if (!existsSync(p)) {
    throw new Error(
      `项目 ${projectId} 模块 ${moduleId} 的索引不存在。请先运行 fetch-project 拉取文档。`,
    );
  }
  const index = JSON.parse(readFileSync(p, "utf8"));
  // 旧模块索引可能将 parameters 等路径属性当成方法。
  return index.operationCount === undefined
    ? buildIndex(readProjectCache(projectId, moduleId))
    : index;
}

/**
 * Check whether cache exists for a project module.
 * @param {string} projectId
 * @param {string} moduleId
 */
export function hasProjectCache(projectId, moduleId) {
  return existsSync(originalPath(projectId, moduleId));
}

/** 项目下是否存在缓存目录（含旧版按项目存放的缓存）。 */
export function hasProjectDir(projectId) {
  return existsSync(projectDir(projectId));
}

/**
 * 移除单个模块的缓存，其他模块保持不变。
 * @param {string} projectId
 * @param {string} moduleId
 */
export function removeModuleCache(projectId, moduleId) {
  const dir = moduleDir(projectId, moduleId);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Clear cache for a project.
 * @param {string} projectId
 */
export function clearProjectCache(projectId) {
  const dir = projectDir(projectId);
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * List cached project ids.
 * @returns {string[]}
 */
export function listCachedProjects() {
  const dir = path.join(CACHE_ROOT, "projects");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((id) => {
    const modulesDir = path.join(projectDir(id), "modules");
    return (
      existsSync(modulesDir) &&
      readdirSync(modulesDir).some((moduleId) =>
        existsSync(originalPath(id, moduleId)),
      )
    );
  });
}
