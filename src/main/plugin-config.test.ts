import assert from "node:assert/strict";
import test from "node:test";
import {
  hasCustomLoginConfig,
  parsePluginConfig,
  parsePluginText,
  renderTemplate,
} from "./plugin-config.ts";
import { BUILTIN_PLUGIN_PRESETS } from "./builtin-plugin-presets.ts";
import type { PublishDraft } from "../shared/types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const basePlugin = (): any => ({ // 测试里允许构造任意非法配置
  id: "example-video",
  name: "示例视频站",
  color: "#3366ff",
  homeUrl: "https://creator.example.com/",
  publishUrl: "https://creator.example.com/upload",
  version: "1.0.0",
  author: "tester",
  contentTypes: ["video"],
  declareOriginal: false,
  login: {
    hosts: ["creator.example.com"],
    loginSelectors: ["[class*=login]"],
    nameSelectors: [".nickname"],
  },
  publish: {
    steps: [
      { action: "waitFor", selector: "input[type=file]", timeout: 30000 },
      { action: "upload", file: "video", selector: "input[type=file]" },
      { action: "fill", placeholder: "标题", text: "{{title}}" },
      { action: "fill", label: "简介", target: "textarea", text: "{{description}} {{topics}}" },
      { action: "click", text: "发布", waitAfter: 1200 },
      { action: "assertText", text: "发布成功" },
    ],
    verify: {
      url: "https://creator.example.com/manage",
      inputSelector: "input[placeholder*=搜索]",
      buttonText: "搜索",
      timeout: 60000,
      interval: 3000,
      titleTrimLength: 30,
    },
    timeouts: { default: 10000, upload: 30000, verify: 60000 },
  },
});

test("accepts a complete valid plugin manifest", () => {
  const result = parsePluginConfig(basePlugin());
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.plugin.id, "example-video");
  assert.deepEqual(result.plugin.contentTypes, ["video"]);
  assert.equal(result.plugin.declareOriginal, undefined);
  assert.equal(result.plugin.publish.steps.length, 6);
  assert.equal(result.plugin.publish.verify?.titleTrimLength, 30);
});

test("defaults contentTypes to video and apply timeouts defaults", () => {
  const raw = basePlugin();
  delete (raw as Record<string, unknown>).contentTypes;
  (raw.publish as Record<string, unknown>).timeouts = undefined;
  const result = parsePluginConfig(raw);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.plugin.contentTypes, ["video"]);
  assert.deepEqual(result.plugin.publish.timeouts, {});
});

test("accepts builtin platform ids as builtin override configs", () => {
  for (const id of ["douyin", "kuaishou", "xiaohongshu", "toutiao", "weixin", "bilibili", "qqmedia"]) {
    const raw = { ...basePlugin(), id };
    const result = parsePluginConfig(raw);
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.plugin.id, id);
  }
});

test("builtin override may omit publish or leave steps empty, custom plugins may not", () => {
  const metaOnly = {
    id: "douyin",
    name: "抖音自定义",
    color: "#111827",
    homeUrl: "https://creator.douyin.com/",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
    publish: { steps: [] },
  };
  const metaResult = parsePluginConfig(metaOnly);
  assert.equal(metaResult.ok, true);
  if (metaResult.ok) {
    assert.equal(metaResult.plugin.publish.steps.length, 0);
    assert.equal(metaResult.plugin.declareOriginal, undefined);
  }
  const noPublish: Record<string, unknown> = { ...metaOnly };
  delete noPublish.publish;
  assert.equal(parsePluginConfig(noPublish).ok, true);
  const badSteps = { ...metaOnly, publish: { steps: "x" } };
  const badStepsResult = parsePluginConfig(badSteps);
  assert.equal(badStepsResult.ok, false);
  if (!badStepsResult.ok) assert.match(badStepsResult.error, /publish\.steps 必须是数组/);

  const customEmpty = { ...basePlugin(), id: "my-custom", publish: { steps: [] } };
  const customResult = parsePluginConfig(customEmpty);
  assert.equal(customResult.ok, false);
  if (!customResult.ok) assert.match(customResult.error, /publish\.steps 必须是非空数组/);
  const customNoPublish: Record<string, unknown> = { ...basePlugin(), id: "my-custom" };
  delete customNoPublish.publish;
  const customNo = parsePluginConfig(customNoPublish);
  assert.equal(customNo.ok, false);
  if (!customNo.ok) assert.match(customNo.error, /缺少 publish 配置对象/);
});

