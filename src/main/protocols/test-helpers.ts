import type { AppData, PublishDraft, TaskStatus } from "../../shared/types";
import type { PlatformDefinition } from "../../shared/platforms.ts";
import {
  createAppService,
  type AppService,
  type BrowserHost,
  type FetchLike,
  type FetchResponseLike,
  type PluginFacade,
  type StoreLike,
} from "../app-service.ts";
import type { StoreRecovery } from "../persistent-store.ts";
import type { PluginSnapshot } from "../plugin-registry.ts";
import type { PublishResultLike } from "../app-service.ts";

export const fakePlatforms: PlatformDefinition[] = [
  {
    id: "douyin",
    name: "抖音",
    color: "#111827",
    homeUrl: "https://creator.douyin.com/",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
  },
  {
    id: "kuaishou",
    name: "快手",
    color: "#ff5000",
    homeUrl: "https://cp.kuaishou.com/",
    publishUrl: "https://cp.kuaishou.com/article/publish/video",
  },
];

export function emptyData(): AppData {
  return {
    accounts: [],
    drafts: [],
    tasks: [],
    accountSelections: {},
  };
}

export class MemoryStore implements StoreLike {
  data: AppData;
  updateCount = 0;
  recovery: StoreRecovery = { recovered: false, source: "empty" };

  constructor(initial: AppData = emptyData()) {
    this.data = structuredClone(initial);
  }

  get(): AppData {
    return this.data;
  }

  async update(fn: (data: AppData) => void): Promise<AppData> {
    const next = structuredClone(this.data);
    fn(next);
    this.data = next;
    this.updateCount += 1;
    return next;
  }

  getRecovery(): StoreRecovery {
    return this.recovery;
  }
}

export interface FakeBrowserHost extends BrowserHost {
  calls: string[];
  aborted: string[];
  autoPublishImpl: (
    account: { id: string; platform: string },
    draft: PublishDraft,
    progress: (status: TaskStatus, message: string) => Promise<void>,
  ) => Promise<PublishResultLike>;
}

export function createFakeBrowserHost(
  overrides: Partial<BrowserHost> & {
    autoPublishImpl?: FakeBrowserHost["autoPublishImpl"];
  } = {},
): FakeBrowserHost {
  const calls: string[] = [];
  const aborted: string[] = [];
  const host: FakeBrowserHost = {
    calls,
    aborted,
    async autoPublishImpl(account, _draft, progress) {
      await progress("uploading", "上传中");
      await progress("publishing", "发布中");
      return { status: "success", message: "发布成功：" + account.id };
    },
    async show(account, target = "home") {
      calls.push(`show:${account.id}:${target}`);
    },
    hide() {
      calls.push("hide");
    },
    setBounds(bounds) {
      calls.push(`setBounds:${JSON.stringify(bounds)}`);
    },
    navigate(action, account) {
      calls.push(`navigate:${action}:${account?.id ?? ""}`);
    },
    async close(id) {
      calls.push(`close:${id}`);
    },
    async remove(id) {
      calls.push(`remove:${id}`);
    },
    async autoPublish(account, draft, progress) {
      calls.push(`auto:${account.id}`);
      return host.autoPublishImpl(account, draft, progress);
    },
    async abortPublish(id) {
      aborted.push(id);
      calls.push(`abort:${id}`);
      return true;
    },
  };
  if (overrides) Object.assign(host, overrides);
  return host;
}

export interface FakePlugins extends PluginFacade {
  snapshot: PluginSnapshot;
}

export function createFakePlugins(): FakePlugins {
  const snapshot: PluginSnapshot = {
    dir: "/fake/plugins",
    platforms: [...fakePlatforms],
    plugins: [],
    builtins: [],
    errors: [],
  };
  return {
    snapshot,
    getSnapshot: () => snapshot,
    reload: async () => snapshot,
    importText: async (_text, hint) => ({
      ok: true,
      message: `已导入${hint ? "：" + hint : ""}`,
    }),
    readText: async (fileName) =>
      fileName === "douyin.json" ? '{"id":"douyin"}' : undefined,
    update: async () => ({ ok: true, message: "已更新" }),
    remove: async () => ({ ok: true, message: "已删除" }),
    readBuiltinText: async (id) =>
      id === "douyin" ? '{"id":"douyin"}' : undefined,
    saveBuiltin: async () => ({ ok: true, message: "已保存" }),
    resetBuiltin: async () => ({ ok: true, message: "已重置" }),
    findPluginByFile: (fileName) =>
      fileName === "douyin.json"
        ? {
            file: fileName,
            id: "douyin",
            name: "抖音",
            schemaVersion: 2,
          }
        : undefined,
    getPlatformDefinition: (id) => fakePlatforms.find((item) => item.id === id),
    listPlatformDefinitions: () => [...fakePlatforms],
  };
}

