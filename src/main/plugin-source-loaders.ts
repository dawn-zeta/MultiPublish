import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { builtinPlatformIds } from "../shared/platforms.ts";
import type { PluginSourceInfo } from "../shared/types.ts";
import { parsePluginText } from "./plugin-config.ts";
import { PLUGIN_ENGINE_VERSION, isValidEngineRange } from "./plugin-schema.ts";
import {
  parsePluginIndex,
  parsePluginReleaseFeed,
  pluginUpdateAssetUrl,
  pluginUpdateFeedUrl,
  PluginFetchError,
  PluginReleaseNotFoundError,
  sha256Hex,
  type PluginIndexEntry,
  type PluginReleaseIndex,
} from "./plugin-update.ts";

export interface LoadedPluginSource {
  source: PluginSourceInfo;
  /** 用于更新/导入记录的来源修订标识 */
  revision: string;
  /** 展示用版本标记：GitHub Release tag、Git 提交短哈希 */
  tag?: string;
  releaseUrl?: string;
  publishedAt?: string;
  index: PluginReleaseIndex;
  readPlugin(entry: PluginIndexEntry): Promise<string>;
}

export type PluginSourceLoadResult =
  | { ok: true; library: LoadedPluginSource }
  | { ok: false; error: string; unavailable?: boolean };

export interface PluginSourceLoaderOptions {
  fetchText: (url: string) => Promise<string>;
  officialRepo: string;
  officialFeedUrl?: string;
  gitCacheDir: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof PluginFetchError && error.status === 404;
}

export async function loadGithubPluginSource(
  source: PluginSourceInfo,
  options: Pick<
    PluginSourceLoaderOptions,
    "fetchText" | "officialRepo" | "officialFeedUrl"
  >,
): Promise<PluginSourceLoadResult> {
  const repo =
    source.id === "official" ? options.officialRepo : source.location;
  const feedUrl =
    source.id === "official" && options.officialFeedUrl
      ? options.officialFeedUrl
      : pluginUpdateFeedUrl(repo);
  let xml: string;
  try {
    xml = await options.fetchText(feedUrl);
  } catch (error) {
    if (isNotFoundError(error)) {
      return {
        ok: false,
        unavailable: true,
        error:
          `插件仓库尚未创建或尚未发布插件版本（当前仓库：${repo}）。` +
          `请确认仓库已在 GitHub 公开，并发布 tag 以 plugins- 开头的正式 Release` +
          `（需包含 index.json 与各插件 JSON 文件）。`,
      };
    }
    return { ok: false, error: errorMessage(error) };
  }
  let release;
  try {
    release = parsePluginReleaseFeed(xml, repo);
  } catch (error) {
    if (error instanceof PluginReleaseNotFoundError) {
      return {
        ok: false,
        unavailable: true,
        error:
          `插件仓库尚未创建或尚未发布插件版本（当前仓库：${repo}，` +
          `未找到 tag 以 plugins- 开头的正式 Release）。` +
          `请先发布 tag 以 plugins- 开头的正式 Release，` +
          `并上传 index.json 与各插件 JSON 文件。`,
      };
    }
    return { ok: false, error: errorMessage(error) };
  }
  const indexUrl = pluginUpdateAssetUrl(release.assetsBaseUrl, "index.json");
  let indexText: string;
  try {
    indexText = await options.fetchText(indexUrl);
  } catch (error) {
    if (isNotFoundError(error)) {
      return {
        ok: false,
        error:
          `插件 Release「${release.tag}」缺少索引文件 index.json，` +
          `请检查该 Release 是否已完整上传 index.json 与各插件 JSON 文件`,
      };
    }
    return { ok: false, error: errorMessage(error) };
  }
  const parsed = parsePluginIndex(indexText);
  if (!parsed.ok)
    return { ok: false, error: "插件索引校验失败：" + parsed.error };
  return {
    ok: true,
    library: {
      source,
      revision: release.tag,
      tag: release.tag,
      releaseUrl: release.releaseUrl,
      publishedAt: release.publishedAt,
      index: parsed.index,
      readPlugin: async (entry) =>
        options.fetchText(pluginUpdateAssetUrl(release.assetsBaseUrl, entry.file)),
    },
  };
}

function validateSingleIndexEntry(entry: PluginIndexEntry): boolean {
  return parsePluginIndex(
    JSON.stringify({ schemaVersion: 1, plugins: [entry] }),
  ).ok;
}

