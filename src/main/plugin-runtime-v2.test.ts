import assert from "node:assert/strict";
import test from "node:test";
import type { PublishDraft } from "../shared/types.ts";
import type { PluginCondition } from "./plugin-schema.ts";
import {
  buildTemplateContext,
  evaluateCondition,
  formatDateTimeForInput,
  renderTemplateV2,
  resolveContextPath,
  resolveKeyDefinition,
  responseMatches,
  stringifyTemplateValue,
  type ConditionEnv,
  type TrackedResponse,
} from "./plugin-runtime-v2.ts";

const makeDraft = (overrides: Partial<PublishDraft> = {}): PublishDraft => ({
  id: "draft-1",
  type: "video",
  title: "周末旅行",
  description: "记录一次旅行",
  topics: ["旅行", "#美食", "  "],
  mediaPaths: ["C:/media/video.mp4"],
  coverPath: "C:/media/cover.jpg",
  accountIds: ["acc-1"],
  declareOriginal: true,
  scheduledAt: "2026-12-24T09:30:00",
  createdAt: "2026-12-23T00:00:00Z",
  ...overrides,
});

test("builds template context from draft fields", () => {
  const ctx = buildTemplateContext(makeDraft(), {
    saved: { id: "abc", nested: { ok: true } },
  });
  assert.equal(ctx.draft.id, "draft-1");
  assert.equal(ctx.draft.type, "video");
  assert.equal(ctx.draft.topicsText, "#旅行 #美食");
  assert.deepEqual(ctx.draft.topics, ["旅行", "#美食", "  "]);
  assert.deepEqual(ctx.draft.mediaPaths, ["C:/media/video.mp4"]);
  assert.equal(ctx.draft.videoPath, "C:/media/video.mp4");
  assert.deepEqual(ctx.draft.imagePaths, []);
  assert.equal(ctx.draft.coverPath, "C:/media/cover.jpg");
  assert.deepEqual(ctx.draft.accountIds, ["acc-1"]);
  assert.equal(ctx.draft.declareOriginal, true);
  assert.equal(ctx.draft.scheduledDate, "2026-12-24");
  assert.equal(ctx.draft.scheduledTime, "09:30");

  const imageCtx = buildTemplateContext(
    makeDraft({
      type: "image_text",
      mediaPaths: ["a.jpg", "b.jpg"],
      declareOriginal: undefined,
      scheduledAt: undefined,
    }),
  );
  assert.deepEqual(imageCtx.draft.imagePaths, ["a.jpg", "b.jpg"]);
  assert.equal(imageCtx.draft.declareOriginal, false);
  assert.equal(imageCtx.draft.scheduledDate, "");
  assert.equal(imageCtx.draft.scheduledTime, "");
  assert.equal(imageCtx.draft.coverPath, "C:/media/cover.jpg");
});

test("resolves context paths and stringifies values", () => {
  const ctx = buildTemplateContext(makeDraft(), {
    saved: { id: "abc", list: [1, 2] },
  });
  assert.equal(resolveContextPath(ctx, "vars.saved.id"), "abc");
  assert.deepEqual(resolveContextPath(ctx, "vars.saved.list"), [1, 2]);
  assert.equal(resolveContextPath(ctx, "draft.title"), "周末旅行");
  assert.equal(resolveContextPath(ctx, "vars.missing.deep"), undefined);
  assert.equal(resolveContextPath(ctx, "other.x"), undefined);
  assert.equal(resolveContextPath(ctx, "draft.title.x"), undefined);

  assert.equal(stringifyTemplateValue(null), "");
  assert.equal(stringifyTemplateValue(undefined), "");
  assert.equal(stringifyTemplateValue("文本"), "文本");
  assert.equal(stringifyTemplateValue(5), "5");
  assert.equal(stringifyTemplateValue(false), "false");
  assert.equal(stringifyTemplateValue(["a", "b"]), "a, b");
  assert.equal(stringifyTemplateValue({ a: 1 }), '{"a":1}');
});