test("parsePluginText 支持内置平台 v2 基础清单（空 steps 与 keywords）", () => {
  for (const preset of BUILTIN_PLUGIN_PRESETS) {
    const result = parsePluginText(JSON.stringify(preset));
    assert.equal(
      result.ok,
      true,
      `${preset.id} 基础清单校验失败：${result.ok ? "" : result.error}`,
    );
    if (!result.ok) continue;
    const plugin = result.plugin;
    assert.equal(plugin.schemaVersion, 2);
    assert.equal(plugin.engine, preset.engine);
    assert.equal(plugin.manifestV2?.id, preset.id);
    assert.deepEqual(plugin.manifestV2?.publish.steps, []);
    assert.deepEqual(plugin.publish.steps, []);
    assert.deepEqual(plugin.keywords, preset.keywords);
    assert.notEqual(plugin.keywords, preset.keywords);
    assert.equal(
      plugin.publish.verify?.url,
      preset.publish.verify?.url,
    );
    assert.equal(
      plugin.publish.verify?.titleTrimLength,
      preset.publish.verify?.titleTrimLength,
    );
  }
  const withSteps = structuredClone(BUILTIN_PLUGIN_PRESETS[0]);
  withSteps.version = "2.1.0";
  withSteps.publish.steps = [
    { action: "wait", ms: 10 },
    {
      id: "submit",
      action: "click",
      phase: "submit",
      selector: "button.publish",
    },
  ];
  const parsed = parsePluginText(JSON.stringify(withSteps));
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.plugin.schemaVersion, 2);
    assert.equal(parsed.plugin.manifestV2?.publish.steps.length, 2);
    assert.equal(parsed.plugin.publish.steps.length, 0);
  }
  const customKeywords = parsePluginText(
    JSON.stringify({ ...withSteps, id: "my-custom" }),
  );
  assert.equal(customKeywords.ok, false);
  if (!customKeywords.ok)
    assert.match(customKeywords.error, /插件清单含有未知字段：keywords/);
});

test("hasCustomLoginConfig detects configured login fields", () => {
  assert.equal(hasCustomLoginConfig(undefined), false);
  assert.equal(hasCustomLoginConfig({}), false);
  assert.equal(hasCustomLoginConfig({ hosts: [] }), false);
  assert.equal(hasCustomLoginConfig({ hosts: ["creator.example.com"] }), true);
  assert.equal(hasCustomLoginConfig({ loggedOutPathPattern: "^/x" }), true);
  assert.equal(hasCustomLoginConfig({ nameSelectors: [".nickname"] }), true);
});

test("rejects invalid ids, names, colors and urls", () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...basePlugin(), id: "A-bad" }, /id 必须是/],
    [{ ...basePlugin(), id: "x" }, /id 必须是/],
    [{ ...basePlugin(), id: "a".repeat(41) }, /id 必须是/],
    [{ ...basePlugin(), name: "" }, /name 必须是/],
    [{ ...basePlugin(), color: "red" }, /color 必须是/],
    [{ ...basePlugin(), homeUrl: "ftp://example.com" }, /homeUrl 必须是以/],
    [{ ...basePlugin(), publishUrl: "not a url" }, /publishUrl 必须是以/],
    [{ ...basePlugin(), contentTypes: ["audio"] }, /contentTypes 只能包含/],
    [{ ...basePlugin(), declareOriginal: "yes" }, /declareOriginal 必须是布尔值/],
  ];
  for (const [raw, pattern] of cases) {
    const result = parsePluginConfig(raw);
    assert.equal(result.ok, false);
    if (result.ok) continue;
    assert.match(result.error, pattern);
  }
});

