import { promises as fs } from "node:fs";
import path from "node:path";
import { builtinPlatformIds } from "../shared/platforms.ts";
import type {
  PluginSourceInfo,
  PluginUpdateCheckItem,
  PluginUpdateCheckResult,
  PluginUpdateItemResult,
  PluginUpdateRunResult,
} from "../shared/types.ts";
import { parsePluginText } from "./plugin-config.ts";
import { ALL_PRESET_PLUGINS, type PluginPreset } from "./plugin-presets.ts";
import { PLUGIN_ENGINE_VERSION, satisfiesEngineRange } from "./plugin-schema.ts";
import {
  loadGithubPluginSource,
  type LoadedPluginSource,
  type PluginSourceLoadResult,
} from "./plugin-source-loaders.ts";
import {
  OFFICIAL_PLUGIN_SOURCE_ID,
  officialPluginSource,
  type PluginSourceStore,
} from "./plugin-sources.ts";
import {
  PLUGIN_UPDATE_REPO,
  sha256Hex,
  type PluginIndexEntry,
} from "./plugin-update.ts";
import { compareVersions } from "./update-checker.ts";

export interface LocalPluginInfo {
  file: string;
  id: string;
  name?: string;
  version?: string;
}

export interface PluginUpdateSnapshot {
  plugins: LocalPluginInfo[];
  /** 内置平台对应的本地插件文件（v2 基础清单或在线更新后的配置） */
  builtins?: LocalPluginInfo[];
}

export interface PluginUpdateDeps {
  pluginDir: string;
  stateFile: string;
  backupDir: string;
  fetchText: (url: string) => Promise<string>;
  getSnapshot: () => PluginUpdateSnapshot;
  reload: () => Promise<PluginUpdateSnapshot>;
  now?: () => Date;
  repo?: string;
  feedUrl?: string;
  currentEngineVersion?: string;
  presets?: PluginPreset[];
  sourceStore?: PluginSourceStore;
  loadSource?: (
    source: PluginSourceInfo,
  ) => Promise<PluginSourceLoadResult>;
}

interface PluginUpdateRecord {
  id: string;
  file: string;
  version: string;
  sha256: string;
  tag: string;
  updatedAt: string;
  sourceId: string;
}

interface PluginUpdateState {
  schemaVersion: 1;
  records: PluginUpdateRecord[];
}

interface CheckInspection {
  items: PluginUpdateCheckItem[];
  entriesById: Map<string, PluginIndexEntry>;
}

interface LoadedSource {
  source: PluginSourceInfo;
  library: LoadedPluginSource;
}

type LoadedSourceOutcome =
  | ({ ok: true } & LoadedSource)
  | {
      ok: false;
      source?: PluginSourceInfo;
      error: string;
      unavailable?: boolean;
    };