test("renders v2 templates with draft, vars and legacy placeholders", () => {
  const ctx = buildTemplateContext(makeDraft(), {
    saved: { id: "abc" },
  });
  assert.equal(
    renderTemplateV2(
      "标题：{{ draft.title }}；话题：{{draft.topicsText}}；视频：{{ draft.videoPath }}；ID：{{vars.saved.id}}；缺失：{{draft.missing}}",
      ctx,
    ),
    "标题：周末旅行；话题：#旅行 #美食；视频：C:/media/video.mp4；ID：abc；缺失：",
  );
  assert.equal(
    renderTemplateV2("{{title}} / {{ description }} / {{topics}}", ctx),
    "周末旅行 / 记录一次旅行 / #旅行 #美食",
  );
  assert.equal(
    renderTemplateV2("{{ unknown }} {{draft.accountIds}} {{draft.declareOriginal}}", ctx),
    "{{ unknown }} acc-1 true",
  );
});

test("evaluates conditions including logic, ctx, dom and url checks", async () => {
  const ctx = buildTemplateContext(makeDraft(), {
    saved: { empty: null, zero: 0, flag: "yes", list: [] },
  });
  const existsCalls: unknown[] = [];
  const makeEnv = (overrides: Partial<ConditionEnv> = {}): ConditionEnv => ({
    context: ctx,
    url: "https://creator.example.com/publish?type=video",
    getText: async () => "上传成功 发布完成",
    exists: async (options) => {
      existsCalls.push(options);
      return options.selector === ".present" || options.text === "存在";
    },
    ...overrides,
  });
  const env = makeEnv();
  const check = (condition: PluginCondition) => evaluateCondition(condition, env);

  assert.equal(await check({ truthy: "draft.title" }), true);
  assert.equal(await check({ truthy: "vars.saved.zero" }), false);
  assert.equal(await check({ truthy: "vars.saved.empty" }), false);
  assert.equal(await check({ truthy: "vars.saved.list" }), false);
  assert.equal(await check({ truthy: "vars.saved.flag" }), true);
  assert.equal(await check({ eq: ["draft.type", "video"] }), true);
  assert.equal(await check({ eq: ["draft.type", "image_text"] }), false);
  assert.equal(await check({ eq: ["vars.saved.empty", null] }), true);
  assert.equal(await check({ eq: ["draft.missing", ""] }), true);
  assert.equal(await check({ ne: ["draft.type", "image_text"] }), true);
  assert.equal(await check({ ne: ["draft.type", "video"] }), false);
  assert.equal(await check({ all: [{ truthy: "draft.title" }, { eq: ["draft.declareOriginal", "true"] }] }), true);
  assert.equal(await check({ all: [{ truthy: "draft.title" }, { truthy: "draft.coverPath" }] }), true);
  assert.equal(await check({ any: [{ truthy: "vars.saved.zero" }, { url: { matches: "/publish" } }] }), true);
  assert.equal(await check({ any: [{ truthy: "vars.saved.zero" }, { truthy: "vars.saved.empty" }] }), false);
  assert.equal(await check({ not: { truthy: "vars.saved.zero" } }), true);
  assert.equal(await check({ exists: { selector: ".present" } }), true);
  assert.equal(await check({ exists: { selector: ".absent", visible: false } }), false);
  assert.deepEqual(existsCalls, [
    { selector: ".present" },
    { selector: ".absent", visible: false },
  ]);
  assert.equal(await check({ text: { includes: "发布完成" } }), true);
  assert.equal(await check({ text: { includes: "发布完成", excludes: "失败" } }), true);
  assert.equal(await check({ text: { includes: "发布完成", excludes: "成功" } }), false);
  assert.equal(await check({ text: { excludes: "失败" } }), true);
  assert.equal(await check({ url: { matches: "^https://creator\\.example\\.com/" } }), true);
  assert.equal(await check({ url: { matches: "/login" } }), false);

  const noTextEnv = makeEnv({ getText: async () => "", url: "https://x.test/" });
  assert.equal(await evaluateCondition({ truthy: "draft.title" }, noTextEnv), true);
  assert.equal(
    await evaluateCondition({ url: { matches: "(" } }, noTextEnv),
    false,
  );
});