export function jsonResponse(
  payload: unknown,
  init: {
    status?: number;
    ok?: boolean;
    headers?: Record<string, string>;
  } = {},
): FetchResponseLike {
  const status = init.status ?? 200;
  const ok = init.ok ?? (status >= 200 && status < 300);
  const headerMap = new Map(
    Object.entries(init.headers ?? {}).map(([key, value]) => [
      key.toLowerCase(),
      value,
    ]),
  );
  const text =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  return {
    ok,
    status,
    headers: { get: (name) => headerMap.get(name.toLowerCase()) ?? null },
    async text() {
      return text;
    },
    async json() {
      return payload;
    },
  };
}

export interface TestServiceOptions {
  data?: AppData;
  host?: FakeBrowserHost;
  plugins?: FakePlugins;
  fetchImpl?: FetchLike;
  env?: Record<string, string | undefined>;
  publishTimeoutMs?: number;
  publishConcurrency?: () => number;
  withoutBrowserHost?: boolean;
  extractVideoCover?: (videoPath: string) => Promise<{ path: string; dataUrl: string }>;
  pluginSourcesFile?: string;
  version?: string;
}

export interface TestServiceContext {
  service: AppService;
  store: MemoryStore;
  host: FakeBrowserHost;
  plugins: FakePlugins;
  fetchCalls: Array<{ url: string; init?: unknown }>;
}

export function createTestService(
  options: TestServiceOptions = {},
): TestServiceContext {
  const store = new MemoryStore(options.data ?? emptyData());
  const host = options.host ?? createFakeBrowserHost();
  const plugins = options.plugins ?? createFakePlugins();
  const fetchCalls: TestServiceContext["fetchCalls"] = [];
  let idCounter = 0;
  const fetchImpl: FetchLike = async (url, init) => {
    fetchCalls.push({ url, init });
    if (options.fetchImpl) return options.fetchImpl(url, init);
    return jsonResponse({}, { status: 404 });
  };
  const service = createAppService({
    store,
    getBrowserHost: () => (options.withoutBrowserHost ? undefined : host),
    plugins,
    getVersion: () => options.version ?? "1.2.3",
    fetchImpl,
    userDataDir: "/fake/user-data",
    pluginDir: "/fake/plugins",
    pluginSourcesFile: options.pluginSourcesFile,
    getPageVersions: async () => {
      throw new Error("未在测试中配置 getPageVersions");
    },
    checkPageVersions: async () => {
      throw new Error("未在测试中配置 checkPageVersions");
    },
    extractVideoCover:
      options.extractVideoCover ??
      (async (videoPath: string) => ({
        path: "/fake/covers/" + videoPath.length + ".jpg",
        dataUrl: "data:image/jpeg;base64,AA==",
      })),
    now: () => new Date("2026-12-23T08:00:00.000Z"),
    createId: () => `id-${++idCounter}`,
    publishTimeoutMs: options.publishTimeoutMs,
    publishConcurrency: options.publishConcurrency,
    env: options.env ?? {},
    logger: () => undefined,
  });
  return { service, store, host, plugins, fetchCalls };
}

export function seededData(): AppData {
  const data = emptyData();
  data.accounts.push(
    {
      id: "acc-dy",
      platform: "douyin",
      name: "抖音账号",
      loginStatus: "logged_in",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "acc-ks",
      platform: "kuaishou",
      name: "快手账号",
      loginStatus: "logged_in",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  );
  data.drafts.push({
    id: "draft-1",
    type: "video",
    title: "测试视频",
    description: "简介",
    topics: ["测试"],
    mediaPaths: ["C:\\videos\\demo.mp4"],
    accountIds: ["acc-dy", "acc-ks"],
    createdAt: "2026-12-02T00:00:00.000Z",
  });
  data.tasks.push(
    {
      id: "task-1",
      draftId: "draft-1",
      accountId: "acc-dy",
      platform: "douyin",
      title: "测试视频",
      status: "pending",
      message: "等待自动发布",
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
    {
      id: "task-2",
      draftId: "draft-1",
      accountId: "acc-ks",
      platform: "kuaishou",
      title: "测试视频",
      status: "pending",
      message: "等待自动发布",
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
  );
  return data;
}