export interface PluginUpdateService {
  checkUpdates(sourceId?: string): Promise<PluginUpdateCheckResult>;
  updatePlugins(
    ids?: string[],
    sourceId?: string,
  ): Promise<PluginUpdateRunResult>;
  importPlugins(
    ids?: string[],
    sourceId?: string,
  ): Promise<PluginUpdateRunResult>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function backupStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}-` +
    `${String(date.getMilliseconds()).padStart(3, "0")}`
  );
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isFile();
  } catch {
    return false;
  }
}

async function readState(stateFile: string): Promise<PluginUpdateState> {
  try {
    const raw = JSON.parse(
      (await fs.readFile(stateFile, "utf8")).replace(/^\uFEFF/, ""),
    ) as Record<string, unknown>;
    if (
      !raw ||
      raw.schemaVersion !== 1 ||
      !Array.isArray(raw.records)
    )
      return { schemaVersion: 1, records: [] };
    const records: PluginUpdateRecord[] = [];
    for (const item of raw.records) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (
        typeof record.id !== "string" ||
        typeof record.file !== "string" ||
        typeof record.version !== "string" ||
        typeof record.sha256 !== "string" ||
        typeof record.tag !== "string" ||
        typeof record.updatedAt !== "string"
      )
        continue;
      records.push({
        id: record.id,
        file: record.file,
        version: record.version,
        sha256: record.sha256,
        tag: record.tag,
        updatedAt: record.updatedAt,
        sourceId:
          typeof record.sourceId === "string" && record.sourceId.trim()
            ? record.sourceId.trim()
            : OFFICIAL_PLUGIN_SOURCE_ID,
      });
    }
    return { schemaVersion: 1, records };
  } catch {
    return { schemaVersion: 1, records: [] };
  }
}

async function writeStateAtomic(
  stateFile: string,
  state: PluginUpdateState,
): Promise<void> {
  await fs.mkdir(path.dirname(stateFile), { recursive: true });
  const text = JSON.stringify(state, null, 2) + "\n";
  const temp = stateFile + ".tmp";
  try {
    await fs.writeFile(temp, text, "utf8");
    try {
      await fs.rename(temp, stateFile);
    } catch {
      await fs.writeFile(stateFile, text, "utf8");
      await fs.rm(temp, { force: true });
    }
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writePluginAtomic(
  target: string,
  text: string,
  oldText: string,
): Promise<void> {
  const temp = target + ".tmp";
  try {
    await fs.writeFile(temp, text, "utf8");
    try {
      await fs.rename(temp, target);
    } catch {
      try {
        await fs.writeFile(target, text, "utf8");
        await fs.rm(temp, { force: true });
      } catch (error) {
        await fs.writeFile(target, oldText, "utf8").catch(() => undefined);
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    }
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeNewPluginAtomic(
  target: string,
  text: string,
): Promise<void> {
  const temp = target + ".tmp";
  try {
    await fs.writeFile(temp, text, "utf8");
    try {
      await fs.rename(temp, target);
    } catch {
      try {
        await fs.writeFile(target, text, "utf8");
        await fs.rm(temp, { force: true });
      } catch (error) {
        await fs.rm(target, { force: true }).catch(() => undefined);
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
    }
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function createBackup(
  backupDir: string,
  id: string,
  version: string,
  text: string,
  now: Date,
): Promise<string> {
  await fs.mkdir(backupDir, { recursive: true });
  const safeVersion = (version || "unknown").replace(/[^A-Za-z0-9._-]/g, "_");
  const stamp = backupStamp(now);
  let name = `${id}-${safeVersion}-${stamp}.json`;
  let target = path.join(backupDir, name);
  let suffix = 2;
  while (await isFile(target)) {
    name = `${id}-${safeVersion}-${stamp}-${suffix}.json`;
    target = path.join(backupDir, name);
    suffix++;
  }
  await fs.writeFile(target, text, "utf8");
  return name;
}

function presetTextMap(
  presets: readonly PluginPreset[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const preset of presets)
    map.set(preset.id, JSON.stringify(preset, null, 2) + "\n");
  return map;
}

/** 合并自定义插件与内置平台插件文件，按 id 索引本地已安装插件 */
function localPluginsById(
  snapshot: PluginUpdateSnapshot,
): Map<string, LocalPluginInfo> {
  const map = new Map<string, LocalPluginInfo>();
  for (const plugin of snapshot.builtins ?? []) {
    if (plugin.file) map.set(plugin.id, plugin);
  }
  for (const plugin of snapshot.plugins) {
    map.set(plugin.id, plugin);
  }
  return map;
}

function loadedPluginById(
  snapshot: PluginUpdateSnapshot,
  id: string,
): LocalPluginInfo | undefined {
  return localPluginsById(snapshot).get(id);
}

function requestedIdMessage(
  id: string,
  item: PluginUpdateCheckItem | undefined,
): PluginUpdateItemResult {
  if (!item)
    return {
      id,
      ok: false,
      status: "skipped",
      message: "插件索引中没有该插件",
    };
  if (item.status === "available")
    return {
      id,
      ok: false,
      status: "skipped",
      message: "插件尚未安装，请使用导入功能",
    };
  if (item.status === "up-to-date")
    return {
      id,
      ok: true,
      status: "skipped",
      message: "已是最新版本（" + item.latestVersion + "）",
    };
  return {
    id,
    ok: false,
    status: "skipped",
    message: item.skipMessage ?? "该插件当前不可更新",
  };
}

function importRequestedMessage(
  id: string,
  item: PluginUpdateCheckItem | undefined,
): PluginUpdateItemResult {
  if (!item)
    return {
      id,
      ok: false,
      status: "skipped",
      message: "插件索引中没有该插件",
    };
  if (item.status === "up-to-date")
    return {
      id,
      ok: true,
      status: "skipped",
      message: `插件已安装且已是最新版本（${item.latestVersion}）`,
    };
  if (item.status === "update")
    return {
      id,
      ok: false,
      status: "skipped",
      message: `插件已安装（${item.installedVersion ? "v" + item.installedVersion : "当前版本"}），请使用更新功能`,
    };
  return {
    id,
    ok: false,
    status: "skipped",
    message: item.skipMessage ?? "该插件当前不可导入",
  };
}

function validateLibraryPluginText(
  entry: PluginIndexEntry,
  text: string,
  currentEngine: string,
): void {
  const actualSha = sha256Hex(text);
  if (actualSha !== entry.sha256) {
    throw new Error(
      `SHA-256 校验失败（期望 ${entry.sha256.slice(0, 12)}…，实际 ${actualSha.slice(0, 12)}…）`,
    );
  }
  const parsed = parsePluginText(text, builtinPlatformIds);
  if (!parsed.ok) throw new Error("插件文件校验失败：" + parsed.error);
  if (builtinPlatformIds.has(entry.id) && parsed.plugin.schemaVersion !== 2) {
    throw new Error("内置平台插件必须使用 v2 清单格式");
  }
  if (parsed.plugin.id !== entry.id) {
    throw new Error(
      `插件 id 不一致（索引 ${entry.id}，文件 ${parsed.plugin.id}）`,
    );
  }
  if (!parsed.plugin.version || parsed.plugin.version !== entry.version) {
    throw new Error(
      `插件版本不一致（索引 ${entry.version}，文件 ${parsed.plugin.version ?? "未声明"}）`,
    );
  }
  if (!satisfiesEngineRange(entry.engine, currentEngine)) {
    throw new Error(`插件与当前内核不兼容（需要 ${entry.engine}）`);
  }
}

async function uniqueImportFileName(
  pluginDir: string,
  desired: string,
): Promise<string> {
  const stem = desired.slice(0, -5);
  let candidate = desired;
  let index = 2;
  while (await isFile(path.join(pluginDir, candidate))) {
    candidate = `${stem}-${index}.json`;
    index++;
  }
  return candidate;
}

export function createPluginUpdateService(
  deps: PluginUpdateDeps,
): PluginUpdateService {
  const now = () => deps.now?.() ?? new Date();
  const currentEngine = deps.currentEngineVersion ?? PLUGIN_ENGINE_VERSION;
  const officialRepo = deps.repo ?? PLUGIN_UPDATE_REPO;

  async function resolveSource(sourceId?: string): Promise<PluginSourceInfo> {
    const requested =
      typeof sourceId === "string" ? sourceId.trim() : "";
    if (deps.sourceStore) {
      const id = requested || OFFICIAL_PLUGIN_SOURCE_ID;
      const source = await deps.sourceStore.get(id);
      if (!source) throw new Error("插件库不存在：" + id);
      return source;
    }
    if (requested && requested !== OFFICIAL_PLUGIN_SOURCE_ID)
      throw new Error("插件库不存在：" + requested);
    return officialPluginSource(officialRepo);
  }

  async function loadLibrary(
    source: PluginSourceInfo,
  ): Promise<PluginSourceLoadResult> {
    if (deps.loadSource) return deps.loadSource(source);
    if (source.type === "github") {
      return loadGithubPluginSource(source, {
        fetchText: deps.fetchText,
        officialRepo,
        officialFeedUrl: deps.feedUrl,
      });
    }
    return {
      ok: false,
      error: `当前服务未配置「${source.name}」的插件库加载器`,
    };
  }

  async function obtainSource(sourceId?: string): Promise<LoadedSourceOutcome> {
    let source: PluginSourceInfo;
    try {
      source = await resolveSource(sourceId);
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    const loaded = await loadLibrary(source);
    if (!loaded.ok) {
      return {
        ok: false,
        source,
        error: loaded.error,
        unavailable: loaded.unavailable,
      };
    }
    return { ok: true, source, library: loaded.library };
  }

  async function inspect(
    source: PluginSourceInfo,
    library: LoadedPluginSource,
  ): Promise<CheckInspection> {
    const snapshot = deps.getSnapshot();
    const infoById = localPluginsById(snapshot);
    const state = await readState(deps.stateFile);
    const recordById = new Map(
      state.records.map((record) => [record.id, record]),
    );
    const presetTexts = presetTextMap(deps.presets ?? ALL_PRESET_PLUGINS);
    const items: PluginUpdateCheckItem[] = [];
    const entriesById = new Map<string, PluginIndexEntry>();
    for (const entry of library.index.plugins) {
      entriesById.set(entry.id, entry);
      const installed = infoById.get(entry.id);
      const base: PluginUpdateCheckItem = {
        id: entry.id,
        name: installed?.name ?? entry.id,
        status: "skipped",
        latestVersion: entry.version,
        engine: entry.engine,
      };
      if (entry.notes) base.notes = entry.notes;
      if (!installed) {
        items.push({ ...base, status: "available" });
        continue;
      }
      base.installedFile = installed.file;
      base.installedVersion = installed.version ?? "";
      if (!satisfiesEngineRange(entry.engine, currentEngine)) {
        items.push({
          ...base,
          skipReason: "engine",
          skipMessage: `需要内核 ${entry.engine}，当前内核 ${currentEngine}`,
        });
        continue;
      }
      const record = recordById.get(entry.id);
      if (record && record.sourceId !== source.id) {
        items.push({
          ...base,
          skipReason: "other-source",
          skipMessage: `该插件来自其他插件库（${record.sourceId}），已跳过覆盖`,
        });
        continue;
      }
      if (
        installed.version &&
        compareVersions(entry.version, installed.version) <= 0
      ) {
        items.push({ ...base, status: "up-to-date" });
        continue;
      }
      let localText: string;
      try {
        localText = await fs.readFile(
          path.join(deps.pluginDir, installed.file),
          "utf8",
        );
      } catch {
        items.push({
          ...base,
          skipReason: "missing-file",
          skipMessage: `本地插件文件不存在：${installed.file}`,
        });
        continue;
      }
      const localHash = sha256Hex(localText);
      if (record) {
        if (record.file === installed.file && record.sha256 === localHash) {
          items.push({ ...base, status: "update" });
        } else {
          items.push({
            ...base,
            skipReason: "modified",
            skipMessage: "本地插件已被手动修改，已跳过覆盖",
          });
        }
        continue;
      }
      const presetText = presetTexts.get(entry.id);
      if (presetText !== undefined && localText === presetText) {
        items.push({ ...base, status: "update" });
      } else {
        items.push({
          ...base,
          skipReason: "untracked",
          skipMessage: "本地插件未被更新通道跟踪，默认跳过覆盖",
        });
      }
    }
    return { items, entriesById };
  }

  async function restoreOld(
    targetPath: string,
    oldText: string,
  ): Promise<void> {
    try {
      await writePluginAtomic(targetPath, oldText, oldText);
    } catch {
      // 恢复失败时尽量保持现状，错误会在上层结果中体现
    }
    try {
      await deps.reload();
    } catch {
      // 重载失败忽略
    }
  }

  async function removeImported(targetPath: string): Promise<void> {
    try {
      await fs.rm(targetPath, { force: true });
    } catch {
      // 清理失败时尽量保持现状
    }
    try {
      await deps.reload();
    } catch {
      // 重载失败忽略
    }
  }

  async function checkUpdates(
    sourceId?: string,
  ): Promise<PluginUpdateCheckResult> {
    const checkedAt = now().toISOString();
    const outcome = await obtainSource(sourceId);
    if (!outcome.ok) {
      const base = {
        ok: false,
        sourceId: outcome.source?.id,
        sourceName: outcome.source?.name,
        checkedAt,
        currentEngineVersion: currentEngine,
        items: [],
        updates: 0,
      };
      if (outcome.unavailable) {
        return {
          ...base,
          unavailable: true,
          message: outcome.error,
          error: outcome.error,
        };
      }
      return {
        ...base,
        message: "检查插件更新失败：" + outcome.error,
        error: outcome.error,
      };
    }
    const { source, library } = outcome;
    let inspection: CheckInspection;
    try {
      inspection = await inspect(source, library);
    } catch (error) {
      const reason = errorMessage(error);
      return {
        ok: false,
        sourceId: source.id,
        sourceName: source.name,
        checkedAt,
        currentEngineVersion: currentEngine,
        items: [],
        updates: 0,
        message: "检查插件更新失败：" + reason,
        error: reason,
      };
    }
    const updates = inspection.items.filter(
      (item) => item.status === "update",
    ).length;
    const available = inspection.items.filter(
      (item) => item.status === "available",
    ).length;
    const parts: string[] = [];
    if (updates) parts.push(`发现 ${updates} 个插件可更新`);
    if (available) parts.push(`发现 ${available} 个插件可导入`);
    return {
      ok: true,
      sourceId: source.id,
      sourceName: source.name,
      tag: library.tag,
      releaseUrl: library.releaseUrl,
      publishedAt: library.publishedAt,
      checkedAt,
      currentEngineVersion: currentEngine,
      items: inspection.items,
      updates,
      message: parts.length ? parts.join("，") : "未发现可更新的插件",
    };
  }

  async function updatePlugins(
    ids?: string[],
    sourceId?: string,
  ): Promise<PluginUpdateRunResult> {
    const checkedAt = now().toISOString();
    const outcome = await obtainSource(sourceId);
    if (!outcome.ok) {
      return {
        ok: false,
        sourceId: outcome.source?.id,
        unavailable: outcome.unavailable,
        checkedAt,
        message: outcome.unavailable
          ? outcome.error
          : "更新插件失败：" + outcome.error,
        items: [],
      };
    }
    const { source, library } = outcome;
    let inspection: CheckInspection;
    try {
      inspection = await inspect(source, library);
    } catch (error) {
      return {
        ok: false,
        sourceId: source.id,
        checkedAt,
        message: "更新插件失败：" + errorMessage(error),
        items: [],
      };
    }
    const requested =
      ids && ids.length ? Array.from(new Set(ids.map((id) => id.trim()))) : undefined;
    const targets = inspection.items.filter(
      (item) =>
        item.status === "update" &&
        (!requested || requested.includes(item.id)),
    );
    const results: PluginUpdateItemResult[] = [];
    if (requested) {
      for (const id of requested) {
        if (targets.some((target) => target.id === id)) continue;
        results.push(
          requestedIdMessage(
            id,
            inspection.items.find((item) => item.id === id),
          ),
        );
      }
    }
    const state = await readState(deps.stateFile);
    const snapshot = deps.getSnapshot();
    const infoById = localPluginsById(snapshot);
    for (const target of targets) {
      const entry = inspection.entriesById.get(target.id);
      if (!entry) {
        results.push({
          id: target.id,
          ok: false,
          status: "failed",
          message: "插件索引中没有该插件",
        });
        continue;
      }
      const installed = infoById.get(entry.id);
      if (!installed) {
        results.push({
          id: entry.id,
          ok: false,
          status: "failed",
          fromVersion: target.installedVersion || undefined,
          toVersion: entry.version,
          message: "本地插件未安装或已移除",
        });
        continue;
      }
      const fromVersion = installed.version ?? "";
      try {
        const text = await library.readPlugin(entry);
        const actualSha = sha256Hex(text);
        validateLibraryPluginText(entry, text, currentEngine);
        const targetPath = path.join(deps.pluginDir, installed.file);
        let oldText: string;
        try {
          oldText = await fs.readFile(targetPath, "utf8");
        } catch {
          throw new Error(`本地插件文件不存在：${installed.file}`);
        }
        const backupName = await createBackup(
          deps.backupDir,
          entry.id,
          fromVersion,
          oldText,
          now(),
        );
        await writePluginAtomic(targetPath, text, oldText);
        let reloaded: PluginUpdateSnapshot;
        try {
          reloaded = await deps.reload();
        } catch (error) {
          await restoreOld(targetPath, oldText);
          throw new Error(
            "重载插件失败，已恢复旧版：" + errorMessage(error),
          );
        }
        const loaded = loadedPluginById(reloaded, entry.id);
        if (
          !loaded ||
          loaded.file !== installed.file ||
          loaded.version !== entry.version
        ) {
          await restoreOld(targetPath, oldText);
          throw new Error("重载后未加载到新版本，已恢复旧版");
        }
        const nextRecord: PluginUpdateRecord = {
          id: entry.id,
          file: installed.file,
          version: entry.version,
          sha256: actualSha,
          tag: library.revision,
          updatedAt: now().toISOString(),
          sourceId: source.id,
        };
        const nextState: PluginUpdateState = {
          schemaVersion: 1,
          records: [
            ...state.records.filter((record) => record.id !== entry.id),
            nextRecord,
          ],
        };
        try {
          await writeStateAtomic(deps.stateFile, nextState);
        } catch (error) {
          await restoreOld(targetPath, oldText);
          throw new Error(
            "写入更新记录失败，已恢复旧版：" + errorMessage(error),
          );
        }
        state.records = nextState.records;
        results.push({
          id: entry.id,
          ok: true,
          status: "updated",
          fromVersion: fromVersion || undefined,
          toVersion: entry.version,
          message: `已更新到 ${entry.version}（旧版已备份：${backupName}）`,
        });
      } catch (error) {
        results.push({
          id: entry.id,
          ok: false,
          status: "failed",
          fromVersion: fromVersion || undefined,
          toVersion: entry.version,
          message: errorMessage(error),
        });
      }
    }
    const updated = results.filter(
      (item) => item.status === "updated",
    ).length;
    const failed = results.filter((item) => item.status === "failed").length;
    const skipped = results.filter(
      (item) => item.status === "skipped",
    ).length;
    const ok = !results.some((item) => !item.ok);
    let message: string;
    if (failed)
      message =
        `插件更新完成：成功 ${updated} 个，失败 ${failed} 个` +
        (skipped ? `，跳过 ${skipped} 个` : "");
    else if (updated)
      message =
        `已更新 ${updated} 个插件` +
        (skipped ? `，跳过 ${skipped} 个` : "");
    else message = "没有可更新的插件";
    return {
      ok,
      sourceId: source.id,
      tag: library.tag,
      checkedAt,
      message,
      items: results,
    };
  }

  async function importPlugins(
    ids?: string[],
    sourceId?: string,
  ): Promise<PluginUpdateRunResult> {
    const checkedAt = now().toISOString();
    const outcome = await obtainSource(sourceId);
    if (!outcome.ok) {
      return {
        ok: false,
        sourceId: outcome.source?.id,
        unavailable: outcome.unavailable,
        checkedAt,
        message: outcome.unavailable
          ? outcome.error
          : "导入插件失败：" + outcome.error,
        items: [],
        imported: 0,
      };
    }
    const { source, library } = outcome;
    let inspection: CheckInspection;
    try {
      inspection = await inspect(source, library);
    } catch (error) {
      return {
        ok: false,
        sourceId: source.id,
        checkedAt,
        message: "导入插件失败：" + errorMessage(error),
        items: [],
        imported: 0,
      };
    }
    const requested =
      ids && ids.length
        ? Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)))
        : undefined;
    const targets = inspection.items.filter(
      (item) =>
        item.status === "available" &&
        (!requested || requested.includes(item.id)),
    );
    const results: PluginUpdateItemResult[] = [];
    if (requested) {
      for (const id of requested) {
        if (targets.some((target) => target.id === id)) continue;
        results.push(
          importRequestedMessage(
            id,
            inspection.items.find((item) => item.id === id),
          ),
        );
      }
    }
    const state = await readState(deps.stateFile);
    await fs.mkdir(deps.pluginDir, { recursive: true }).catch(() => undefined);
    for (const target of targets) {
      const entry = inspection.entriesById.get(target.id);
      if (!entry) {
        results.push({
          id: target.id,
          ok: false,
          status: "failed",
          message: "插件索引中没有该插件",
        });
        continue;
      }
      try {
        if (localPluginsById(deps.getSnapshot()).has(entry.id)) {
          throw new Error("本地已安装同 id 插件，已跳过导入");
        }
        const text = await library.readPlugin(entry);
        const actualSha = sha256Hex(text);
        validateLibraryPluginText(entry, text, currentEngine);
        const fileName = await uniqueImportFileName(
          deps.pluginDir,
          entry.file,
        );
        const targetPath = path.join(deps.pluginDir, fileName);
        await writeNewPluginAtomic(targetPath, text);
        let reloaded: PluginUpdateSnapshot;
        try {
          reloaded = await deps.reload();
        } catch (error) {
          await removeImported(targetPath);
          throw new Error(
            "重载插件失败，已移除导入文件：" + errorMessage(error),
          );
        }
        const loaded = loadedPluginById(reloaded, entry.id);
        if (
          !loaded ||
          loaded.file !== fileName ||
          loaded.version !== entry.version
        ) {
          await removeImported(targetPath);
          throw new Error("重载后未加载到该插件，已移除导入文件");
        }
        const nextRecord: PluginUpdateRecord = {
          id: entry.id,
          file: fileName,
          version: entry.version,
          sha256: actualSha,
          tag: library.revision,
          updatedAt: now().toISOString(),
          sourceId: source.id,
        };
        const nextState: PluginUpdateState = {
          schemaVersion: 1,
          records: [
            ...state.records.filter((record) => record.id !== entry.id),
            nextRecord,
          ],
        };
        try {
          await writeStateAtomic(deps.stateFile, nextState);
        } catch (error) {
          await removeImported(targetPath);
          throw new Error(
            "写入导入记录失败，已移除导入文件：" + errorMessage(error),
          );
        }
        state.records = nextState.records;
        results.push({
          id: entry.id,
          ok: true,
          status: "imported",
          toVersion: entry.version,
          message: `已导入插件文件：${fileName}（来源：${source.name}）`,
        });
      } catch (error) {
        results.push({
          id: entry.id,
          ok: false,
          status: "failed",
          toVersion: entry.version,
          message: errorMessage(error),
        });
      }
    }
    const imported = results.filter(
      (item) => item.status === "imported",
    ).length;
    const failed = results.filter((item) => item.status === "failed").length;
    const skipped = results.filter(
      (item) => item.status === "skipped",
    ).length;
    const ok = !results.some((item) => !item.ok);
    let message: string;
    if (failed)
      message =
        `插件导入完成：成功 ${imported} 个，失败 ${failed} 个` +
        (skipped ? `，跳过 ${skipped} 个` : "");
    else if (imported)
      message =
        `已导入 ${imported} 个插件` +
        (skipped ? `，跳过 ${skipped} 个` : "");
    else message = "没有可导入的插件";
    return {
      ok,
      sourceId: source.id,
      tag: library.tag,
      checkedAt,
      message,
      items: results,
      imported,
    };
  }

  return { checkUpdates, updatePlugins, importPlugins };
}