async function loadLocalPluginSource(
  source: PluginSourceInfo,
): Promise<PluginSourceLoadResult> {
  const dir = source.location;
  let stat;
  try {
    stat = await fs.stat(dir);
  } catch {
    return {
      ok: false,
      error: `本地插件库目录不存在：${dir}`,
    };
  }
  if (!stat.isDirectory())
    return { ok: false, error: `本地插件库不是目录：${dir}` };
  const indexPath = path.join(dir, "index.json");
  let indexText: string | undefined;
  try {
    indexText = await fs.readFile(indexPath, "utf8");
  } catch {
    indexText = undefined;
  }
  let index: PluginReleaseIndex;
  if (indexText !== undefined) {
    const parsed = parsePluginIndex(indexText);
    if (!parsed.ok)
      return { ok: false, error: "插件索引校验失败：" + parsed.error };
    index = parsed.index;
  } else {
    let files: string[];
    try {
      files = (await fs.readdir(dir))
        .filter(
          (name) =>
            name.toLowerCase().endsWith(".json") &&
            name.toLowerCase() !== "index.json",
        )
        .sort();
    } catch (error) {
      return {
        ok: false,
        error: `读取本地插件库目录失败：${errorMessage(error)}`,
      };
    }
    const plugins: PluginIndexEntry[] = [];
    const usedIds = new Set<string>();
    const usedFiles = new Set<string>();
    for (const file of files) {
      let text: string;
      try {
        text = await fs.readFile(path.join(dir, file), "utf8");
      } catch {
        continue;
      }
      const parsed = parsePluginText(text, builtinPlatformIds);
      if (!parsed.ok) continue;
      const plugin = parsed.plugin;
      if (!plugin.version) continue;
      if (
        builtinPlatformIds.has(plugin.id) &&
        plugin.schemaVersion !== 2
      )
        continue;
      const engine =
        plugin.engine && isValidEngineRange(plugin.engine)
          ? plugin.engine
          : `^${PLUGIN_ENGINE_VERSION}`;
      const entry: PluginIndexEntry = {
        id: plugin.id,
        version: plugin.version,
        file,
        sha256: sha256Hex(text),
        engine,
      };
      if (
        usedIds.has(entry.id) ||
        usedFiles.has(entry.file.toLowerCase()) ||
        !validateSingleIndexEntry(entry)
      )
        continue;
      usedIds.add(entry.id);
      usedFiles.add(entry.file.toLowerCase());
      plugins.push(entry);
    }
    if (!plugins.length) {
      return {
        ok: false,
        error:
          `本地插件库目录中没有 index.json，也没有可导入的插件 JSON` +
          `（需要合法插件文件且声明 version）：${dir}`,
      };
    }
    index = { schemaVersion: 1, plugins };
  }
  return {
    ok: true,
    library: {
      source,
      revision: "local",
      index,
      readPlugin: async (entry) => {
        try {
          return await fs.readFile(path.join(dir, entry.file), "utf8");
        } catch (error) {
          throw new Error(
            `读取本地插件文件失败：${entry.file}（${errorMessage(error)}）`,
          );
        }
      },
    },
  };
}

const GIT_TIMEOUT_MS = 120000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;

function runGit(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.eol=lf",
        "-c",
        "core.longpaths=true",
        ...args,
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() =>
        reject(
          new Error(
            `Git 操作超时（${Math.round(GIT_TIMEOUT_MS / 1000)} 秒），请检查网络后重试`,
          ),
        ),
      );
    }, GIT_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < GIT_MAX_BUFFER) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < GIT_MAX_BUFFER) stderr += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      finish(() => {
        if (error.code === "ENOENT")
          reject(
            new Error("未找到 Git 命令，请先安装 Git 并确保它在系统 PATH 中"),
          );
        else reject(new Error("启动 Git 失败：" + error.message));
      });
    });
    child.on("close", (code) => {
      finish(() => {
        if (code === 0) {
          resolve(stdout.trim());
          return;
        }
        reject(new Error(stderr.trim() || `Git 命令退出码 ${code}`));
      });
    });
  });
}

