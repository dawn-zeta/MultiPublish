import assert from "node:assert/strict";
import test from "node:test";
import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  PlatformRuntime,
} from "./types.ts";
import { createDouyinPlugin } from "./douyin.ts";
import { createKuaishouPlugin } from "./kuaishou.ts";
import { createXiaohongshuPlugin } from "./xiaohongshu.ts";
import { createToutiaoPlugin } from "./toutiao.ts";
import { createWeixinPlugin } from "./weixin.ts";
import { createBilibiliPlugin } from "./bilibili.ts";
import { createQqmediaPlugin } from "./qqmedia.ts";
import { formatScheduleTime } from "./utils.ts";

function stubRuntime() {
  const logs: string[] = [];
  const sleeps: number[] = [];
  const runtime: PlatformRuntime = {
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    log: (message) => {
      logs.push(message);
    },
  };
  return { runtime, logs, sleeps };
}

function fakeWc(execute: (code: string) => unknown, url = "") {
  const wc = {
    isDestroyed: () => false,
    getURL: () => url,
    executeJavaScript: async (code: string) => execute(code),
  };
  return wc as unknown as WebContents;
}

function loginCtx(overrides: Partial<LoginContext>): LoginContext {
  return {
    wc: fakeWc(() => ""),
    url: "https://example.com/",
    host: "example.com",
    pathname: "/",
    base: {
      name: "",
      visibleLogin: false,
      loginText: false,
      text: "",
    },
    ...overrides,
  };
}

function createAll(): BuiltinPlatformPlugin[] {
  const { runtime } = stubRuntime();
  return [
    createDouyinPlugin(runtime),
    createKuaishouPlugin(runtime),
    createXiaohongshuPlugin(runtime),
    createToutiaoPlugin(runtime),
    createWeixinPlugin(runtime),
    createBilibiliPlugin(runtime),
    createQqmediaPlugin(runtime),
  ];
}

test("内置平台插件元数据与 platformMap 单一来源保持一致", () => {
  const plugins = createAll();
  assert.deepEqual(
    plugins.map((plugin) => plugin.meta.id),
    [
      "douyin",
      "kuaishou",
      "xiaohongshu",
      "toutiao",
      "weixin",
      "bilibili",
      "qqmedia",
    ],
  );
  for (const plugin of plugins) {
    assert.equal(plugin.meta, platformMap[plugin.meta.id]);
  }
});

test("内置平台能力声明与迁移前行为一致", () => {
  const { runtime } = stubRuntime();
  const douyin = createDouyinPlugin(runtime);
  assert.deepEqual(
    {
      schedule: douyin.capabilities.schedule,
      declareOriginal: douyin.capabilities.declareOriginal,
      editorCheck: douyin.capabilities.editorCheck,
      trim: douyin.capabilities.verifyTitleTrimLength,
      original: douyin.capabilities.verifyOriginalDeclaration,
    },
    {
      schedule: true,
      declareOriginal: true,
      editorCheck: "exclusive",
      trim: 30,
      original: true,
    },
  );
  const douyinManage =
    "https://creator.douyin.com/creator-micro/content/manage";
  assert.equal(douyin.capabilities.verifyManagerUrl?.(""), douyinManage);
  assert.ok(douyin.capabilities.verifyManageUrlPattern?.test(douyinManage));

  const kuaishou = createKuaishouPlugin(runtime);
  assert.equal(kuaishou.capabilities.schedule, true);
  assert.equal(kuaishou.capabilities.declareOriginal, false);
  assert.equal(kuaishou.capabilities.editorCheck, "exclusive");
  assert.equal(
    kuaishou.capabilities.verifyManagerUrl?.(""),
    "https://cp.kuaishou.com/article/manage/video",
  );
  assert.equal(kuaishou.capabilities.verifyTitleTrimLength, undefined);

  const xhs = createXiaohongshuPlugin(runtime);
  assert.equal(xhs.capabilities.declareOriginal, true);
  assert.equal(xhs.capabilities.verifyTitleTrimLength, 20);
  assert.equal(xhs.capabilities.verifyOriginalDeclaration, true);
  assert.equal(
    xhs.capabilities.verifyManagerUrl?.("https://creator.xiaohongshu.com/new/home"),
    "https://creator.xiaohongshu.com/new/note-manager",
  );
  assert.equal(
    xhs.capabilities.verifyManagerUrl?.("https://creator.rednote.com/new/home"),
    "https://creator.rednote.com/new/note-manager",
  );
  assert.ok(xhs.capabilities.verifyManageUrlPattern?.test("/new/note-manager"));
  assert.equal(typeof xhs.waitForPublishReady, "function");

  const toutiao = createToutiaoPlugin(runtime);
  assert.equal(toutiao.capabilities.editorCheck, "additive");
  assert.equal(toutiao.capabilities.verifyTitleTrimLength, 30);
  assert.ok(
    toutiao.capabilities.verifyManageUrlPattern?.test(
      "https://mp.toutiao.com/profile_v4/manage/content/all",
    ),
  );
  assert.equal(typeof toutiao.capabilities.injectCover, "function");
  assert.equal(typeof toutiao.capabilities.dropCover, "function");

  const weixin = createWeixinPlugin(runtime);
  assert.equal(weixin.capabilities.schedule, false);
  assert.equal(weixin.capabilities.declareOriginal, true);
  assert.equal(weixin.capabilities.verifyPostList, true);
  assert.equal(weixin.setSchedule, undefined);

  const bilibili = createBilibiliPlugin(runtime);
  assert.equal(bilibili.capabilities.schedule, true);
  assert.equal(typeof bilibili.waitForPublishReady, "function");
  assert.equal(typeof bilibili.setSchedule, "function");
  assert.equal(typeof bilibili.cleanupUploadPage, "function");
  assert.equal(typeof bilibili.uploadVideo, "function");
  assert.equal(typeof bilibili.selectDeclaration, "function");
  assert.ok(
    bilibili.capabilities.verifyManageUrlPattern?.test(
      "https://member.bilibili.com/platform/upload-manager/article",
    ),
  );

  const qqmedia = createQqmediaPlugin(runtime);
  assert.equal(qqmedia.capabilities.editorCheck, "generic");
  assert.equal(qqmedia.capabilities.verifyManagerUrl, undefined);
  assert.equal(qqmedia.editorReady, undefined);
});

