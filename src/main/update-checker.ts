import type { UpdateCheckSuccess } from "../shared/types.ts";

/** 检查更新读取的 GitHub 仓库（发布 Release 的仓库） */
export const UPDATE_REPO = "dawn-zeta/MultiPublish";
export const UPDATE_API_URL =
  "https://api.github.com/repos/" + UPDATE_REPO + "/releases/latest";
/** Releases Atom 订阅不受 API 每小时 60 次的未认证限流影响 */
export const UPDATE_FEED_URL =
  "https://github.com/" + UPDATE_REPO + "/releases.atom";

export interface UpdateAssetInfo {
  name: string;
  url: string;
  size: number;
}

export interface UpdateTarget {
  platform?: string;
  arch?: string;
}

function macArchName(arch: string | undefined): "arm64" | "x64" {
  return arch === "arm64" ? "arm64" : "x64";
}

/** 去掉前缀 v、预发布后缀（-beta 等），只保留数字版本段 */
export function normalizeVersion(input: string): string {
  const raw = String(input ?? "")
    .trim()
    .replace(/^v/i, "");
  const match = raw.match(/^(\d+(?:\.\d+){0,3})/);
  return match ? match[1] : raw;
}

/** 返回 1 表示 a 比 b 新，-1 表示更旧，0 表示相同；缺位按 0 处理 */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const pb = normalizeVersion(b)
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(pa.length, pb.length);
  for (let index = 0; index < length; index++) {
    const diff = (pa[index] ?? 0) - (pb[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * 解析 GitHub releases/latest 响应。只信任 https 下载地址：
 * Windows 取 MultiPublish-Setup-*.exe 安装包资产，macOS 按架构取
 * MultiPublish-macOS-<version>-<arch>.dmg（没有 dmg 时退回 zip）。
 */
export function parseReleasePayload(
  payload: unknown,
  currentVersion: string,
  now: Date = new Date(),
  target: UpdateTarget = {},
): UpdateCheckSuccess {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error("GitHub 返回的数据格式无效");
  const record = payload as Record<string, unknown>;
  const tag =
    typeof record.tag_name === "string" ? record.tag_name.trim() : "";
  if (!tag) throw new Error("GitHub 返回的 Release 缺少 tag_name");
  if (record.draft === true)
    throw new Error("最新版本还是草稿状态，尚未正式发布");
  const assets: UpdateAssetInfo[] = [];
  const rawAssets = Array.isArray(record.assets) ? record.assets : [];
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue;
    const asset = item as Record<string, unknown>;
    if (
      typeof asset.name !== "string" ||
      typeof asset.browser_download_url !== "string" ||
      !/^https:\/\//i.test(asset.browser_download_url)
    )
      continue;
    assets.push({
      name: asset.name,
      url: asset.browser_download_url,
      size:
        typeof asset.size === "number" && asset.size > 0
          ? Math.round(asset.size)
          : 0,
    });
  }
  const platform = target.platform ?? process.platform;
  const arch = target.arch ?? process.arch;
  let installer: UpdateAssetInfo | undefined;
  if (platform === "darwin") {
    const archName = macArchName(arch);
    const preferred = `MultiPublish-macOS-${normalizeVersion(tag)}-${archName}.dmg`;
    const dmgAssets = assets.filter(
      (asset) => /\.dmg$/i.test(asset.name) && /^MultiPublish-macOS-/i.test(asset.name),
    );
    installer =
      dmgAssets.find((asset) => asset.name === preferred) ??
      dmgAssets.find((asset) =>
        asset.name.toLowerCase().endsWith(`-${archName}.dmg`),
      ) ??
      dmgAssets[0];
    if (!installer) {
      const zipAssets = assets.filter(
        (asset) => /\.zip$/i.test(asset.name) && /^MultiPublish-macOS-/i.test(asset.name),
      );
      installer =
        zipAssets.find((asset) =>
          asset.name.toLowerCase().endsWith(`-${archName}.zip`),
        ) ?? zipAssets[0];
    }
  } else {
    const exeAssets = assets.filter(
      (asset) =>
        /\.exe$/i.test(asset.name) && !/uninstaller/i.test(asset.name),
    );
    installer =
      exeAssets.find((asset) => /^MultiPublish-Setup-/i.test(asset.name)) ??
      exeAssets[0];
  }
  const latestVersion = normalizeVersion(tag);
  const htmlUrl =
    typeof record.html_url === "string" &&
    /^https?:\/\//i.test(record.html_url)
      ? record.html_url
      : "";
  const releaseUrl =
    htmlUrl ||
    `https://github.com/${UPDATE_REPO}/releases/tag/${encodeURIComponent(tag)}`;
  return {
    ok: true,
    currentVersion: normalizeVersion(currentVersion),
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    releaseUrl,
    downloadUrl: installer?.url,
    downloadSize: installer?.size || undefined,
    notes:
      typeof record.body === "string"
        ? record.body.trim().slice(0, 4000)
        : "",
    publishedAt:
      typeof record.published_at === "string"
        ? record.published_at
        : undefined,
    checkedAt: now.toISOString(),
  };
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

function htmlToPlainText(html: string): string {
  const decoded = decodeXmlEntities(html);
  const text = decoded
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<h[1-6]\b[^>]*>/gi, "\n\n## ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(
      /<\/(?:p|div|h[1-6]|li|ul|ol|pre|blockquote|tr|table)>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");
  return decodeXmlEntities(text)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findAlternateLink(entry: string): string {
  const links = entry.match(/<link\b[^>]*>/gi) ?? [];
  for (const link of links) {
    const rel = /\brel="([^"]*)"/i.exec(link)?.[1] ?? "";
    const href = /\bhref="([^"]*)"/i.exec(link)?.[1] ?? "";
    if (/^alternate$/i.test(rel) && href) return decodeXmlEntities(href);
  }
  return "";
}

