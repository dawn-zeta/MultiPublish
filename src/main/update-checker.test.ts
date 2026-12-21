import assert from "node:assert/strict";
import test from "node:test";
import {
  compareVersions,
  normalizeVersion,
  parseReleasePayload,
  UPDATE_API_URL,
  UPDATE_REPO,
} from "./update-checker.ts";

const release = (overrides: Record<string, unknown> = {}) => ({
  tag_name: "v0.2.0",
  html_url: "https://github.com/dawn-zeta/MultiPublish/releases/tag/v0.2.0",
  body: "## 更新内容\n- 新增检查更新",
  published_at: "2026-12-21T12:00:00Z",
  draft: false,
  assets: [
    {
      name: "MultiPublish-Setup-0.2.0.exe.blockmap",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.exe.blockmap",
      size: 125000,
    },
    {
      name: "MultiPublish-Setup-0.2.0.__uninstaller.exe",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.__uninstaller.exe",
      size: 1000,
    },
    {
      name: "MultiPublish-Setup-0.2.0.exe",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.exe",
      size: 119012232,
    },
    {
      name: "latest.yml",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/latest.yml",
      size: 300,
    },
  ],
  ...overrides,
});

test("normalizes and compares dotted versions numerically", () => {
  assert.equal(normalizeVersion("v0.1.67"), "0.1.67");
  assert.equal(normalizeVersion(" V1.2.3-beta.1 "), "1.2.3");
  assert.equal(compareVersions("0.1.67", "0.1.66"), 1);
  assert.equal(compareVersions("0.1.9", "0.1.10"), -1);
  assert.equal(compareVersions("v0.1.67", "0.1.67"), 0);
  assert.equal(compareVersions("0.2", "0.2.0"), 0);
  assert.equal(compareVersions("1.0.0", "0.99.99"), 1);
});

test("reports update available and picks the setup installer asset", () => {
  const result = parseReleasePayload(
    release(),
    "0.1.67",
    new Date("2026-12-21T13:00:00Z"),
  );
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, "0.2.0");
  assert.equal(result.currentVersion, "0.1.67");
  assert.equal(
    result.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.exe",
  );
  assert.equal(result.downloadSize, 119012232);
  assert.match(result.notes, /新增检查更新/);
  assert.equal(result.checkedAt, "2026-12-21T13:00:00.000Z");
});

test("reports up to date when current equals or is newer than latest", () => {
  assert.equal(parseReleasePayload(release(), "0.2.0").hasUpdate, false);
  assert.equal(parseReleasePayload(release(), "0.2.1").hasUpdate, false);
  const older = parseReleasePayload(release({ tag_name: "v0.1.60" }), "0.1.67");
  assert.equal(older.hasUpdate, false);
  assert.equal(older.latestVersion, "0.1.60");
});

test("tolerates missing assets and falls back to tag url", () => {
  const result = parseReleasePayload(
    release({ assets: [], html_url: undefined, tag_name: "0.2.0" }),
    "0.1.67",
  );
  assert.equal(result.hasUpdate, true);
  assert.equal(result.downloadUrl, undefined);
  assert.equal(result.downloadSize, undefined);
  assert.equal(
    result.releaseUrl,
    `https://github.com/${UPDATE_REPO}/releases/tag/0.2.0`,
  );
});

test("rejects invalid payloads and ignores non-https download links", () => {
  assert.throws(() => parseReleasePayload(null, "0.1.67"), /格式无效/);
  assert.throws(() => parseReleasePayload([], "0.1.67"), /格式无效/);
  assert.throws(() => parseReleasePayload({}, "0.1.67"), /缺少 tag_name/);
  assert.throws(
    () => parseReleasePayload(release({ draft: true }), "0.1.67"),
    /草稿/,
  );
  const insecure = parseReleasePayload(
    release({
      assets: [
        {
          name: "MultiPublish-Setup-0.2.0.exe",
          browser_download_url: "http://example.com/setup.exe",
          size: 10,
        },
      ],
    }),
    "0.1.67",
  );
  assert.equal(insecure.downloadUrl, undefined);
});

test("update feed points at the fork repository latest release", () => {
  assert.equal(UPDATE_REPO, "dawn-zeta/MultiPublish");
  assert.equal(
    UPDATE_API_URL,
    "https://api.github.com/repos/dawn-zeta/MultiPublish/releases/latest",
  );
});
