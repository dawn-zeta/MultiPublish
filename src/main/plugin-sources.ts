import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  PluginSourceInfo,
  PluginSourceType,
} from "../shared/types.ts";

export const OFFICIAL_PLUGIN_SOURCE_ID = "official";
export const OFFICIAL_PLUGIN_SOURCE_NAME = "官方插件库";

const SOURCE_TYPES: PluginSourceType[] = ["github", "git", "local"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const GITHUB_NAME_PATTERN = /^[A-Za-z0-9_.-]+$/;
const SCP_GIT_PATTERN = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;

export interface PluginSourceStoreOptions {
  file: string;
  officialRepo: string;
  now?: () => Date;
}

export interface PluginSourceStore {
  list(): Promise<PluginSourceInfo[]>;
  get(id: string): Promise<PluginSourceInfo | undefined>;
  add(input: unknown): Promise<PluginSourceInfo>;
  remove(id: string): Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isSourceType(value: unknown): value is PluginSourceType {
  return typeof value === "string" && SOURCE_TYPES.includes(value as PluginSourceType);
}

export function normalizeGitHubSource(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("请填写 GitHub 仓库地址，例如 owner/repo");
  if (CONTROL_CHARS.test(value)) throw new Error("GitHub 仓库地址包含非法字符");
  let owner = "";
  let repo = "";
  if (
    /^https?:\/\//i.test(value) ||
    /^(?:www\.)?github\.com\//i.test(value)
  ) {
    let parsed: URL;
    try {
      parsed = new URL(/^https?:\/\//i.test(value) ? value : "https://" + value);
    } catch {
      throw new Error("GitHub 仓库地址无效，请填写 owner/repo 或完整仓库链接");
    }
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname))
      throw new Error("GitHub 仓库地址必须指向 github.com");
    if (parsed.username || parsed.password)
      throw new Error("GitHub 仓库地址不能包含账号密码或令牌");
    if (parsed.search || parsed.hash)
      throw new Error("GitHub 仓库地址不能带查询参数或锚点");
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length !== 2)
      throw new Error("GitHub 仓库地址应形如 https://github.com/owner/repo");
    owner = segments[0];
    repo = segments[1].replace(/\.git$/i, "");
  } else {
    const match = /^([^/]+)\/([^/]+)$/.exec(value);
    if (!match)
      throw new Error("GitHub 仓库地址应为 owner/repo 或 https://github.com/owner/repo");
    owner = match[1];
    repo = match[2].replace(/\.git$/i, "");
  }
  if (
    !owner ||
    !repo ||
    !GITHUB_NAME_PATTERN.test(owner) ||
    !GITHUB_NAME_PATTERN.test(repo) ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".."
  )
    throw new Error("GitHub 仓库的 owner/repo 名称不合法");
  return `${owner}/${repo}`;
}

export function normalizeGitSource(input: string): string {
  const value = input.trim();
  if (!value) throw new Error("请填写 Git 仓库地址");
  if (value.length > 2000) throw new Error("Git 仓库地址过长");
  if (CONTROL_CHARS.test(value)) throw new Error("Git 仓库地址包含非法字符");
  if (SCP_GIT_PATTERN.test(value)) {
    if (value.startsWith("-")) throw new Error("Git 仓库地址无效");
    return value;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Git 仓库地址无效，请填写 https://、ssh:// 或 git@ 开头的地址");
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!["https:", "http:", "ssh:", "git:", "file:"].includes(protocol))
    throw new Error("Git 仓库地址仅支持 https、http、ssh、git 或 file 协议");
  if (parsed.password)
    throw new Error("Git 仓库地址不能包含密码或令牌，请使用系统凭据管理器");
  if ((protocol === "https:" || protocol === "http:") && parsed.username)
    throw new Error("Git 仓库地址不能包含账号或令牌，请去掉地址中的用户名");
  if (protocol !== "file:" && !parsed.hostname)
    throw new Error("Git 仓库地址缺少主机名");
  if (protocol !== "file:" && !parsed.hostname.includes(".") && parsed.hostname !== "localhost")
    throw new Error("Git 仓库地址的主机名无效");
  const normalized = parsed.toString();
  if (protocol !== "file:" && normalized.endsWith("/"))
    return normalized.replace(/\/+$/, "");
  return normalized;
}

export function normalizeLocalSource(input: string): string {
  const value = input.trim().replace(/^"(.*)"$/, "$1");
  if (!value) throw new Error("请填写本地插件库目录");
  if (CONTROL_CHARS.test(value)) throw new Error("本地插件库目录包含非法字符");
  return path.resolve(value);
}

export function normalizePluginSourceLocation(
  type: PluginSourceType,
  location: string,
): string {
  if (type === "github") return normalizeGitHubSource(location);
  if (type === "git") return normalizeGitSource(location);
  return normalizeLocalSource(location);
}

function sourceKey(type: PluginSourceType, location: string): string {
  return `${type}:${location.toLowerCase()}`;
}

function defaultSourceName(type: PluginSourceType, location: string): string {
  if (type === "github") return location;
  if (type === "local") return path.basename(location) || location;
  try {
    const parsed = new URL(location);
    const segment = parsed.pathname.split("/").filter(Boolean).pop();
    if (segment) return segment.replace(/\.git$/i, "");
  } catch {
    const match = /[:/]([^/:]+?)(?:\.git)?$/.exec(location);
    if (match?.[1]) return match[1];
  }
  return "Git 插件库";
}