test("matches tracked network responses", () => {
  const record: TrackedResponse = {
    requestId: "req-1",
    url: "https://api.example.com/publish/123",
    method: "post",
    status: 200,
    body: '{"code":0,"data":{"id":"abc"}}',
    bodyLoaded: true,
    completed: true,
    failed: false,
  };
  assert.equal(
    responseMatches(record, {
      urlPattern: "/publish/\\d+$",
      method: "POST",
      status: 200,
      bodyIncludes: '"code":0',
      bodyMatches: '"id":"abc"',
    }),
    true,
  );
  assert.equal(responseMatches(record, { urlPattern: "/publish", status: [200, 201] }), true);
  assert.equal(responseMatches(record, { urlPattern: "/publish", status: 500 }), false);
  assert.equal(responseMatches(record, { urlPattern: "/publish", method: "GET" }), false);
  assert.equal(responseMatches(record, { urlPattern: "/other" }), false);
  assert.equal(responseMatches(record, { urlPattern: "(" }), false);
  assert.equal(responseMatches(record, { urlPattern: "/publish", bodyIncludes: '"code":1' }), false);
  assert.equal(responseMatches(record, { urlPattern: "/publish", bodyMatches: "(" }), false);
  assert.equal(
    responseMatches(
      { ...record, bodyLoaded: false },
      { urlPattern: "/publish", bodyIncludes: '"code":0' },
    ),
    false,
  );
  assert.equal(
    responseMatches(
      { ...record, bodyLoaded: false },
      { urlPattern: "/publish", status: 200 },
    ),
    true,
  );
});

test("formats date-time values for native input types", () => {
  assert.equal(formatDateTimeForInput("2026-12-24T09:30:00", "date"), "2026-12-24");
  assert.equal(formatDateTimeForInput("2026-12-24T09:30:00", "time"), "09:30");
  assert.equal(formatDateTimeForInput("2026-12-24T09:30:00", "datetime-local"), "2026-12-24T09:30");
  assert.equal(formatDateTimeForInput("2026-12-24T09:30:00", "month"), "2026-12");
  assert.equal(formatDateTimeForInput("2026-12-24 09:30", "datetime-local"), "2026-12-24T09:30");
  assert.equal(formatDateTimeForInput("2026-12-24T9:05", "datetime-local"), "2026-12-24T09:05");
  assert.equal(formatDateTimeForInput("9:05", "time"), "09:05");
  assert.equal(formatDateTimeForInput("2026-12-24", "date"), "2026-12-24");
  assert.equal(formatDateTimeForInput("2026-12-24", "datetime-local"), "2026-12-24T00:00");
  assert.equal(formatDateTimeForInput("2026-12-24T09:30:00", "text"), "2026-12-24T09:30:00");
  assert.equal(formatDateTimeForInput("   ", "date"), "");
  assert.equal(formatDateTimeForInput("", "time"), "");
});

test("resolves key definitions and rejects unknown keys", () => {
  assert.deepEqual(resolveKeyDefinition("Enter"), {
    key: "Enter",
    code: "Enter",
    vk: 13,
    text: "\r",
  });
  assert.deepEqual(resolveKeyDefinition(" esc "), {
    key: "Escape",
    code: "Escape",
    vk: 27,
  });
  assert.deepEqual(resolveKeyDefinition("a"), {
    key: "a",
    code: "KeyA",
    vk: 65,
    text: "a",
  });
  assert.equal(resolveKeyDefinition("A").code, "KeyA");
  assert.equal(resolveKeyDefinition("5").code, "Digit5");
  assert.equal(resolveKeyDefinition("5").vk, 53);
  assert.equal(resolveKeyDefinition("+").vk, 187);
  assert.equal(resolveKeyDefinition("Space").vk, 32);
  assert.equal(resolveKeyDefinition("ArrowDown").key, "ArrowDown");
  assert.throws(() => resolveKeyDefinition("NotAKey"), /不支持的按键/);
  assert.throws(() => resolveKeyDefinition(""), /不支持的按键/);
});
