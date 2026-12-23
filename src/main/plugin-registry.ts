import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { builtinPlatformIds } from "../shared/platforms";
import type { PlatformDefinition } from "../shared/platforms";
import {
  clearKeywordOverrides,
  setKeywordOverrides,
} from "./keywords.ts";
import {
  hasCustomLoginConfig,
  parsePluginText,
  type PlatformPluginConfig,
} from "./plugin-config";
import { getBuiltinPluginPreset } from "./builtin-plugin-presets.ts";
import {
  installBuiltinPresetPlugins,
  installPresetPlugins,
} from "./plugin-presets.ts";
import {
  getBuiltinPlugin,
  builtinPluginList,
  listBuiltinPlatformDefinitions,
} from "./platforms/index.ts";
import type {
  BuiltinPlatformPlugin,
  PlatformCapabilities,
} from "./platforms/types.ts";

export interface PluginLoadError {
  file: string;
  error: string;
}

export interface PluginInfo {
  file: string;
  id: string;
  name: string;
  version?: string;
  author?: string;
  schemaVersion: 1 | 2;
  engine?: string;
}

export interface BuiltinPluginInfo {
  id: string;
  name: string;
  color: string;
  overridden: boolean;
  file?: string;
  version?: string;
  author?: string;
  schemaVersion?: 1 | 2;
  engine?: string;
}

export interface PluginSnapshot {
  dir: string;
  platforms: PlatformDefinition[];
  plugins: PluginInfo[];
  builtins: BuiltinPluginInfo[];
  errors: PluginLoadError[];
}

export interface PluginActionResult {
  ok: boolean;
  message: string;
  cancelled?: boolean;
}

interface RegistryState {
  loaded: boolean;
  configs: Map<string, PlatformPluginConfig>;
  files: Map<string, string>;
  definitions: PlatformDefinition[];
  errors: PluginLoadError[];
}

const state: RegistryState = {
  loaded: false,
  configs: new Map(),
  files: new Map(),
  definitions: listBuiltinPlatformDefinitions(),
  errors: [],
};

export function getPluginDir(): string {
  return path.join(app.getPath("userData"), "plugins");
}

