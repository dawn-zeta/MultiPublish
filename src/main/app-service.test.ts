import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PublishDraft } from "../shared/types";
import { PLUGIN_UPDATE_FEED_URL } from "./plugin-update.ts";
import { UPDATE_API_URL, UPDATE_FEED_URL } from "./update-checker.ts";
import {
  createFakeBrowserHost,
  createTestService,
  jsonResponse,
  seededData,
} from "./protocols/test-helpers.ts";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitUntil(
  condition: () => boolean,
  label: string,
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("等待超时：" + label);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function draftInput(
  overrides: Partial<Omit<PublishDraft, "id" | "createdAt">> = {},
): Omit<PublishDraft, "id" | "createdAt"> {
  return {
    type: "video",
    title: "测试视频",
    description: "简介",
    topics: [],
    mediaPaths: ["C:\\videos\\demo.mp4"],
    accountIds: [],
    ...overrides,
  };
}

function installerNameFor(version: string): string {
  if (process.platform === "darwin") {
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    return `MultiPublish-macOS-${version}-${arch}.dmg`;
  }
  return `MultiPublish-Setup-${version}.exe`;
}

test("账号增删改、选择记录与数据变更事件", async () => {
  const { service, store } = createTestService();
  const emitted: number[] = [];
  const off = service.onDataChanged(() => emitted.push(store.updateCount));

  assert.equal(service.getVersion(), "1.2.3");
  assert.deepEqual(service.getRecovery(), { recovered: false, source: "empty" });

  await service.addAccount({ platform: "douyin" });
  await service.addAccount({ platform: "kuaishou" });
  assert.deepEqual(
    service.listAccounts().map((item) => ({
      id: item.id,
      platform: item.platform,
      name: item.name,
      loginStatus: item.loginStatus,
      createdAt: item.createdAt,
    })),
    [
      {
        id: "id-1",
        platform: "douyin",
        name: "抖音账号",
        loginStatus: "checking",
        createdAt: "2026-12-23T08:00:00.000Z",
      },
      {
        id: "id-2",
        platform: "kuaishou",
        name: "快手账号",
        loginStatus: "checking",
        createdAt: "2026-12-23T08:00:00.000Z",
      },
    ],
  );
  assert.equal(emitted.length, 2);

  await assert.rejects(
    service.addAccount({ platform: "unknown" }),
    /未知平台或插件未安装：unknown/,
  );
  assert.equal(emitted.length, 2);
  assert.equal(service.listAccounts().length, 2);

  await service.updateAccount("id-1", { loginStatus: "logged_in", name: "主力号" });
  assert.equal(service.listAccounts()[0].loginStatus, "logged_in");
  assert.equal(service.listAccounts()[0].name, "主力号");
  assert.equal(emitted.length, 3);

  // 无实际变化或账号不存在时不触发事件
  await service.updateAccount("id-1", { loginStatus: "logged_in" });
  await service.updateAccount("missing", { name: "不存在" });
  assert.equal(emitted.length, 3);

  const selected = await service.updateAccountSelection("video", [
    "id-2",
    "ghost",
    "id-2",
    "id-1",
  ]);
  assert.deepEqual(selected.accountSelections.video, ["id-2", "id-1"]);
  assert.equal(emitted.length, 4);

  off();
  await service.updateAccountSelection("image_text", ["id-1"]);
  assert.deepEqual(service.getData().accountSelections.image_text, ["id-1"]);
  assert.equal(emitted.length, 4);
});

test("列表查询、浏览器宿主调用与删除账号级联清理", async () => {
  const { service, host, plugins, store } = createTestService({
    data: seededData(),
  });
  assert.deepEqual(
    service.listPlatformDescriptions().map((item) => item.id),
    ["douyin", "kuaishou"],
  );
  assert.equal(service.listAccounts().length, 2);
  assert.equal(service.listDrafts()[0].id, "draft-1");
  assert.equal(service.getDraft("draft-1")?.title, "测试视频");
  assert.equal(service.getDraft("missing"), undefined);
  assert.equal(service.listTasks().length, 2);
  assert.equal(service.getTask("task-1")?.id, "task-1");
  assert.equal(service.getTask("missing"), undefined);
  assert.deepEqual(service.getPluginsSnapshot(), plugins.snapshot);

  await service.showBrowser("acc-dy");
  await service.showBrowser("acc-dy", "publish");
  await assert.rejects(service.showBrowser("missing"), /账号不存在/);
  service.hideBrowser();
  service.setBrowserBounds({ x: 1, y: 2, width: 300, height: 400 });
  service.browserNavigate("reload", "acc-ks");
  service.browserNavigate("home", "missing");
  await service.closeBrowser("acc-dy");
  assert.deepEqual(host.calls, [
    "show:acc-dy:home",
    "show:acc-dy:publish",
    "hide",
    'setBounds:{"x":1,"y":2,"width":300,"height":400}',
    "navigate:reload:acc-ks",
    "navigate:home:",
    "close:acc-dy",
  ]);

  await service.updateAccountSelection("video", ["acc-dy", "acc-ks"]);
  await service.updateAccountSelection("image_text", ["acc-dy"]);
  await service.removeAccount("acc-dy");
  assert.equal(host.calls.at(-1), "remove:acc-dy");
  assert.deepEqual(
    store.data.accounts.map((item) => item.id),
    ["acc-ks"],
  );
  assert.deepEqual(
    store.data.tasks.map((item) => item.id),
    ["task-2"],
  );
  assert.deepEqual(store.data.accountSelections, {
    video: ["acc-ks"],
    image_text: [],
  });
});

test("插件与页面版本等方法委托给依赖", async () => {
  const { service, plugins } = createTestService();
  assert.equal(await service.readPluginText("douyin.json"), '{"id":"douyin"}');
  assert.equal(await service.readPluginText("missing.json"), undefined);
  assert.deepEqual(await service.importPluginText("{}", "demo.json"), {
    ok: true,
    message: "已导入：demo.json",
  });
  assert.deepEqual(await service.importPluginText("{}"), {
    ok: true,
    message: "已导入",
  });
  assert.deepEqual(await service.updatePlugin("douyin.json", "{}"), {
    ok: true,
    message: "已更新",
  });
  assert.deepEqual(await service.removePlugin("douyin.json"), {
    ok: true,
    message: "已删除",
  });
  assert.equal(await service.readBuiltinPluginText("douyin"), '{"id":"douyin"}');
  assert.equal(await service.readBuiltinPluginText("missing"), undefined);
  assert.deepEqual(await service.saveBuiltinPluginText("douyin", "{}"), {
    ok: true,
    message: "已保存",
  });
  assert.deepEqual(await service.resetBuiltinPlugin("douyin"), {
    ok: true,
    message: "已重置",
  });
  assert.equal(service.findPluginByFile("douyin.json")?.id, "douyin");
  assert.equal(service.findPluginByFile("missing.json"), undefined);
  assert.deepEqual(await service.reloadPlugins(), plugins.snapshot);
  await assert.rejects(service.getPageVersions(), /未在测试中配置 getPageVersions/);
  await assert.rejects(service.checkPageVersions(), /未在测试中配置 checkPageVersions/);
  const videoPath = "C:\\videos\\demo.mp4";
  assert.deepEqual(await service.extractVideoCover(videoPath), {
    path: "/fake/covers/" + videoPath.length + ".jpg",
    dataUrl: "data:image/jpeg;base64,AA==",
  });
});

test("createDraft 提取视频封面并按目标账号生成待发布任务", async () => {
  const coverCalls: string[] = [];
  const { service, store } = createTestService({
    extractVideoCover: async (videoPath) => {
      coverCalls.push(videoPath);
      return {
        path: "C:\\covers\\cover.jpg",
        dataUrl: "data:image/jpeg;base64,AA==",
      };
    },
  });
  await service.addAccount({ platform: "douyin" });
  await service.addAccount({ platform: "kuaishou" });
  const scheduledAt = "2026-12-25T10:00:00.000Z";
  await service.createDraft(
    draftInput({
      title: "我的视频",
      topics: ["测试"],
      mediaPaths: ["C:\\videos\\a.mp4"],
      accountIds: ["id-1", "id-2", "ghost"],
      scheduledAt,
    }),
  );
  assert.deepEqual(coverCalls, ["C:\\videos\\a.mp4"]);
  const draft = store.data.drafts[0];
  assert.equal(draft.id, "id-3");
  assert.equal(draft.coverPath, "C:\\covers\\cover.jpg");
  assert.equal(draft.createdAt, "2026-12-23T08:00:00.000Z");
  assert.deepEqual(draft.accountIds, ["id-1", "id-2", "ghost"]);

  const tasks = store.data.tasks.filter((task) => task.draftId === draft.id);
  assert.equal(tasks.length, 2);
  const dyTask = tasks.find((task) => task.accountId === "id-1");
  const ksTask = tasks.find((task) => task.accountId === "id-2");
  assert.ok(dyTask && ksTask);
  assert.equal(dyTask.platform, "douyin");
  assert.equal(ksTask.platform, "kuaishou");
  for (const task of tasks) {
    assert.equal(task.status, "pending");
    assert.equal(task.title, "我的视频");
    assert.equal(
      task.message,
      "已提交，等待平台定时发布：" + scheduledAt,
    );
    assert.equal(task.createdAt, "2026-12-23T08:00:00.000Z");
    assert.equal(task.updatedAt, "2026-12-23T08:00:00.000Z");
  }
});

test("createDraft 图文不提取封面且视频封面失败时忽略错误", async () => {
  let coverCalls = 0;
  const { service, store } = createTestService({
    extractVideoCover: async () => {
      coverCalls += 1;
      throw new Error("ffmpeg 失败");
    },
  });
  await service.addAccount({ platform: "douyin" });
  await service.createDraft(
    draftInput({
      type: "image_text",
      title: "图文",
      mediaPaths: ["C:\\a.jpg"],
      accountIds: ["id-1"],
    }),
  );
  assert.equal(coverCalls, 0);
  const imageDraft = store.data.drafts.find((item) => item.title === "图文");
  assert.ok(imageDraft);
  assert.equal(imageDraft.coverPath, undefined);
  const imageTask = store.data.tasks.find(
    (task) => task.draftId === imageDraft.id,
  );
  assert.equal(imageTask?.message, "等待自动发布");

  await service.createDraft(
    draftInput({
      type: "video",
      title: "视频",
      mediaPaths: ["C:\\a.mp4"],
      accountIds: ["id-1"],
    }),
  );
  assert.equal(coverCalls, 1);
  const videoDraft = store.data.drafts.find((item) => item.title === "视频");
  assert.ok(videoDraft);
  assert.equal(videoDraft.coverPath, undefined);
  const videoTask = store.data.tasks.find(
    (task) => task.draftId === videoDraft.id,
  );
  assert.equal(videoTask?.message, "等待自动发布");
});

test("autoPublish 并发受上限控制并更新任务进度", async () => {
  let active = 0;
  let maxActive = 0;
  const { service, store, host } = createTestService({
    publishConcurrency: () => 2,
    host: createFakeBrowserHost({
      async autoPublishImpl(account, _draft, progress) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await progress("uploading", "上传中");
        await new Promise((resolve) => setTimeout(resolve, 15));
        await progress("publishing", "发布中");
        active -= 1;
        return { status: "success", message: "发布成功：" + account.id };
      },
    }),
  });
  for (const platform of ["douyin", "kuaishou", "douyin"] as const) {
    await service.addAccount({ platform });
  }
  await service.createDraft(
    draftInput({
      title: "并发",
      accountIds: ["id-1", "id-2", "id-3"],
    }),
  );
  const draftId = store.data.drafts[0].id;
  const emitted: number[] = [];
  service.onDataChanged(() => emitted.push(store.updateCount));
  const data = await service.autoPublish(draftId);
  assert.equal(maxActive, 2);
  const tasks = data.tasks.filter((task) => task.draftId === draftId);
  assert.equal(tasks.length, 3);
  for (const task of tasks) {
    assert.equal(task.status, "success");
    assert.ok(task.message.startsWith("发布成功："));
  }
  assert.ok(emitted.length >= 9);
  assert.deepEqual(
    host.calls.filter((call) => call.startsWith("auto:")).sort(),
    ["auto:id-1", "auto:id-2", "auto:id-3"],
  );
});

