import assert from "node:assert/strict";
import test from "node:test";
import {
  isIndexEntryCompatibleWithEngine,
  isSafePluginFileName,
  parsePluginIndex,
  parsePluginReleaseFeed,
  pluginUpdateAssetUrl,
  pluginUpdateFeedUrl,
  PLUGIN_UPDATE_REPO,
  sha256Hex,
} from "./plugin-update.ts";

const REPO = "dawn-zeta/MultiPublish-Plugins";
const BASE = `https://github.com/${REPO}/releases/download/plugins-2026.12.23/`;

const feed = (entries: Array<{ tag: string; link?: string; title?: string }>) =>
  `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries
    .map(
      (entry) =>
        `<entry><title>${entry.title ?? entry.tag}</title><link rel="alternate" href="${
          entry.link ??
          `https://github.com/${REPO}/releases/tag/${encodeURIComponent(entry.tag)}`
        }"/><updated>2026-12-23T08:00:00Z</updated></entry>`,
    )
    .join("")}</feed>`;

const entry = (overrides: Record<string, unknown> = {}) => ({
  id: "example-video",
  version: "2026.12.23.1",
  file: "example-video.json",
  sha256: "a".repeat(64),
  engine: "^2.0.0",
  ...overrides,
});

const index = (plugins: unknown[], extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  generatedAt: "2026-12-23T08:00:00Z",
  plugins,
  ...extra,
});

test("builds plugin feed and asset urls from the plugin repository", () => {
  assert.equal(PLUGIN_UPDATE_REPO, "dawn-zeta/MultiPublish-Plugins");
  assert.equal(
    pluginUpdateFeedUrl(),
    `https://github.com/${REPO}/releases.atom`,
  );
  assert.equal(
    pluginUpdateFeedUrl("some/plugins"),
    "https://github.com/some/plugins/releases.atom",
  );
  assert.equal(
    pluginUpdateAssetUrl(BASE, "example-video.json"),
    BASE + "example-video.json",
  );
  assert.equal(
    pluginUpdateAssetUrl(BASE, "a b#c.json"),
    BASE + "a%20b%23c.json",
  );
});

test("computes sha256 hex over UTF-8 text", () => {
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(sha256Hex("插件"), sha256Hex("插件"));
  assert.notEqual(sha256Hex("插件"), sha256Hex("插件 "));
});

test("parses the newest stable plugins-* release from the atom feed", () => {
  const parsed = parsePluginReleaseFeed(
    feed([
      { tag: "v0.2.0" },
      { tag: "plugins-2026.12.24-beta" },
      { tag: "plugins-2026.12.23" },
      { tag: "plugins-2026.12.22" },
    ]),
  );
  assert.equal(parsed.tag, "plugins-2026.12.23");
  assert.equal(parsed.assetsBaseUrl, BASE);
  assert.equal(
    parsed.releaseUrl,
    `https://github.com/${REPO}/releases/tag/plugins-2026.12.23`,
  );
  assert.equal(parsed.publishedAt, "2026-12-23T08:00:00Z");
});

test("falls back to the entry title when the link has no tag path", () => {
  const parsed = parsePluginReleaseFeed(
    `<feed><entry><title><![CDATA[plugins-2026.12.25]]></title><link rel="alternate" href="https://github.com/${REPO}/releases"/><updated>2026-12-25T00:00:00Z</updated></entry></feed>`,
  );
  assert.equal(parsed.tag, "plugins-2026.12.25");
  assert.equal(
    parsed.assetsBaseUrl,
    `https://github.com/${REPO}/releases/download/plugins-2026.12.25/`,
  );
  assert.equal(
    parsed.releaseUrl,
    `https://github.com/${REPO}/releases/tag/plugins-2026.12.25`,
  );
});

test("rejects feeds without a stable plugin release or invalid xml", () => {
  assert.throws(() => parsePluginReleaseFeed("<html></html>"), /订阅格式无效/);
  assert.throws(
    () =>
      parsePluginReleaseFeed(
        feed([{ tag: "v0.2.0" }, { tag: "plugins-2026.12.24-rc1" }]),
      ),
    /plugins-/,
  );
  assert.throws(() => parsePluginReleaseFeed("<feed></feed>"), /plugins-/);
});