test("各平台登录判定规则保持一致", async () => {
  const { runtime } = stubRuntime();

  const douyin = createDouyinPlugin(runtime);
  assert.equal(
    (await douyin.evaluateLogin(loginCtx({ host: "creator.douyin.com" })))
      .loggedIn,
    true,
  );
  assert.equal(
    (
      await douyin.evaluateLogin(
        loginCtx({ host: "creator.douyin.com", base: { name: "", visibleLogin: false, loginText: true, text: "" } }),
      )
    ).loggedIn,
    false,
  );

  const xhs = createXiaohongshuPlugin(runtime);
  assert.equal(
    (await xhs.evaluateLogin(loginCtx({ host: "creator.rednote.com" }))).loggedIn,
    true,
  );
  assert.equal(
    (
      await xhs.evaluateLogin(
        loginCtx({
          host: "creator.xiaohongshu.com",
          base: { name: "", visibleLogin: true, loginText: false, text: "" },
        }),
      )
    ).loggedIn,
    false,
  );

  const weixin = createWeixinPlugin(runtime);
  assert.equal(
    (
      await weixin.evaluateLogin(
        loginCtx({ host: "channels.weixin.qq.com", pathname: "/platform/post/create" }),
      )
    ).loggedIn,
    true,
  );
  assert.equal(
    (
      await weixin.evaluateLogin(
        loginCtx({
          host: "channels.weixin.qq.com",
          pathname: "/",
          base: { name: "", visibleLogin: false, loginText: false, text: "内容管理" },
        }),
      )
    ).loggedIn,
    true,
  );
  assert.equal(
    (
      await weixin.evaluateLogin(
        loginCtx({ host: "channels.weixin.qq.com", pathname: "/" }),
      )
    ).loggedIn,
    false,
  );

  const toutiao = createToutiaoPlugin(runtime);
  assert.equal(
    (await toutiao.evaluateLogin(loginCtx({ host: "mp.toutiao.com" }))).loggedIn,
    true,
  );
  assert.equal(
    (await toutiao.evaluateLogin(loginCtx({ host: "evil-mp.toutiao.com" }))).loggedIn,
    true,
  );

  const bilibili = createBilibiliPlugin(runtime);
  assert.equal(
    (await bilibili.evaluateLogin(loginCtx({ host: "member.bilibili.com" }))).loggedIn,
    true,
  );

  const qqmedia = createQqmediaPlugin(runtime);
  assert.equal(
    (
      await qqmedia.evaluateLogin(
        loginCtx({
          host: "om.qq.com",
          base: { name: "", visibleLogin: false, loginText: false, text: "" },
        }),
      )
    ).loggedIn,
    false,
  );
  assert.equal(
    (
      await qqmedia.evaluateLogin(
        loginCtx({
          host: "om.qq.com",
          base: { name: "", visibleLogin: false, loginText: false, text: "内容管理" },
        }),
      )
    ).loggedIn,
    true,
  );

  const kuaishou = createKuaishouPlugin(runtime);
  const kuaishouDecision = await kuaishou.evaluateLogin(
    loginCtx({
      wc: fakeWc(() => "快手昵称"),
      host: "cp.kuaishou.com",
    }),
  );
  assert.deepEqual(kuaishouDecision, { loggedIn: true, name: "快手昵称" });
});