test("MULTIPUBLISH_PUBLISH_CONCURRENCY 环境变量限制并发", async () => {
  let active = 0;
  let maxActive = 0;
  const { service } = createTestService({
    data: seededData(),
    env: { MULTIPUBLISH_PUBLISH_CONCURRENCY: "1" },
    host: createFakeBrowserHost({
      async autoPublishImpl(account, _draft, progress) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await progress("uploading", "上传中");
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return { status: "success", message: "发布成功：" + account.id };
      },
    }),
  });
  const data = await service.autoPublish("draft-1");
  assert.equal(maxActive, 1);
  assert.ok(data.tasks.every((task) => task.status === "success"));
});

test("发布超时、异常与缺少浏览器宿主的失败处理", async () => {
  const timeout = createTestService({
    data: seededData(),
    publishTimeoutMs: 30,
    host: createFakeBrowserHost({
      autoPublishImpl: () => new Promise<never>(() => undefined),
    }),
  });
  const timeoutData = await timeout.service.autoPublish("draft-1");
  assert.deepEqual([...timeout.host.aborted].sort(), ["acc-dy", "acc-ks"]);
  for (const task of timeoutData.tasks) {
    assert.equal(task.status, "failed");
    assert.equal(
      task.message,
      "发布超时（1 分钟未返回结果），已终止自动化窗口，可点“重新发布”重试",
    );
  }

  const failing = createTestService({
    data: seededData(),
    host: createFakeBrowserHost({
      async autoPublishImpl() {
        throw new Error("页面崩溃");
      },
    }),
  });
  const failedData = await failing.service.autoPublish("draft-1");
  for (const task of failedData.tasks) {
    assert.equal(task.status, "failed");
    assert.equal(task.message, "自动发布任务异常：页面崩溃");
  }
  assert.deepEqual(failing.host.aborted, []);

  const noHost = createTestService({
    data: seededData(),
    withoutBrowserHost: true,
  });
  const noHostData = await noHost.service.autoPublish("draft-1");
  for (const task of noHostData.tasks) {
    assert.equal(task.status, "failed");
    assert.equal(task.message, "浏览器自动化不可用，无法执行发布任务");
  }
});

