import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { builtinPlatformIds } from "../shared/platforms.ts";
import {
  COMMON_KEYWORDS,
  PLATFORM_KEYWORDS,
  escapeRegExp,
  getDefaultKeywords,
  isKnownKeywordKey,
  keywordExactRegexSource,
  keywordKeysForPlatform,
  keywordRegexSource,
} from "../shared/keywords.ts";
import {
  clearKeywordOverrides,
  getKeywordExactRegex,
  getKeywordExactSource,
  getKeywordRegex,
  getKeywordSource,
  getKeywords,
  hasKeyword,
  hasKeywordIgnoreCase,
  setKeywordOverrides,
} from "./keywords.ts";
import { parsePluginConfig } from "./plugin-config.ts";
import {
  OVERSEAS_PRESET_PLUGINS,
  installPresetPlugins,
} from "./plugin-presets.ts";

test("默认关键词表覆盖所有内置平台且每组均为非空字符串数组", () => {
  for (const id of builtinPlatformIds) {
    const map = getDefaultKeywords(id);
    for (const key of Object.keys(COMMON_KEYWORDS))
      assert.ok(key in map, `${id} 缺少通用分组 ${key}`);
    for (const [key, words] of Object.entries(map)) {
      assert.ok(Array.isArray(words), `${id}.${key} 必须是数组`);
      assert.ok(words.length > 0, `${id}.${key} 不能为空`);
      assert.ok(
        words.every((word) => typeof word === "string" && word.length > 0),
        `${id}.${key} 每项必须是非空字符串`,
      );
    }
  }
  for (const [platform, extra] of Object.entries(PLATFORM_KEYWORDS)) {
    assert.ok(
      builtinPlatformIds.has(platform),
      `PLATFORM_KEYWORDS 含有未知平台 ${platform}`,
    );
    for (const key of Object.keys(extra))
      assert.ok(
        isKnownKeywordKey(platform, key),
        `${platform}.${key} 不在允许的分组集合内`,
      );
  }
  assert.ok(keywordKeysForPlatform("douyin").has("titleHints"));
});

test("小红书默认关键词包含海外站英文变体", () => {
  const xhs = getDefaultKeywords("xiaohongshu");
  assert.ok(xhs.publishButtons.includes("Publish"));
  assert.ok(xhs.verifyNotesEntries.some((word) => /note/i.test(word)));
  assert.ok(xhs.verifyEditEntries.includes("Edit"));
  assert.ok(xhs.originalWord.includes("Original"));
});

test("getDefaultKeywords 返回深拷贝，修改不影响默认表", () => {
  const first = getDefaultKeywords("douyin");
  first.titleHints.push("临时词");
  const second = getDefaultKeywords("douyin");
  assert.ok(!second.titleHints.includes("临时词"));
});

test("运行时覆盖优先于平台默认与通用默认，可整体替换并恢复默认", () => {
  clearKeywordOverrides();
  try {
    assert.deepEqual(getKeywords("douyin", "publishButtons"), ["发布"]);
    assert.deepEqual(getKeywords("douyin", "tagHints"), COMMON_KEYWORDS.tagHints);

    setKeywordOverrides("douyin", {
      publishButtons: ["立即发布", "发作品"],
      tagHints: ["话题"],
    });
    assert.deepEqual(getKeywords("douyin", "publishButtons"), [
      "立即发布",
      "发作品",
    ]);
    assert.equal(getKeywordSource("douyin", "publishButtons"), "立即发布|发作品");
    assert.deepEqual(getKeywords("douyin", "tagHints"), ["话题"]);
    // 未覆盖的分组继续回退默认
    assert.deepEqual(getKeywords("douyin", "titleHints"), ["标题", "作品名称"]);
    // 其他平台不受影响
    assert.deepEqual(getKeywords("kuaishou", "publishButtons"), COMMON_KEYWORDS.publishButtons);

    setKeywordOverrides("douyin", undefined);
    assert.deepEqual(getKeywords("douyin", "publishButtons"), ["发布"]);
    assert.deepEqual(getKeywords("douyin", "tagHints"), COMMON_KEYWORDS.tagHints);
  } finally {
    clearKeywordOverrides();
  }
});

test("关键词正则构造会转义元字符，精确匹配与包含判断符合预期", () => {
  assert.equal(escapeRegExp("a.b(c)+[d]?"), "a\\.b\\(c\\)\\+\\[d\\]\\?");
  assert.equal(
    keywordRegexSource(["发布", "A.I."]),
    "发布|A\\.I\\.",
  );
  assert.equal(
    keywordExactRegexSource(["发布", "立即投稿"]),
    "^(?:发布|立即投稿)$",
  );

  clearKeywordOverrides();
  try {
    setKeywordOverrides("xiaohongshu", {
      publishButtons: ["Publish", "Post (new)"],
    });
    assert.equal(getKeywordSource("xiaohongshu", "publishButtons"), "Publish|Post \\(new\\)");
    assert.equal(
      getKeywordExactSource("xiaohongshu", "publishButtons"),
      "^(?:Publish|Post \\(new\\))$",
    );
    assert.ok(getKeywordRegex("xiaohongshu", "publishButtons").test("Post (new)"));
    assert.ok(!getKeywordRegex("xiaohongshu", "publishButtons").test("Post new"));
    assert.ok(
      getKeywordExactRegex("xiaohongshu", "publishButtons").test("Publish"),
    );
    assert.ok(
      !getKeywordExactRegex("xiaohongshu", "publishButtons").test("Publish now"),
    );
    assert.ok(hasKeyword("xiaohongshu", "publishButtons", "点击 Publish 发布"));
    assert.ok(
      hasKeywordIgnoreCase("xiaohongshu", "publishButtons", "click publish"),
    );
    assert.ok(!hasKeyword("xiaohongshu", "publishButtons", "click publish"));
  } finally {
    clearKeywordOverrides();
  }
});