test("抖音与B站定时发布前置校验保持一致", async () => {
  const { runtime, logs } = stubRuntime();
  const douyin = createDouyinPlugin(runtime);
  const bilibili = createBilibiliPlugin(runtime);
  const wc = fakeWc(() => false);

  const invalid = await douyin.setSchedule!(wc, "not-a-date");
  assert.equal(invalid.ok, false);
  assert.match(invalid.note, /定时时间格式无效/);

  const tooSoon = await douyin.setSchedule!(
    wc,
    new Date(Date.now() + 60 * 60_000).toISOString(),
  );
  assert.equal(tooSoon.ok, false);
  assert.match(tooSoon.note, /2 小时/);

  const tooFar = await douyin.setSchedule!(
    wc,
    new Date(Date.now() + 15 * 24 * 3600_000).toISOString(),
  );
  assert.equal(tooFar.ok, false);
  assert.match(tooFar.note, /14 天/);

  const biliSoon = await bilibili.setSchedule!(
    wc,
    new Date(Date.now() + 60_000).toISOString(),
  );
  assert.equal(biliSoon.ok, false);
  assert.match(biliSoon.note, /5 分钟/);

  const biliFar = await bilibili.setSchedule!(
    wc,
    new Date(Date.now() + 16 * 24 * 3600_000).toISOString(),
  );
  assert.equal(biliFar.ok, false);
  assert.match(biliFar.note, /15 天/);
  assert.equal(logs.length, 0);
});

test("头条定时发布对竖版视频给出明确拒绝", async () => {
  const { runtime } = stubRuntime();
  const toutiao = createToutiaoPlugin(runtime);
  const wc = fakeWc(() => "当前视频为竖版视频，不支持定时发布");
  const result = await toutiao.setSchedule!(wc, new Date().toISOString());
  assert.equal(result.ok, false);
  assert.match(result.note, /竖版/);
});

test("编辑页就绪检测最小用例", async () => {
  const { runtime, logs } = stubRuntime();

  const douyin = createDouyinPlugin(runtime);
  assert.equal(
    await douyin.editorReady!(
      fakeWc(() => true, "https://creator.douyin.com/creator-micro/content/publish"),
      {},
    ),
    true,
  );
  assert.equal(
    await douyin.editorReady!(
      fakeWc(() => true, "https://creator.douyin.com/creator-micro/content/manage"),
      {},
    ),
    false,
  );

  const xhs = createXiaohongshuPlugin(runtime);
  assert.equal(await xhs.editorReady!(fakeWc(() => true), {}), true);

  const kuaishou = createKuaishouPlugin(runtime);
  assert.equal(await kuaishou.editorReady!(fakeWc(() => true), {}), true);

  const toutiao = createToutiaoPlugin(runtime);
  assert.equal(await toutiao.editorReady!(fakeWc(() => true), {}), true);

  const bilibili = createBilibiliPlugin(runtime);
  assert.equal(await bilibili.editorReady!(fakeWc(() => ({ ok: true })), {}), true);
  assert.equal(
    await bilibili.editorReady!(
      fakeWc(() => ({ ok: false, uploadDone: true, fields: 1 })),
      {},
    ),
    true,
  );
  assert.equal(
    await bilibili.editorReady!(fakeWc(() => ({ ok: false, uploadDone: false })), {}),
    false,
  );

  const weixin = createWeixinPlugin(runtime);
  await assert.rejects(
    () => weixin.editorReady!(fakeWc(() => ({ ok: true })), { uploadFailure: "上传失败" }),
    /上传失败/,
  );
  assert.equal(
    await weixin.editorReady!(fakeWc(() => ({ ok: true })), {}),
    true,
  );
  assert.ok(logs.some((line) => line.startsWith("weixin-editor-check")));
});

test("formatScheduleTime 输出本地 YYYY-MM-DD HH:mm", () => {
  const local = new Date(2026, 11, 21, 9, 5);
  assert.equal(formatScheduleTime(local.toISOString()), "2026-12-21 09:05");
});