test("startAutoPublish 与 startRetryTask 后台执行且不阻塞", async () => {
  const gate = deferred();
  let started = 0;
  const { service, store } = createTestService({
    data: seededData(),
    host: createFakeBrowserHost({
      async autoPublishImpl(account, _draft, progress) {
        started += 1;
        await gate.promise;
        await progress("uploading", "上传中");
        return { status: "success", message: "发布成功：" + account.id };
      },
    }),
  });
  const initial = service.startAutoPublish("draft-1");
  assert.ok(initial.tasks.every((task) => task.status === "pending"));
  await waitUntil(() => started === 2, "后台任务启动");
  gate.resolve();
  await waitUntil(
    () => store.data.tasks.every((task) => task.status === "success"),
    "后台任务完成",
  );
  assert.equal(service.getTask("task-1")?.message, "发布成功：acc-dy");
  assert.equal(service.getTask("task-2")?.message, "发布成功：acc-ks");

  const retryGate = deferred();
  const retry = createTestService({
    data: seededData(),
    host: createFakeBrowserHost({
      async autoPublishImpl(account, _draft, progress) {
        await retryGate.promise;
        await progress("publishing", "发布中");
        return { status: "success", message: "重试成功：" + account.id };
      },
    }),
  });
  await retry.service.failTask("task-1", "先失败");
  const returned = retry.service.startRetryTask("task-1");
  assert.equal(
    returned.tasks.find((task) => task.id === "task-1")?.status,
    "failed",
  );
  retryGate.resolve();
  await waitUntil(
    () =>
      retry.store.data.tasks.find((task) => task.id === "task-1")?.status ===
      "success",
    "后台重试完成",
  );
  assert.equal(
    retry.service.getTask("task-1")?.message,
    "重试成功：acc-dy",
  );
});

