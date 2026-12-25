import assert from "node:assert/strict";
import test from "node:test";
import {
  compareVersions,
  normalizeVersion,
  parseReleaseFeed,
  parseReleasePayload,
  UPDATE_API_URL,
  UPDATE_FEED_URL,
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
    { platform: "win32", arch: "x64" },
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
    UPDATE_FEED_URL,
    "https://github.com/dawn-zeta/MultiPublish/releases.atom",
  );
  assert.equal(
    UPDATE_API_URL,
    "https://api.github.com/repos/dawn-zeta/MultiPublish/releases/latest",
  );
});

const releaseFeed = (body: string, tag = "v0.2.0") => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from MultiPublish</title>
  <entry>
    <id>tag:github.com,2008:Repository/1505481266/${tag}</id>
    <updated>2026-12-21T14:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/dawn-zeta/MultiPublish/releases/tag/${tag}"/>
    <title>${tag}</title>
    <content type="html">${body}</content>
  </entry>
</feed>`;

test("parses Atom feed release into update result", () => {
  const result = parseReleaseFeed(
    releaseFeed(
      "&lt;h1&gt;MultiPublish v0.2.0&lt;/h1&gt;\n" +
        "&lt;h2&gt;新增&lt;/h2&gt;\n" +
        "&lt;ul&gt;&lt;li&gt;检查更新改用 Atom 订阅&lt;/li&gt;&lt;li&gt;修复 403 &amp;amp; 限流&lt;/li&gt;&lt;/ul&gt;",
    ),
    "0.1.67",
    new Date("2026-12-21T13:00:00Z"),
    { platform: "win32", arch: "x64" },
  );
  assert.equal(result.ok, true);
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, "0.2.0");
  assert.equal(
    result.releaseUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/tag/v0.2.0",
  );
  assert.equal(
    result.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.exe",
  );
  assert.match(result.notes, /MultiPublish v0\.2\.0/);
  assert.match(result.notes, /- 检查更新改用 Atom 订阅/);
  assert.match(result.notes, /修复 403 & 限流/);
  assert.doesNotMatch(result.notes, /<[a-z]/i);
  assert.equal(result.publishedAt, "2026-12-21T14:00:00Z");
  assert.equal(result.checkedAt, "2026-12-21T13:00:00.000Z");
});

test("Atom feed skips prereleases and handles up-to-date versions", () => {
  const feed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <link rel="alternate" type="text/html" href="https://github.com/dawn-zeta/MultiPublish/releases/tag/v0.2.1-beta.1"/>
    <title>v0.2.1-beta.1</title>
    <content type="html">beta</content>
  </entry>
  <entry>
    <link rel="alternate" type="text/html" href="https://github.com/dawn-zeta/MultiPublish/releases/tag/v0.2.0"/>
    <title>v0.2.0</title>
    <content type="html">stable</content>
  </entry>
</feed>`;
  const result = parseReleaseFeed(feed, "0.2.0");
  assert.equal(result.latestVersion, "0.2.0");
  assert.equal(result.hasUpdate, false);
});

test("Atom feed rejects invalid or empty feeds", () => {
  assert.throws(() => parseReleaseFeed("", "0.1.67"), /格式无效/);
  assert.throws(() => parseReleaseFeed("<html></html>", "0.1.67"), /格式无效/);
  assert.throws(
    () =>
      parseReleaseFeed(
        `<feed xmlns="http://www.w3.org/2005/Atom"></feed>`,
        "0.1.67",
      ),
    /还没有发布/,
  );
});

test("macOS payload picks the dmg matching the current architecture", () => {
  const macAssets = [
    {
      name: "MultiPublish-Setup-0.2.0.exe",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-Setup-0.2.0.exe",
      size: 119012232,
    },
    {
      name: "MultiPublish-macOS-0.2.0-arm64.dmg.blockmap",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.dmg.blockmap",
      size: 100,
    },
    {
      name: "MultiPublish-macOS-0.2.0-x64.dmg",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-x64.dmg",
      size: 111000000,
    },
    {
      name: "MultiPublish-macOS-0.2.0-arm64.dmg",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.dmg",
      size: 108000000,
    },
    {
      name: "MultiPublish-macOS-0.2.0-arm64.zip",
      browser_download_url:
        "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.zip",
      size: 107000000,
    },
  ];
  const now = new Date("2026-12-21T13:00:00Z");
  const arm = parseReleasePayload(release({ assets: macAssets }), "0.1.68", now, {
    platform: "darwin",
    arch: "arm64",
  });
  assert.equal(
    arm.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.dmg",
  );
  assert.equal(arm.downloadSize, 108000000);
  const x64 = parseReleasePayload(release({ assets: macAssets }), "0.1.68", now, {
    platform: "darwin",
    arch: "x64",
  });
  assert.equal(
    x64.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-x64.dmg",
  );
  assert.equal(x64.downloadSize, 111000000);
});

test("macOS payload falls back to zip when no dmg exists", () => {
  const result = parseReleasePayload(
    release({
      assets: [
        {
          name: "MultiPublish-macOS-0.2.0-x64.zip",
          browser_download_url:
            "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-x64.zip",
          size: 106000000,
        },
        {
          name: "MultiPublish-macOS-0.2.0-arm64.zip",
          browser_download_url:
            "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.zip",
          size: 105000000,
        },
      ],
    }),
    "0.1.68",
    new Date("2026-12-21T13:00:00Z"),
    { platform: "darwin", arch: "arm64" },
  );
  assert.match(result.downloadUrl ?? "", /arm64\.zip$/);
  assert.equal(result.downloadSize, 105000000);
});

test("macOS Atom feed points at the dmg matching the current architecture", () => {
  const now = new Date("2026-12-21T13:00:00Z");
  const arm64 = parseReleaseFeed(releaseFeed("notes"), "0.1.68", now, {
    platform: "darwin",
    arch: "arm64",
  });
  assert.equal(
    arm64.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-arm64.dmg",
  );
  const x64 = parseReleaseFeed(releaseFeed("notes"), "0.1.68", now, {
    platform: "darwin",
    arch: "x64",
  });
  assert.equal(
    x64.downloadUrl,
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.2.0/MultiPublish-macOS-0.2.0-x64.dmg",
  );
});