test("rejects steps with unknown actions, missing fields or unknown keys", () => {
  const stepCases: Array<[unknown, RegExp]> = [
    [{ action: "scroll" }, /不支持的 action/],
    [{ action: "waitFor" }, /需要 selector 或 text/],
    [{ action: "wait", ms: -1 }, /需要非负数字 ms/],
    [{ action: "waitUrl", pattern: "[" }, undefined as unknown as RegExp],
    [{ action: "goto", url: "file:///c:/x" }, /必须是以 http/],
    [{ action: "upload", file: "audio" }, /file 只能是/],
    [{ action: "upload", file: "video", accept: "pdf" }, /accept 只能是/],
    [{ action: "fill", text: "x" }, /需要 selector、placeholder 或 label/],
    [{ action: "fill", selector: "input", text: 1 }, /需要字符串 text/],
    [{ action: "fill", selector: "input", text: "x", target: "div" }, /target 只能是/],
    [{ action: "click" }, /需要 selector 或 text/],
    [{ action: "click", text: "发布", bogus: true }, /含有未知字段：bogus/],
    [{ action: "check" }, /需要 selector 或 text/],
    [{ action: "assertText" }, /需要 text/],
    [{ action: "evaluate" }, /需要 script/],
    [{ action: "waitFor", selector: "x", extra: 1 }, /含有未知字段：extra/],
  ];
  for (const [step, pattern] of stepCases) {
    const raw = basePlugin();
    raw.publish = { steps: [step as never] };
    const result = parsePluginConfig(raw);
    if (!pattern) {
      // waitUrl 的 pattern 是正则字符串，配置校验阶段不编译，应通过
      assert.equal(result.ok, true);
      continue;
    }
    assert.equal(result.ok, false, `期望拒绝：${JSON.stringify(step)}`);
    if (result.ok) continue;
    assert.match(result.error, pattern);
  }
});

test("validates login regex and verify/timeouts schema", () => {
  const badLogin = basePlugin();
  badLogin.login = { ...badLogin.login, loggedOutPathPattern: "(" };
  const loginResult = parsePluginConfig(badLogin);
  assert.equal(loginResult.ok, false);
  if (!loginResult.ok) assert.match(loginResult.error, /not|不是合法的正则表达式/);

  const badTrim = basePlugin();
  badTrim.publish = { ...badTrim.publish, verify: { ...badTrim.publish.verify, titleTrimLength: 0 } };
  const trimResult = parsePluginConfig(badTrim);
  assert.equal(trimResult.ok, false);
  if (!trimResult.ok) assert.match(trimResult.error, /titleTrimLength/);

  const badTimeout = basePlugin();
  badTimeout.publish = { ...badTimeout.publish, timeouts: { default: -5 } };
  const timeoutResult = parsePluginConfig(badTimeout);
  assert.equal(timeoutResult.ok, false);
  if (!timeoutResult.ok) assert.match(timeoutResult.error, /timeouts\.default/);
});

test("renderTemplate replaces title, description and hashed topics", () => {
  const draft = {
    id: "d1",
    type: "video",
    title: "我的标题",
    description: "这是简介",
    topics: ["旅行", "#日常", "  "],
    mediaPaths: [],
    accountIds: [],
    createdAt: new Date().toISOString(),
  } as PublishDraft;
  assert.equal(
    renderTemplate("{{title}} | {{description}} | {{topics}}", draft),
    "我的标题 | 这是简介 | #旅行 #日常",
  );
  assert.equal(renderTemplate("{{unknown}}", draft), "{{unknown}}");
});