test("previewPublish 列出未完成任务与缺失账号", () => {
  const data = seededData();
  data.drafts[0].accountIds = ["acc-dy", "acc-ks", "ghost"];
  data.tasks[0].status = "success";
  data.tasks[0].message = "发布成功";
  const { service } = createTestService({ data });
  const preview = service.previewPublish("draft-1");
  assert.equal(preview.draftId, "draft-1");
  assert.equal(preview.title, "测试视频");
  assert.equal(preview.taskCount, 1);
  assert.deepEqual(preview.missingAccounts, ["ghost"]);
  assert.deepEqual(preview.tasks, [
    {
      id: "task-2",
      accountId: "acc-ks",
      accountName: "快手账号",
      platform: "kuaishou",
      platformName: "快手",
      status: "pending",
      message: "等待自动发布",
    },
  ]);
  assert.throws(() => service.previewPublish("missing"), /发布内容不存在/);
});

test("人工处理任务与重新发布流程", async () => {
  const { service, host } = createTestService({ data: seededData() });
  await service.openTask("task-1");
  assert.ok(host.calls.includes("show:acc-dy:publish"));
  assert.equal(service.getTask("task-1")?.status, "manual_required");
  assert.equal(
    service.getTask("task-1")?.message,
    "官方发布页已打开，请检查并完成发布",
  );
  await service.completeTask("task-1");
  assert.equal(service.getTask("task-1")?.status, "success");
  assert.equal(service.getTask("task-1")?.message, "发布成功");
  await service.failTask("task-2", "内容违规");
  assert.equal(service.getTask("task-2")?.status, "failed");
  assert.equal(service.getTask("task-2")?.message, "内容违规");
  await service.failTask("task-2", "");
  assert.equal(service.getTask("task-2")?.message, "发布失败，未填写原因");

  await assert.rejects(service.openTask("missing"), /任务或账号不存在/);
  await assert.rejects(service.retryTask("missing"), /任务或发布内容不存在/);
  assert.throws(() => service.startRetryTask("missing"), /任务或发布内容不存在/);
  assert.throws(() => service.startAutoPublish("missing"), /发布内容不存在/);
  await assert.rejects(service.autoPublish("missing"), /发布内容不存在/);

  const retried = await service.retryTask("task-2");
  assert.equal(
    retried.tasks.find((task) => task.id === "task-2")?.status,
    "success",
  );
  assert.equal(
    retried.tasks.find((task) => task.id === "task-2")?.message,
    "发布成功：acc-ks",
  );
  assert.ok(host.calls.includes("auto:acc-ks"));
});

