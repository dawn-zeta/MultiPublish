import { createHash } from "node:crypto";
import { PLUGIN_ID_PATTERN } from "./plugin-config.ts";
import {
  isValidEngineRange,
  PLUGIN_ENGINE_VERSION,
  satisfiesEngineRange,
} from "./plugin-schema.ts";

export const PLUGIN_UPDATE_REPO = "dawn-zeta/MultiPublish-Plugins";
export const PLUGIN_UPDATE_FEED_URL =
  "https://github.com/" + PLUGIN_UPDATE_REPO + "/releases.atom";
export const PLUGIN_UPDATE_TAG_PREFIX = "plugins-";

export function pluginUpdateFeedUrl(repo: string = PLUGIN_UPDATE_REPO): string {
  return `https://github.com/${repo}/releases.atom`;
}

export function pluginUpdateAssetUrl(
  assetsBaseUrl: string,
  file: string,
): string {
  return assetsBaseUrl + encodeURIComponent(file);
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export class PluginFetchError extends Error {
  readonly status?: number;
  readonly url?: string;

  constructor(
    message: string,
    options: { status?: number; url?: string } = {},
  ) {
    super(message);
    this.name = "PluginFetchError";
    this.status = options.status;
    this.url = options.url;
  }
}

export class PluginReleaseNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginReleaseNotFoundError";
  }
}

export interface ParsedPluginRelease {
  tag: string;
  assetsBaseUrl: string;
  releaseUrl: string;
  publishedAt?: string;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      try {
        return String.fromCodePoint(Number.parseInt(dec, 10));
      } catch {
        return "";
      }
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function findEntryLink(entry: string): string {
  const links = entry.match(/<link\b[^>]*>/gi) ?? [];
  let fallback = "";
  for (const link of links) {
    const rel = /\brel="([^"]*)"/i.exec(link)?.[1] ?? "";
    const href = decodeXmlEntities(
      /\bhref="([^"]*)"/i.exec(link)?.[1] ?? "",
    );
    if (!href) continue;
    if (/^alternate$/i.test(rel)) return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function tagFromReleaseLink(link: string): string {
  if (!link) return "";
  try {
    const match = new URL(link).pathname.match(/\/releases\/tag\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return "";
  }
}

/**
 * 解析插件仓库的 releases.atom，选取最新一个 tag 以 plugins- 开头的正式
 * 插件 Release。预发布（-beta / -rc 等）会被跳过；资产基址用 tag 拼出，
 * 不依赖 GitHub API 与 raw.githubusercontent.com。
 */
export function parsePluginReleaseFeed(
  xml: string,
  repo: string = PLUGIN_UPDATE_REPO,
): ParsedPluginRelease {
  if (typeof xml !== "string" || !/<feed\b/i.test(xml))
    throw new Error("插件 Release 订阅格式无效");
  const entries = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map(
    (match) => {
      const body = match[1] ?? "";
      const title = decodeXmlEntities(
        /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? "",
      ).trim();
      const link = findEntryLink(body);
      return {
        tag: (tagFromReleaseLink(link) || title).trim(),
        link,
        updated: (
          /<updated\b[^>]*>([\s\S]*?)<\/updated>/i.exec(body)?.[1] ?? ""
        ).trim(),
      };
    },
  );
  for (const entry of entries) {
    const tag = entry.tag;
    if (!tag) continue;
    if (
      !tag.toLowerCase().startsWith(PLUGIN_UPDATE_TAG_PREFIX.toLowerCase())
    )
      continue;
    if (!/^[A-Za-z0-9._-]+$/.test(tag)) continue;
    if (/-(alpha|beta|rc|pre|dev|draft|test)\d*$/i.test(tag)) continue;
    const releaseUrl = tagFromReleaseLink(entry.link)
      ? entry.link
      : `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
    return {
      tag,
      assetsBaseUrl:
        `https://github.com/${repo}/releases/download/` +
        `${encodeURIComponent(tag)}/`,
      releaseUrl,
      publishedAt: entry.updated || undefined,
    };
  }
  throw new PluginReleaseNotFoundError(
    `插件仓库还没有发布正式插件 Release（tag 需以 ${PLUGIN_UPDATE_TAG_PREFIX} 开头）`,
  );
}

export interface PluginIndexEntry {
  id: string;
  version: string;
  file: string;
  sha256: string;
  engine: string;
  notes?: string;
}

export interface PluginReleaseIndex {
  schemaVersion: 1;
  generatedAt?: string;
  plugins: PluginIndexEntry[];
}

export type ParsePluginIndexResult =
  | { ok: true; index: PluginReleaseIndex }
  | { ok: false; error: string };

class PluginIndexError extends Error {}

