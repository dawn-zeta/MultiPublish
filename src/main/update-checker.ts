import type { UpdateCheckSuccess } from "../shared/types.ts";

/** 检查更新读取的 GitHub 仓库（发布 Release 的仓库） */
export const UPDATE_REPO = "dawn-zeta/MultiPublish";
export const UPDATE_API_URL =
  "https://api.github.com/repos/" + UPDATE_REPO + "/releases/latest";

export interface UpdateAssetInfo {
  name: string;
  url: string;
  size: number;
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
 * 解析 GitHub releases/latest 响应。只信任 https 下载地址与
 * MultiPublish-Setup-*.exe 安装包资产；tag_name 缺失等异常数据直接抛错。
 */
export function parseReleasePayload(
  payload: unknown,
  currentVersion: string,
  now: Date = new Date(),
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
  const exeAssets = assets.filter(
    (asset) =>
      /\.exe$/i.test(asset.name) && !/uninstaller/i.test(asset.name),
  );
  const installer =
    exeAssets.find((asset) => /^MultiPublish-Setup-/i.test(asset.name)) ??
    exeAssets[0];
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
