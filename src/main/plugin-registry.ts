import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { builtinPlatformIds } from "../shared/platforms";
import type { PlatformDefinition } from "../shared/platforms";
import {
  parsePluginConfig,
  type PlatformPluginConfig,
} from "./plugin-config";
import {
  getBuiltinPlugin,
  listBuiltinPlatformDefinitions,
} from "./platforms/index.ts";
import type { BuiltinPlatformPlugin } from "./platforms/types.ts";

export interface PluginLoadError {
  file: string;
  error: string;
}

interface RegistryState {
  loaded: boolean;
  configs: Map<string, PlatformPluginConfig>;
  definitions: PlatformDefinition[];
  errors: PluginLoadError[];
}

const state: RegistryState = {
  loaded: false,
  configs: new Map(),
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

async function readPlugins(): Promise<void> {
  state.configs.clear();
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
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(path.join(dir, file), "utf8"));
    } catch (error) {
      state.errors.push({
        file,
        error: "JSON 解析失败：" + (error instanceof Error ? error.message : String(error)),
      });
      continue;
    }
    const parsed = parsePluginConfig(raw, builtinPlatformIds);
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
  }
  state.definitions = [
    ...listBuiltinPlatformDefinitions(),
    ...[...state.configs.values()].map(toDefinition),
  ];
  state.loaded = true;
}

export async function loadPlugins(): Promise<void> {
  if (state.loaded) return;
  await readPlugins();
}

export async function reloadPlugins(): Promise<{
  dir: string;
  platforms: PlatformDefinition[];
  errors: PluginLoadError[];
}> {
  await readPlugins();
  return {
    dir: getPluginDir(),
    platforms: state.definitions,
    errors: state.errors,
  };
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
  return state.configs.has(id);
}

export function getConfigPlugin(id: string): PlatformPluginConfig | undefined {
  return state.configs.get(id);
}

export function getBuiltinPlatformPlugin(
  id: string,
): BuiltinPlatformPlugin | undefined {
  return getBuiltinPlugin(id);
}

export type ResolvedPlatformPlugin =
  | { kind: "builtin"; plugin: BuiltinPlatformPlugin }
  | { kind: "config"; plugin: PlatformPluginConfig };

export function getPlatformPlugin(
  id: string,
): ResolvedPlatformPlugin | undefined {
  const builtin = getBuiltinPlugin(id);
  if (builtin) return { kind: "builtin", plugin: builtin };
  const config = state.configs.get(id);
  if (config) return { kind: "config", plugin: config };
  return undefined;
}

export function listPlatformDefinitions(): PlatformDefinition[] {
  return state.definitions;
}

export function listDefinedPlatformIds(): Set<string> {
  return new Set(state.definitions.map((item) => item.id));
}