const INDEX_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const INDEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const INDEX_ROOT_KEYS = ["schemaVersion", "generatedAt", "plugins"];
const INDEX_ENTRY_KEYS = ["id", "version", "file", "sha256", "engine", "notes"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function indexFail(message: string): never {
  throw new PluginIndexError(message);
}

export function isSafePluginFileName(name: string): boolean {
  if (typeof name !== "string") return false;
  const value = name.trim();
  if (!value || value !== name) return false;
  if (value.length > 100) return false;
  if (value.startsWith(".")) return false;
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(value)) return false;
  if (!value.toLowerCase().endsWith(".json")) return false;
  if (value === ".json") return false;
  return true;
}

/**
 * 解析并严格校验插件源 index.json：
 * { schemaVersion: 1, generatedAt?, plugins: [{ id, version, file, sha256, engine, notes? }] }
 */
export function parsePluginIndex(text: string): ParsePluginIndexResult {
  try {
    const cleaned = String(text ?? "")
      .replace(/^\uFEFF/, "")
      .trim();
    if (!cleaned) indexFail("索引内容为空");
    let raw: unknown;
    try {
      raw = JSON.parse(cleaned);
    } catch (error) {
      indexFail(
        "索引 JSON 解析失败：" +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    if (!isRecord(raw)) indexFail("索引必须是 JSON 对象");
    const unknownRoot = Object.keys(raw).filter(
      (key) => !INDEX_ROOT_KEYS.includes(key),
    );
    if (unknownRoot.length)
      indexFail(`索引含有未知字段：${unknownRoot.join("、")}`);
    if (raw.schemaVersion !== 1)
      indexFail(
        `索引 schemaVersion 仅支持 1，收到 ${JSON.stringify(raw.schemaVersion)}`,
      );
    let generatedAt: string | undefined;
    if (raw.generatedAt !== undefined) {
      if (!isNonEmptyString(raw.generatedAt))
        indexFail("索引 generatedAt 必须是非空字符串");
      if (Number.isNaN(Date.parse(raw.generatedAt)))
        indexFail("索引 generatedAt 不是合法的时间");
      generatedAt = raw.generatedAt.trim();
    }
    if (!Array.isArray(raw.plugins)) indexFail("索引 plugins 必须是数组");
    const plugins: PluginIndexEntry[] = [];
    const ids = new Set<string>();
    const files = new Set<string>();
    raw.plugins.forEach((item, index) => {
      const at = `plugins[${index}]`;
      if (!isRecord(item)) indexFail(`${at} 必须是对象`);
      const unknown = Object.keys(item).filter(
        (key) => !INDEX_ENTRY_KEYS.includes(key),
      );
      if (unknown.length)
        indexFail(`${at} 含有未知字段：${unknown.join("、")}`);
      if (!isNonEmptyString(item.id) || !PLUGIN_ID_PATTERN.test(item.id))
        indexFail(`${at}.id 必须是小写字母开头的 2~40 位小写字母、数字、- 或 _`);
      if (ids.has(item.id)) indexFail(`${at}.id 重复：${item.id}`);
      if (
        !isNonEmptyString(item.version) ||
        !INDEX_VERSION_PATTERN.test(item.version)
      )
        indexFail(`${at}.version 必须是合法的版本号`);
      if (!isNonEmptyString(item.file) || !isSafePluginFileName(item.file))
        indexFail(`${at}.file 必须是安全的 .json 文件名`);
      if (files.has(item.file.toLowerCase()))
        indexFail(`${at}.file 重复：${item.file}`);
      if (
        !isNonEmptyString(item.sha256) ||
        !INDEX_SHA256_PATTERN.test(item.sha256)
      )
        indexFail(`${at}.sha256 必须是 64 位十六进制字符串`);
      if (!isNonEmptyString(item.engine) || !isValidEngineRange(item.engine))
        indexFail(`${at}.engine 必须是合法的内核版本范围，例如 ^2.0.0`);
      let notes: string | undefined;
      if (item.notes !== undefined) {
        if (typeof item.notes !== "string")
          indexFail(`${at}.notes 必须是字符串`);
        if (item.notes.length > 1000)
          indexFail(`${at}.notes 长度不能超过 1000`);
        notes = item.notes.trim();
      }
      ids.add(item.id);
      files.add(item.file.toLowerCase());
      const entry: PluginIndexEntry = {
        id: item.id,
        version: item.version,
        file: item.file,
        sha256: item.sha256.toLowerCase(),
        engine: item.engine.trim(),
      };
      if (notes) entry.notes = notes;
      plugins.push(entry);
    });
    const result: PluginReleaseIndex = { schemaVersion: 1, plugins };
    if (generatedAt !== undefined) result.generatedAt = generatedAt;
    return { ok: true, index: result };
  } catch (error) {
    if (error instanceof PluginIndexError)
      return { ok: false, error: error.message };
    throw error;
  }
}

export function isIndexEntryCompatibleWithEngine(
  entry: PluginIndexEntry,
  currentEngineVersion: string = PLUGIN_ENGINE_VERSION,
): boolean {
  return satisfiesEngineRange(entry.engine, currentEngineVersion);
}