function friendlyGitError(error: unknown, location: string): string {
  const raw = errorMessage(error).trim();
  if (/操作超时|未找到 Git|启动 Git 失败/.test(raw)) return raw;
  const compact = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-2)
    .join(" ")
    .slice(0, 300);
  if (
    /Authentication failed|could not read Username|terminal prompts disabled|Permission denied|Invalid username or password|HTTP Basic: Access denied|401|403/i.test(
      raw,
    )
  )
    return "Git 仓库需要认证或凭据无效，请先在系统 Git 中配置访问凭据后重试";
  if (
    /Repository not found|does not appear to be a git repository|not a git repository/i.test(
      raw,
    )
  )
    return `Git 仓库不存在或无访问权限：${location}`;
  if (
    /Could not resolve host|Failed to connect|unable to access|Connection refused|Connection timed out|Network is unreachable/i.test(
      raw,
    )
  )
    return `无法连接 Git 仓库，请检查网络或地址：${location}`;
  return `Git 操作失败：${compact || "未知错误"}`;
}

function gitCacheDirFor(root: string, sourceId: string): string {
  const safe = sourceId.replace(/[^A-Za-z0-9._-]/g, "_") || "source";
  return path.join(root, safe);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target);
    return true;
  } catch {
    return false;
  }
}

async function prepareGitCheckout(
  source: PluginSourceInfo,
  gitCacheDir: string,
): Promise<string> {
  await fs.mkdir(gitCacheDir, { recursive: true });
  const dir = gitCacheDirFor(gitCacheDir, source.id);
  const hasGit = await pathExists(path.join(dir, ".git"));
  if (hasGit) {
    await runGit(["-C", dir, "fetch", "--depth", "1", "--no-tags", "origin"]);
    await runGit(["-C", dir, "reset", "--hard", "FETCH_HEAD"]);
    return dir;
  }
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  const temp = `${dir}.tmp-${process.pid}-${Date.now()}`;
  await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
  try {
    await runGit([
      "clone",
      "--depth",
      "1",
      "--no-tags",
      source.location,
      temp,
    ]);
    await fs.rename(temp, dir);
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return dir;
}

async function loadGitPluginSource(
  source: PluginSourceInfo,
  options: PluginSourceLoaderOptions,
): Promise<PluginSourceLoadResult> {
  let dir: string;
  try {
    dir = await prepareGitCheckout(source, options.gitCacheDir);
  } catch (error) {
    return { ok: false, error: friendlyGitError(error, source.location) };
  }
  let sha: string;
  try {
    sha = await runGit(["-C", dir, "rev-parse", "HEAD"]);
  } catch (error) {
    return { ok: false, error: friendlyGitError(error, source.location) };
  }
  const shortSha = sha.slice(0, 12);
  let indexText: string;
  try {
    indexText = await fs.readFile(path.join(dir, "index.json"), "utf8");
  } catch {
    return {
      ok: false,
      error: `Git 插件库缺少 index.json：${source.location}（请把 index.json 放在仓库根目录）`,
    };
  }
  const parsed = parsePluginIndex(indexText);
  if (!parsed.ok)
    return { ok: false, error: "插件索引校验失败：" + parsed.error };
  return {
    ok: true,
    library: {
      source,
      revision: `git:${sha}`,
      tag: `git:${shortSha}`,
      index: parsed.index,
      readPlugin: async (entry) => {
        try {
          return await fs.readFile(path.join(dir, entry.file), "utf8");
        } catch (error) {
          throw new Error(
            `Git 插件库中缺少或无法读取插件文件：${entry.file}（${errorMessage(error)}）`,
          );
        }
      },
    },
  };
}

export async function loadPluginSource(
  source: PluginSourceInfo,
  options: PluginSourceLoaderOptions,
): Promise<PluginSourceLoadResult> {
  if (source.type === "github")
    return loadGithubPluginSource(source, options);
  if (source.type === "local") return loadLocalPluginSource(source);
  if (source.type === "git") return loadGitPluginSource(source, options);
  return {
    ok: false,
    error: `不支持的插件库类型：${String((source as { type?: unknown }).type)}`,
  };
}

export function createPluginSourceLoader(
  options: PluginSourceLoaderOptions,
): (source: PluginSourceInfo) => Promise<PluginSourceLoadResult> {
  return (source) =>
    loadPluginSource(source, options);
}

export function sourceTypeLabel(type: PluginSourceInfo["type"]): string {
  if (type === "github") return "GitHub Release";
  if (type === "git") return "Git 仓库";
  return "本地目录";
}