test("checkAppUpdate 解析订阅源并补充安装包大小", async () => {
  const installerName = installerNameFor("2.0.0");
  const downloadUrl =
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v2.0.0/" +
    installerName;
  const feed =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry>' +
    "<title>v2.0.0</title>" +
    '<link rel="alternate" href="https://github.com/dawn-zeta/MultiPublish/releases/tag/v2.0.0"/>' +
    "<updated>2026-12-20T00:00:00Z</updated>" +
    '<content type="html">&lt;p&gt;更新说明&lt;/p&gt;</content>' +
    "</entry></feed>";
  const { service, fetchCalls } = createTestService({
    fetchImpl: async (url, init) => {
      if (url === UPDATE_FEED_URL) return jsonResponse(feed);
      if (url === downloadUrl && init?.method === "HEAD") {
        return jsonResponse("", { headers: { "Content-Length": "12345" } });
      }
      return jsonResponse({}, { status: 404 });
    },
  });
  const result = await service.checkAppUpdate();
  if (!result.ok) throw new Error("检查更新应成功：" + result.error);
  assert.equal(result.currentVersion, "1.2.3");
  assert.equal(result.latestVersion, "2.0.0");
  assert.equal(result.hasUpdate, true);
  assert.equal(result.downloadUrl, downloadUrl);
  assert.equal(result.downloadSize, 12345);
  assert.equal(result.notes, "更新说明");
  assert.equal(result.publishedAt, "2026-12-20T00:00:00Z");
  assert.equal(typeof result.checkedAt, "string");
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[0].url, UPDATE_FEED_URL);
  const feedInit = fetchCalls[0].init as
    | { headers?: Record<string, string> }
    | undefined;
  assert.equal(feedInit?.headers?.["User-Agent"], "MultiPublish/1.2.3");
  assert.match(feedInit?.headers?.Accept ?? "", /application\/atom\+xml/);
  assert.equal(fetchCalls[1].url, downloadUrl);
  const headInit = fetchCalls[1].init as { method?: string } | undefined;
  assert.equal(headInit?.method, "HEAD");

  // 已是最新版本时不发起 HEAD 请求
  const latest = createTestService({
    version: "2.0.0",
    fetchImpl: async () => jsonResponse(feed),
  });
  const latestResult = await latest.service.checkAppUpdate();
  if (!latestResult.ok) throw new Error("检查更新应成功：" + latestResult.error);
  assert.equal(latestResult.hasUpdate, false);
  assert.equal(latest.fetchCalls.length, 1);
});