test("parses a valid plugin index and normalizes sha256", () => {
  const result = parsePluginIndex(
    JSON.stringify(
      index([
        entry({ sha256: "A".repeat(64) }),
        entry({
          id: "example-images",
          file: "example-images.json",
          version: "1.0.0",
          engine: "^2.0.0",
          notes: " 修复选择器  ",
        }),
      ]),
    ),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.index.generatedAt, "2026-12-23T08:00:00Z");
  assert.equal(result.index.plugins.length, 2);
  assert.equal(result.index.plugins[0].sha256, "a".repeat(64));
  assert.equal(result.index.plugins[1].notes, "修复选择器");
  assert.equal("notes" in result.index.plugins[0], false);
  assert.equal(
    isIndexEntryCompatibleWithEngine(result.index.plugins[0], "2.1.0"),
    true,
  );
  assert.equal(
    isIndexEntryCompatibleWithEngine(result.index.plugins[0], "1.9.0"),
    false,
  );
});

test("allows builtin platform ids in plugin index", () => {
  const result = parsePluginIndex(
    JSON.stringify(index([entry({ id: "douyin", file: "douyin.json" })])),
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.index.plugins[0].id, "douyin");
});

test("validates plugin index strictly", () => {
  const fail = (text: string, pattern: RegExp) => {
    const result = parsePluginIndex(text);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
  };
  fail("", /为空/);
  fail("{", /JSON 解析失败/);
  fail("[]", /必须是 JSON 对象/);
  fail(JSON.stringify(index([entry()], { extra: true })), /未知字段/);
  fail(JSON.stringify(index([entry()], { schemaVersion: 2 })), /schemaVersion/);
  fail(
    JSON.stringify(index([entry()], { generatedAt: "not-a-date" })),
    /generatedAt/,
  );
  fail(JSON.stringify({ schemaVersion: 1, plugins: {} }), /plugins 必须是数组/);
  fail(JSON.stringify(index([entry({ unknown: 1 })])), /未知字段/);
  fail(JSON.stringify(index([entry({ id: "BadId" })])), /\.id/);
  fail(
    JSON.stringify(index([entry(), entry({ file: "other.json" })])),
    /重复/,
  );
  fail(
    JSON.stringify(index([entry(), entry({ id: "other", file: "EXAMPLE-VIDEO.json" })])),
    /重复/,
  );
  fail(JSON.stringify(index([entry({ file: "../evil.json" })])), /\.file/);
  fail(JSON.stringify(index([entry({ file: "evil.txt" })])), /\.file/);
  fail(JSON.stringify(index([entry({ file: ".hidden.json" })])), /\.file/);
  fail(JSON.stringify(index([entry({ sha256: "xyz" })])), /sha256/);
  fail(JSON.stringify(index([entry({ engine: "latest" })])), /engine/);
  fail(JSON.stringify(index([entry({ version: "" })])), /version/);
  fail(JSON.stringify(index([entry({ notes: "x".repeat(1001) })])), /notes/);
  fail(JSON.stringify(index([entry({ notes: 5 })])), /notes/);
});

test("checks safe plugin file names", () => {
  assert.equal(isSafePluginFileName("example-video.json"), true);
  assert.equal(isSafePluginFileName("Example.JSON"), true);
  assert.equal(isSafePluginFileName("a.json"), true);
  assert.equal(isSafePluginFileName("a.json "), false);
  assert.equal(isSafePluginFileName(" a.json"), false);
  assert.equal(isSafePluginFileName(".json"), false);
  assert.equal(isSafePluginFileName("secret.json.bak"), false);
  assert.equal(isSafePluginFileName("dir/example.json"), false);
  assert.equal(isSafePluginFileName("dir\\example.json"), false);
  assert.equal(isSafePluginFileName("bad:name.json"), false);
  assert.equal(isSafePluginFileName("x".repeat(96) + ".json"), false);
  assert.equal(isSafePluginFileName(123 as unknown as string), false);
});