function isPrereleaseTag(tag: string): boolean {
  return /^\d+(?:\.\d+){0,3}-/.test(tag.replace(/^v/i, ""));
}

/**
 * 解析 GitHub releases.atom 订阅。条目按发布时间倒序，跳过预发布，
 * 用 tag 拼出安装包下载地址（Windows 为 MultiPublish-Setup-<version>.exe，
 * macOS 为 MultiPublish-macOS-<version>-<arch>.dmg），并把 HTML 说明转为纯文本。
 */
export function parseReleaseFeed(
  xml: string,
  currentVersion: string,
  now: Date = new Date(),
  target: UpdateTarget = {},
): UpdateCheckSuccess {
  if (typeof xml !== "string" || !/<feed\b/i.test(xml))
    throw new Error("GitHub 返回的 Release 订阅格式无效");
  const entries = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map(
    (match) => {
      const body = match[1] ?? "";
      const title = decodeXmlEntities(
        /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? "",
      ).trim();
      const link = findAlternateLink(body);
      const linkTag = (() => {
        if (!link) return "";
        try {
          const match = new URL(link).pathname.match(/\/releases\/tag\/([^/]+)/);
          return match ? decodeURIComponent(match[1]) : "";
        } catch {
          return "";
        }
      })();
      return {
        tag: (linkTag || title).trim(),
        link,
        updated: (
          /<updated\b[^>]*>([\s\S]*?)<\/updated>/i.exec(body)?.[1] ?? ""
        ).trim(),
        content: /<content\b[^>]*>([\s\S]*?)<\/content>/i.exec(body)?.[1] ?? "",
      };
    },
  );
  const latest = entries.find(
    (entry) => entry.tag && !isPrereleaseTag(entry.tag),
  );
  if (!latest) throw new Error("仓库还没有发布正式版 Release");
  const latestVersion = normalizeVersion(latest.tag);
  if (!/^\d/.test(latestVersion))
    throw new Error("GitHub 返回的 Release 缺少有效版本号");
  const releaseUrl =
    /^https:\/\/github\.com\//i.test(latest.link)
      ? latest.link
      : `https://github.com/${UPDATE_REPO}/releases/tag/${encodeURIComponent(latest.tag)}`;
  const platform = target.platform ?? process.platform;
  const arch = target.arch ?? process.arch;
  const installerName =
    platform === "darwin"
      ? `MultiPublish-macOS-${latestVersion}-${macArchName(arch)}.dmg`
      : `MultiPublish-Setup-${latestVersion}.exe`;
  return {
    ok: true,
    currentVersion: normalizeVersion(currentVersion),
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    releaseUrl,
    downloadUrl:
      `https://github.com/${UPDATE_REPO}/releases/download/` +
      `${encodeURIComponent(latest.tag)}/${encodeURIComponent(installerName)}`,
    notes: htmlToPlainText(latest.content).slice(0, 4000),
    publishedAt: latest.updated || undefined,
    checkedAt: now.toISOString(),
  };
}