test("checkAppUpdate 在订阅源失败时回退 REST API", async () => {
  const installerName = installerNameFor("2.0.0");
  const downloadUrl =
    "https://github.com/dawn-zeta/MultiPublish/releases/download/v2.0.0/" +
    installerName;
  const apiPayload = {
    tag_name: "v2.0.0",
    html_url: "https://github.com/dawn-zeta/MultiPublish/releases/tag/v2.0.0",
    body: "API 更新说明",
    published_at: "2026-12-21T00:00:00Z",
    assets: [
      { name: installerName, browser_download_url: downloadUrl, size: 777 },
    ],
  };
  const { service, fetchCalls } = createTestService({
    fetchImpl: async (url) => {
      if (url === UPDATE_FEED_URL) return jsonResponse({}, { status: 404 });
      if (url === UPDATE_API_URL) return jsonResponse(apiPayload);
      return jsonResponse({}, { status: 404 });
    },
  });
  const result = await service.checkAppUpdate();
  if (!result.ok) throw new Error("检查更新应成功：" + result.error);
  assert.equal(result.latestVersion, "2.0.0");
  assert.equal(result.hasUpdate, true);
  assert.equal(result.downloadUrl, downloadUrl);
  assert.equal(result.downloadSize, 777);
  assert.equal(result.notes, "API 更新说明");
  assert.equal(result.publishedAt, "2026-12-21T00:00:00Z");
  assert.deepEqual(
    fetchCalls.map((call) => call.url),
    [UPDATE_FEED_URL, UPDATE_API_URL, downloadUrl],
  );
  const apiInit = fetchCalls[1].init as
    | { headers?: Record<string, string> }
    | undefined;
  assert.equal(apiInit?.headers?.Accept, "application/vnd.github+json");
});

test("checkAppUpdate 错误文案与网络错误映射", async () => {
  const bothFail = createTestService({
    fetchImpl: async (url) => {
      if (url === UPDATE_FEED_URL) return jsonResponse({}, { status: 404 });
      if (url === UPDATE_API_URL) return jsonResponse({}, { status: 403 });
      return jsonResponse({}, { status: 404 });
    },
  });
  const failed = await bothFail.service.checkAppUpdate();
  assert.equal(failed.ok, false);
  if (failed.ok) throw new Error("应返回失败结果");
  assert.equal(failed.error, "仓库还没有发布任何 Release");
  assert.equal(failed.currentVersion, "1.2.3");
  assert.equal(failed.checkedAt, "2026-12-23T08:00:00.000Z");
  assert.deepEqual(
    bothFail.fetchCalls.map((call) => call.url),
    [UPDATE_FEED_URL, UPDATE_API_URL],
  );

  const network = createTestService({
    fetchImpl: async () => {
      throw new Error("net::ERR_CONNECTION_REFUSED");
    },
  });
  const networkResult = await network.service.checkAppUpdate();
  assert.equal(networkResult.ok, false);
  if (networkResult.ok) throw new Error("应返回失败结果");
  assert.equal(
    networkResult.error,
    "无法连接 GitHub（net::ERR_CONNECTION_REFUSED），请检查网络后重试",
  );
});