function normalizeSourceName(input: unknown, type: PluginSourceType, location: string): string {
  if (input === undefined || input === null) return defaultSourceName(type, location);
  if (typeof input !== "string") throw new Error("插件库名称必须是字符串");
  const trimmed = input.trim();
  if (!trimmed) return defaultSourceName(type, location);
  if (CONTROL_CHARS.test(trimmed)) throw new Error("插件库名称包含非法字符");
  if (trimmed.length > 40) throw new Error("插件库名称不能超过 40 个字符");
  return trimmed;
}

export function officialPluginSource(repo: string): PluginSourceInfo {
  return {
    id: OFFICIAL_PLUGIN_SOURCE_ID,
    name: OFFICIAL_PLUGIN_SOURCE_NAME,
    type: "github",
    location: repo,
    builtin: true,
  };
}

function generateSourceId(type: PluginSourceType, location: string): string {
  return (
    "src-" +
    createHash("sha256")
      .update(sourceKey(type, location), "utf8")
      .digest("hex")
      .slice(0, 12)
  );
}

function readStoredSources(text: string): PluginSourceInfo[] {
  const raw = JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
  if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.sources))
    return [];
  const sources: PluginSourceInfo[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const item of raw.sources) {
    if (!isRecord(item)) continue;
    if (
      typeof item.id !== "string" ||
      !item.id.startsWith("src-") ||
      typeof item.name !== "string" ||
      !isSourceType(item.type) ||
      typeof item.location !== "string"
    )
      continue;
    let location: string;
    try {
      location = normalizePluginSourceLocation(item.type, item.location);
    } catch {
      continue;
    }
    const name = item.name.trim();
    if (!name || name.length > 40 || CONTROL_CHARS.test(name)) continue;
    const key = sourceKey(item.type, location);
    if (ids.has(item.id) || keys.has(key)) continue;
    ids.add(item.id);
    keys.add(key);
    const source: PluginSourceInfo = {
      id: item.id,
      name,
      type: item.type,
      location,
    };
    if (typeof item.addedAt === "string" && !Number.isNaN(Date.parse(item.addedAt)))
      source.addedAt = item.addedAt;
    sources.push(source);
  }
  return sources;
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + ".tmp";
  try {
    await fs.writeFile(temp, text, "utf8");
    try {
      await fs.rename(temp, file);
    } catch {
      await fs.writeFile(file, text, "utf8");
      await fs.rm(temp, { force: true });
    }
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function createPluginSourceStore(
  options: PluginSourceStoreOptions,
): PluginSourceStore {
  const now = () => options.now?.() ?? new Date();
  const official = officialPluginSource(options.officialRepo);

  async function readCustom(): Promise<PluginSourceInfo[]> {
    try {
      return readStoredSources(await fs.readFile(options.file, "utf8"));
    } catch {
      return [];
    }
  }

  async function persist(sources: PluginSourceInfo[]): Promise<void> {
    const payload = {
      schemaVersion: 1,
      sources: sources.map((source) => {
        const item: Record<string, unknown> = {
          id: source.id,
          name: source.name,
          type: source.type,
          location: source.location,
        };
        if (source.addedAt) item.addedAt = source.addedAt;
        return item;
      }),
    };
    try {
      await writeAtomic(options.file, JSON.stringify(payload, null, 2) + "\n");
    } catch (error) {
      throw new Error("保存插件库配置失败：" + errorMessage(error));
    }
  }

  async function list(): Promise<PluginSourceInfo[]> {
    return [official, ...(await readCustom())];
  }

  async function get(id: string): Promise<PluginSourceInfo | undefined> {
    const target = String(id ?? "").trim();
    if (!target) return undefined;
    return (await list()).find((source) => source.id === target);
  }

  async function add(input: unknown): Promise<PluginSourceInfo> {
    if (!isRecord(input)) throw new Error("插件库参数无效");
    const type = input.type;
    if (!isSourceType(type))
      throw new Error("插件库类型仅支持 github、git 或 local");
    if (typeof input.location !== "string")
      throw new Error("请填写插件库地址或目录");
    const location = normalizePluginSourceLocation(type, input.location);
    const name = normalizeSourceName(input.name, type, location);
    const custom = await readCustom();
    const all = [official, ...custom];
    const key = sourceKey(type, location);
    const duplicate = all.find((source) => sourceKey(source.type, source.location) === key);
    if (duplicate) {
      throw new Error(
        duplicate.id === official.id
          ? "插件库已存在：官方插件库"
          : `插件库已存在：${duplicate.name}`,
      );
    }
    const existingIds = new Set(all.map((source) => source.id));
    const baseId = generateSourceId(type, location);
    let id = baseId;
    let suffix = 2;
    while (existingIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix++;
    }
    const source: PluginSourceInfo = {
      id,
      name,
      type,
      location,
      addedAt: now().toISOString(),
    };
    await persist([...custom, source]);
    return source;
  }

  async function remove(id: string): Promise<void> {
    const target = String(id ?? "").trim();
    if (target === official.id)
      throw new Error("官方插件库不可移除");
    const custom = await readCustom();
    if (!custom.some((source) => source.id === target))
      throw new Error("插件库不存在：" + target);
    await persist(custom.filter((source) => source.id !== target));
  }

  return { list, get, add, remove };
}