test("插件配置校验 keywords：内置平台允许合法覆盖，非法输入明确报错", () => {
  const builtinBase = (keywords: unknown) => ({
    id: "douyin",
    name: "抖音",
    color: "#000000",
    homeUrl: "https://creator.douyin.com/",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
    keywords,
  });
  const ok = parsePluginConfig(
    builtinBase({ publishButtons: [" 发布 ", "立即发布"], titleHints: ["标题"] }),
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.plugin.keywords?.publishButtons, ["发布", "立即发布"]);
    assert.deepEqual(ok.plugin.keywords?.titleHints, ["标题"]);
  }
  const invalid: Array<[unknown, RegExp]> = [
    ["not-object", /keywords 必须是对象/],
    [{ unknownKey: ["x"] }, /不支持的匹配分组：unknownKey/],
    [{ publishButtons: [] }, /必须是非空字符串数组/],
    [{ publishButtons: "发布" }, /必须是非空字符串数组/],
    [{ publishButtons: [123] }, /每一项必须是非空字符串/],
    [{ publishButtons: ["  "] }, /每一项必须是非空字符串/],
    [{ publishButtons: ["x".repeat(101)] }, /长度不能超过 100/],
    [{ publishButtons: Array.from({ length: 51 }, (_, i) => `w${i}`) }, /最多允许 50 个关键词/],
  ];
  for (const [keywords, pattern] of invalid) {
    const result = parsePluginConfig(builtinBase(keywords));
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(keywords)}`);
    if (!result.ok) assert.match(result.error, pattern);
  }

  const custom = parsePluginConfig({
    id: "custom-site",
    name: "自定义站点",
    color: "#123456",
    homeUrl: "https://example.com/",
    publishUrl: "https://example.com/upload",
    keywords: { titleHints: ["标题"] },
    publish: {
      steps: [{ action: "waitFor", selector: "input[type=file]" }],
    },
  });
  assert.equal(custom.ok, false);
  if (!custom.ok)
    assert.match(custom.error, /keywords 仅支持内置平台覆盖配置/);
});

test("海外平台预设插件均通过配置校验且 id/文件名唯一", () => {
  const ids = new Set<string>();
  for (const preset of OVERSEAS_PRESET_PLUGINS) {
    const result = parsePluginConfig(preset);
    assert.equal(
      result.ok,
      true,
      `${preset.id} 校验失败：${result.ok ? "" : result.error}`,
    );
    if (!result.ok) continue;
    assert.ok(!builtinPlatformIds.has(preset.id));
    assert.ok(!ids.has(preset.id), `预设 id 重复：${preset.id}`);
    ids.add(preset.id);
    assert.deepEqual(result.plugin.contentTypes, ["video"]);
    assert.ok(result.plugin.publish.steps.length > 0);
  }
  assert.deepEqual(
    [...ids].sort(),
    ["instagram-reels", "tiktok", "youtube-shorts"],
  );
});

test("installPresetPlugins 首次写入预设，已存在同 id 或同名文件不覆盖", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mp-presets-"));
  try {
    const first = await installPresetPlugins(dir);
    assert.deepEqual(
      first.sort(),
      ["instagram-reels.json", "tiktok.json", "youtube-shorts.json"],
    );
    const tiktokFile = path.join(dir, "tiktok.json");
    const original = await fs.readFile(tiktokFile, "utf8");
    assert.equal(JSON.parse(original).id, "tiktok");

    // 用户修改已有预设后，再次安装不能覆盖
    const modified = original.replace('"TikTok"', '"我改过的 TikTok"');
    await fs.writeFile(tiktokFile, modified, "utf8");
    // 删掉另一个预设，验证只补写缺失项
    await fs.unlink(path.join(dir, "youtube-shorts.json"));
    // 同 id 但不同文件名已存在时也不重复写入
    const instagramOriginal = await fs.readFile(
      path.join(dir, "instagram-reels.json"),
      "utf8",
    );
    await fs.unlink(path.join(dir, "instagram-reels.json"));
    await fs.writeFile(path.join(dir, "my-reels.json"), instagramOriginal, "utf8");

    const second = await installPresetPlugins(dir);
    assert.deepEqual(second, ["youtube-shorts.json"]);
    assert.equal(await fs.readFile(tiktokFile, "utf8"), modified);
    const files = (await fs.readdir(dir)).sort();
    assert.deepEqual(files, [
      "my-reels.json",
      "tiktok.json",
      "youtube-shorts.json",
    ]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});