test("checkPluginUpdates 与 updateRemotePlugins 在插件仓库 404 时给出引导", async () => {
  const { service, fetchCalls } = createTestService({
    fetchImpl: async () => jsonResponse({}, { status: 404 }),
  });
  const check = await service.checkPluginUpdates();
  assert.equal(check.ok, false);
  assert.equal(check.unavailable, true);
  assert.match(check.error ?? "", /插件仓库尚未创建或尚未发布插件版本/);
  assert.match(check.message, /插件仓库尚未创建或尚未发布插件版本/);
  assert.match(check.message, /dawn-zeta\/MultiPublish-Plugins/);
  assert.match(check.message, /plugins-/);
  assert.match(check.message, /index\.json/);
  assert.doesNotMatch(check.message, /检查插件更新失败/);
  assert.deepEqual(check.items, []);
  assert.equal(check.updates, 0);
  assert.ok(check.currentEngineVersion);
  assert.equal(check.checkedAt, "2026-12-23T08:00:00.000Z");
  assert.equal(fetchCalls[0].url, PLUGIN_UPDATE_FEED_URL);

  const run = await service.updateRemotePlugins(["douyin", 1, " "]);
  assert.equal(run.ok, false);
  assert.equal(run.unavailable, true);
  assert.equal(run.message, check.message);
  assert.deepEqual(run.items, []);
  assert.equal(run.checkedAt, "2026-12-23T08:00:00.000Z");
});

test("checkPluginUpdates 网络错误映射", async () => {
  const { service } = createTestService({
    fetchImpl: async () => {
      throw new Error("net::ERR_CONNECTION_REFUSED");
    },
  });
  const check = await service.checkPluginUpdates();
  assert.equal(check.ok, false);
  assert.equal(
    check.error,
    "无法连接 GitHub（net::ERR_CONNECTION_REFUSED），请检查网络后重试",
  );
  assert.equal(
    check.message,
    "检查插件更新失败：无法连接 GitHub（net::ERR_CONNECTION_REFUSED），请检查网络后重试",
  );
});

test("插件库来源可持久化新增与移除，官方插件库始终保留", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-plugin-sources-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const sourcesFile = path.join(root, "plugin-sources.json");
  const { service } = createTestService({ pluginSourcesFile: sourcesFile });
  const initial = await service.listPluginSources();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].id, "official");
  assert.equal(initial[0].builtin, true);
  assert.equal(initial[0].type, "github");

  const added = await service.addPluginSource({
    type: "github",
    name: "我的仓库",
    location: "https://github.com/demo/plugins",
  });
  assert.equal(added.name, "我的仓库");
  assert.equal(added.location, "demo/plugins");
  assert.equal(added.builtin, undefined);
  const listed = await service.listPluginSources();
  assert.deepEqual(
    listed.map((source) => source.id),
    ["official", added.id],
  );
  await assert.rejects(
    service.addPluginSource({ type: "github", location: "demo/plugins" }),
    /插件库已存在：我的仓库/,
  );
  await assert.rejects(
    service.removePluginSource("official"),
    /官方插件库不可移除/,
  );

  const persisted = await service.listPluginSources();
  assert.equal(persisted.length, 2);
  await service.removePluginSource(added.id);
  assert.deepEqual(
    (await service.listPluginSources()).map((source) => source.id),
    ["official"],
  );
  const check = await service.checkPluginUpdates("missing-source");
  assert.equal(check.ok, false);
  assert.match(check.message, /插件库不存在：missing-source/);
});