export async function ensurePluginDir(): Promise<string> {
  const dir = getPluginDir();
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

function toDefinition(plugin: PlatformPluginConfig): PlatformDefinition {
  return {
    id: plugin.id,
    name: plugin.name,
    color: plugin.color,
    homeUrl: plugin.homeUrl,
    publishUrl: plugin.publishUrl,
    declareOriginal: plugin.declareOriginal === true || undefined,
    custom: true,
  };
}

/**
 * 内置平台配置覆盖规则：元数据始终覆盖；v2 清单同时同步能力声明；publish.steps
 * 非空时改用插件运行引擎接管发布，空 steps 则沿用内置发布引擎，仅按差异覆盖
 * 验真相关参数（导出 JSON 即当前生效配置）。
 */
function applyBuiltinOverride(
  base: BuiltinPlatformPlugin,
  override: PlatformPluginConfig,
): BuiltinPlatformPlugin {
  const meta: PlatformDefinition = {
    ...base.meta,
    name: override.name,
    color: override.color,
    homeUrl: override.homeUrl,
    publishUrl: override.publishUrl,
    declareOriginal: override.declareOriginal === true ? true : undefined,
  };
  const capabilities: PlatformCapabilities = {
    ...base.capabilities,
    declareOriginal: override.declareOriginal === true,
  };
  if (override.manifestV2) {
    const manifestCapabilities = override.manifestV2.capabilities;
    capabilities.schedule = manifestCapabilities.schedule;
    capabilities.declareOriginal = manifestCapabilities.declareOriginal;
    capabilities.verifyOriginalDeclaration =
      manifestCapabilities.verifyOriginal || undefined;
  }
  const verify = override.publish.verify ?? {};
  const defaultVerifyUrl =
    base.capabilities.verifyManagerUrl?.(base.meta.homeUrl) ?? "";
  const overrideVerifyUrl = verify.url ?? "";
  if (overrideVerifyUrl !== defaultVerifyUrl) {
    capabilities.verifyManagerUrl = overrideVerifyUrl
      ? () => overrideVerifyUrl
      : undefined;
    capabilities.verifyManageUrlPattern = undefined;
  }
  if (verify.titleTrimLength !== base.capabilities.verifyTitleTrimLength) {
    capabilities.verifyTitleTrimLength = verify.titleTrimLength;
  }
  return { ...base, meta, capabilities };
}

/** 生成内置平台的默认 v2 基础清单对象（空 publish.steps 沿用内置发布引擎） */
export function builtinDefaultConfigObject(
  id: string,
): Record<string, unknown> | undefined {
  const preset = getBuiltinPluginPreset(id);
  if (!preset) return undefined;
  return JSON.parse(JSON.stringify(preset)) as Record<string, unknown>;
}

function builtinDefaultText(id: string): string | undefined {
  const config = builtinDefaultConfigObject(id);
  return config ? JSON.stringify(config, null, 2) + "\n" : undefined;
}

async function readPlugins(): Promise<void> {
  state.configs.clear();
  state.files.clear();
  state.errors = [];
  const dir = await ensurePluginDir();
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(dir)).filter((name) =>
      name.toLowerCase().endsWith(".json"),
    );
  } catch (error) {
    state.errors.push({ file: dir, error: "读取插件目录失败：" + String(error) });
  }
  entries.sort();
  for (const file of entries) {
    let parsed: ReturnType<typeof parsePluginText>;
    try {
      parsed = parsePluginText(
        await fs.readFile(path.join(dir, file), "utf8"),
        builtinPlatformIds,
      );
    } catch (error) {
      state.errors.push({
        file,
        error: "读取插件文件失败：" + errorMessage(error),
      });
      continue;
    }
    if (!parsed.ok) {
      state.errors.push({ file, error: parsed.error });
      continue;
    }
    if (state.configs.has(parsed.plugin.id)) {
      state.errors.push({
        file,
        error: `插件 id「${parsed.plugin.id}」与已加载的其他插件重复，已跳过`,
      });
      continue;
    }
    state.configs.set(parsed.plugin.id, parsed.plugin);
    state.files.set(parsed.plugin.id, file);
  }
  clearKeywordOverrides();
  for (const [id, config] of state.configs) {
    if (builtinPlatformIds.has(id)) setKeywordOverrides(id, config.keywords);
  }
  const builtinDefinitions = builtinPluginList.map((base) => {
    const override = state.configs.get(base.meta.id);
    return override ? applyBuiltinOverride(base, override).meta : base.meta;
  });
  state.definitions = [
    ...builtinDefinitions,
    ...[...state.configs.values()]
      .filter((config) => !builtinPlatformIds.has(config.id))
      .map(toDefinition),
  ];
  state.loaded = true;
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, "");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolvePluginFile(dir: string, fileName: string): string | undefined {
  const name = String(fileName ?? "").trim();
  if (!name || name !== fileName) return undefined;
  if (path.basename(name) !== name) return undefined;
  if (/[:*?"<>|\u0000-\u001f]/.test(name)) return undefined;
  if (!name.toLowerCase().endsWith(".json")) return undefined;
  return path.join(dir, name);
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isFile();
  } catch {
    return false;
  }
}

async function writeAtomic(target: string, text: string): Promise<void> {
  const temp = target + ".tmp";
  try {
    await fs.writeFile(temp, text, "utf8");
    try {
      await fs.rename(temp, target);
    } catch {
      await fs.writeFile(target, text, "utf8");
      await fs.rm(temp, { force: true });
    }
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function sanitizePluginFileName(hint?: string): string {
  const raw =
    typeof hint === "string"
      ? hint.split(/[\\/]/).pop()?.trim() || "plugin"
      : "plugin";
  const base = raw.toLowerCase().endsWith(".json") ? raw.slice(0, -5) : raw;
  let safe = base
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^[_. ]+|[_. ]+$/g, "");
  if (!safe) safe = "plugin";
  if (safe.length > 60) safe = safe.slice(0, 60);
  return safe + ".json";
}

async function uniqueFileName(dir: string, name: string): Promise<string> {
  let candidate = name;
  let index = 2;
  while (await isFile(path.join(dir, candidate))) {
    candidate = name.slice(0, -5) + "-" + index + ".json";
    index++;
  }
  return candidate;
}

function validatePluginText(text: string) {
  return parsePluginText(text, builtinPlatformIds);
}

function toPluginInfo(id: string, file: string): PluginInfo | undefined {
  const config = state.configs.get(id);
  if (!config) return undefined;
  return {
    file,
    id,
    name: config.name,
    version: config.version,
    author: config.author,
    schemaVersion: config.schemaVersion ?? 1,
    engine: config.engine,
  };
}

export function getPluginSnapshot(): PluginSnapshot {
  const plugins: PluginInfo[] = [];
  for (const [id, file] of state.files) {
    if (builtinPlatformIds.has(id)) continue;
    const info = toPluginInfo(id, file);
    if (info) plugins.push(info);
  }
  plugins.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const builtins: BuiltinPluginInfo[] = builtinPluginList.map((base) => {
    const id = base.meta.id;
    const config = state.configs.get(id);
    const file = state.files.get(id);
    return {
      id,
      name: config?.name ?? base.meta.name,
      color: config?.color ?? base.meta.color,
      overridden: Boolean(config && file),
      file,
      version: config?.version,
      author: config?.author,
      schemaVersion: config?.schemaVersion,
      engine: config?.engine,
    };
  });
  return {
    dir: getPluginDir(),
    platforms: state.definitions,
    plugins,
    builtins,
    errors: [...state.errors],
  };
}

export async function loadPlugins(): Promise<void> {
  if (state.loaded) return;
  const dir = await ensurePluginDir();
  await installPresetPlugins(dir);
  await installBuiltinPresetPlugins(dir);
  await readPlugins();
}

export async function reloadPlugins(): Promise<PluginSnapshot> {
  await readPlugins();
  return getPluginSnapshot();
}

export async function readPluginText(
  fileName: string,
): Promise<string | undefined> {
  const dir = await ensurePluginDir();
  const full = resolvePluginFile(dir, fileName);
  if (!full || !(await isFile(full))) return undefined;
  try {
    return await fs.readFile(full, "utf8");
  } catch {
    return undefined;
  }
}

export async function importPluginText(
  text: string,
  fileNameHint?: string,
): Promise<PluginActionResult> {
  const dir = await ensurePluginDir();
  const validated = validatePluginText(text);
  if (!validated.ok) return { ok: false, message: "导入失败：" + validated.error };
  const plugin = validated.plugin;
  let targetName = state.files.get(plugin.id);
  if (!targetName) {
    targetName = await uniqueFileName(dir, sanitizePluginFileName(fileNameHint));
  }
  const target = path.join(dir, targetName);
  try {
    await writeAtomic(target, validated.cleaned);
  } catch (error) {
    return { ok: false, message: "写入插件文件失败：" + errorMessage(error) };
  }
  await readPlugins();
  if (state.files.get(plugin.id) === targetName)
    return {
      ok: true,
      message: builtinPlatformIds.has(plugin.id)
        ? `已保存内置平台「${plugin.name}」的覆盖配置`
        : `已导入插件「${plugin.name}」`,
    };
  const error =
    state.errors.find((item) => item.file === targetName)?.error ?? "未知错误";
  return { ok: false, message: "导入失败：" + error };
}

export async function updatePlugin(
  fileName: string,
  text: string,
): Promise<PluginActionResult> {
  const dir = await ensurePluginDir();
  const full = resolvePluginFile(dir, fileName);
  if (!full || !(await isFile(full)))
    return { ok: false, message: `修改失败：插件文件不存在：${fileName}` };
  const validated = validatePluginText(text);
  if (!validated.ok) return { ok: false, message: "修改失败：" + validated.error };
  const plugin = validated.plugin;
  const conflict = [...state.files.entries()].find(
    ([id, file]) => id === plugin.id && file !== fileName,
  );
  if (conflict)
    return {
      ok: false,
      message: `修改失败：插件 id「${plugin.id}」已被插件 ${conflict[1]} 使用`,
    };
  try {
    await writeAtomic(full, validated.cleaned);
  } catch (error) {
    return { ok: false, message: "写入插件文件失败：" + errorMessage(error) };
  }
  await readPlugins();
  if (state.files.get(plugin.id) === fileName)
    return {
      ok: true,
      message: builtinPlatformIds.has(plugin.id)
        ? `已保存内置平台「${plugin.name}」的覆盖配置`
        : `已保存插件「${plugin.name}」`,
    };
  const error =
    state.errors.find((item) => item.file === fileName)?.error ?? "未知错误";
  return { ok: false, message: "修改失败：" + error };
}

export async function removePlugin(
  fileName: string,
): Promise<PluginActionResult> {
  const dir = await ensurePluginDir();
  const full = resolvePluginFile(dir, fileName);
  if (!full || !(await isFile(full)))
    return { ok: false, message: `插件文件不存在：${fileName}` };
  try {
    await fs.unlink(full);
  } catch (error) {
    return { ok: false, message: "删除插件文件失败：" + errorMessage(error) };
  }
  await readPlugins();
  return { ok: true, message: `已移除插件文件：${fileName}` };
}

/** 读取内置平台的当前配置文本：已有覆盖文件读原文，否则返回默认配置 JSON */
export async function readBuiltinPluginText(
  id: string,
): Promise<string | undefined> {
  if (!getBuiltinPlugin(id)) return undefined;
  const file = state.files.get(id);
  if (file) {
    const text = await readPluginText(file);
    if (text !== undefined) return text;
  }
  return builtinDefaultText(id);
}

export async function saveBuiltinPluginText(
  id: string,
  text: string,
): Promise<PluginActionResult> {
  const base = getBuiltinPlugin(id);
  if (!base)
    return { ok: false, message: `保存失败：未知的内置平台：${id}` };
  const cleaned = stripBom(String(text ?? "")).trim();
  if (!cleaned) return { ok: false, message: "保存失败：JSON 内容为空" };
  let rawValue: unknown;
  try {
    rawValue = JSON.parse(cleaned);
  } catch (error) {
    return {
      ok: false,
      message: "保存失败：JSON 解析失败：" + errorMessage(error),
    };
  }
  if (
    rawValue &&
    typeof rawValue === "object" &&
    !Array.isArray(rawValue) &&
    (rawValue as Record<string, unknown>).id !== id
  )
    return {
      ok: false,
      message: `保存失败：内置平台的 id 必须保持为「${id}」`,
    };
  const validated = validatePluginText(cleaned);
  if (!validated.ok) return { ok: false, message: "保存失败：" + validated.error };
  const plugin = validated.plugin;
  if (plugin.id !== id)
    return {
      ok: false,
      message: `保存失败：内置平台的 id 必须保持为「${id}」`,
    };
  const dir = await ensurePluginDir();
  let targetName = state.files.get(id);
  if (!targetName) {
    const preferred = `${id}.json`;
    targetName = (await isFile(path.join(dir, preferred)))
      ? await uniqueFileName(dir, preferred)
      : preferred;
  }
  const target = path.join(dir, targetName);
  try {
    await writeAtomic(target, validated.cleaned);
  } catch (error) {
    return { ok: false, message: "写入插件文件失败：" + errorMessage(error) };
  }
  await readPlugins();
  if (state.files.get(id) === targetName)
    return {
      ok: true,
      message: `已保存内置平台「${plugin.name}」的覆盖配置：${targetName}`,
    };
  const error =
    state.errors.find((item) => item.file === targetName)?.error ?? "未知错误";
  return { ok: false, message: "保存失败：" + error };
}

export async function resetBuiltinPlugin(
  id: string,
): Promise<PluginActionResult> {
  const base = getBuiltinPlugin(id);
  if (!base) return { ok: false, message: `恢复失败：未知的内置平台：${id}` };
  const defaultText = builtinDefaultText(id);
  if (!defaultText)
    return { ok: false, message: `恢复失败：缺少内置平台默认配置：${id}` };
  const dir = await ensurePluginDir();
  let targetName = state.files.get(id);
  if (!targetName) {
    const preferred = `${id}.json`;
    targetName = (await isFile(path.join(dir, preferred)))
      ? await uniqueFileName(dir, preferred)
      : preferred;
  }
  const target = path.join(dir, targetName);
  try {
    await writeAtomic(target, defaultText);
  } catch (error) {
    return { ok: false, message: "写入默认配置失败：" + errorMessage(error) };
  }
  await readPlugins();
  if (state.files.get(id) === targetName)
    return {
      ok: true,
      message: `已恢复内置平台「${base.meta.name}」默认配置：${targetName}`,
    };
  const error =
    state.errors.find((item) => item.file === targetName)?.error ?? "未知错误";
  return { ok: false, message: "恢复失败：" + error };
}

export function findPluginByFile(fileName: string): PluginInfo | undefined {
  for (const [id, file] of state.files) {
    if (file === fileName) return toPluginInfo(id, file);
  }
  return undefined;
}

export function getPluginDirectory(): string {
  return getPluginDir();
}

export function getPluginErrors(): PluginLoadError[] {
  return state.errors;
}

export function getPlatformDefinition(
  id: string,
): PlatformDefinition | undefined {
  return state.definitions.find((item) => item.id === id);
}

export function isConfigPlugin(id: string): boolean {
  return state.configs.has(id) && !builtinPlatformIds.has(id);
}

/** 插件引擎接管发布用的配置（非内置配置插件，或内置平台写了非空 publish.steps） */
export function getConfigPlugin(id: string): PlatformPluginConfig | undefined {
  const config = state.configs.get(id);
  if (!config) return undefined;
  if (builtinPlatformIds.has(id)) {
    const hasSteps = config.manifestV2
      ? config.manifestV2.publish.steps.length > 0
      : config.publish.steps.length > 0;
    return hasSteps ? config : undefined;
  }
  return config;
}

/** 使用通用登录判定用的配置（非内置配置插件，或内置平台覆盖且写了 login 字段） */
export function getCustomLoginConfig(
  id: string,
): PlatformPluginConfig | undefined {
  const config = state.configs.get(id);
  if (!config) return undefined;
  if (builtinPlatformIds.has(id)) {
    return hasCustomLoginConfig(config.login) ? config : undefined;
  }
  return config;
}

export function getBuiltinPlatformPlugin(
  id: string,
): BuiltinPlatformPlugin | undefined {
  const base = getBuiltinPlugin(id);
  if (!base) return undefined;
  const override = state.configs.get(id);
  return override ? applyBuiltinOverride(base, override) : base;
}

export type ResolvedPlatformPlugin =
  | { kind: "builtin"; plugin: BuiltinPlatformPlugin }
  | { kind: "config"; plugin: PlatformPluginConfig };

export function getPlatformPlugin(
  id: string,
): ResolvedPlatformPlugin | undefined {
  const builtin = getBuiltinPlatformPlugin(id);
  if (builtin) return { kind: "builtin", plugin: builtin };
  const config = getConfigPlugin(id);
  if (config) return { kind: "config", plugin: config };
  return undefined;
}

export function listPlatformDefinitions(): PlatformDefinition[] {
  return state.definitions;
}

export function listDefinedPlatformIds(): Set<string> {
  return new Set(state.definitions.map((item) => item.id));
}
