import { randomUUID } from "node:crypto";
import path from "node:path";
import type { PageVersionReport } from "../shared/page-versions.ts";
import type { PlatformDefinition } from "../shared/platforms.ts";
import type {
  Account,
  AccountInput,
  AppData,
  BrowserBounds,
  ContentType,
  LoginStatus,
  PluginSourceInfo,
  PluginUpdateCheckResult,
  PluginUpdateRunResult,
  PublishDraft,
  PublishTask,
  TaskStatus,
  UpdateCheckResult,
} from "../shared/types";
import type { StoreRecovery } from "./persistent-store.ts";
import type {
  PluginActionResult,
  PluginInfo,
  PluginSnapshot,
} from "./plugin-registry.ts";
import {
  PLUGIN_UPDATE_REPO,
  PluginFetchError,
  pluginUpdateFeedUrl,
} from "./plugin-update.ts";
import { createPluginSourceLoader } from "./plugin-source-loaders.ts";
import { createPluginSourceStore } from "./plugin-sources.ts";
import {
  createPluginUpdateService,
  type PluginUpdateSnapshot,
} from "./plugin-update-service.ts";
import { PLUGIN_ENGINE_VERSION } from "./plugin-schema.ts";
import {
  parseReleaseFeed,
  parseReleasePayload,
  UPDATE_API_URL,
  UPDATE_FEED_URL,
} from "./update-checker.ts";

export interface FetchInitLike {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init?: FetchInitLike,
) => Promise<FetchResponseLike>;

export interface StoreLike {
  get(): AppData;
  update(fn: (data: AppData) => void): Promise<AppData>;
  getRecovery(): StoreRecovery;
}

export interface PublishResultLike {
  status: TaskStatus;
  message: string;
}

export interface BrowserHost {
  show(account: Account, target?: "home" | "publish"): Promise<void>;
  hide(): void;
  setBounds(bounds: BrowserBounds): void;
  navigate(action: "back" | "forward" | "reload" | "home", account?: Account): void;
  close(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  autoPublish(
    account: Account,
    draft: PublishDraft,
    progress: (status: TaskStatus, message: string) => Promise<void>,
  ): Promise<PublishResultLike | undefined>;
  abortPublish(accountId: string): Promise<boolean>;
}

export interface PluginFacade {
  getSnapshot(): PluginSnapshot;
  reload(): Promise<PluginSnapshot>;
  importText(text: string, fileNameHint?: string): Promise<PluginActionResult>;
  readText(fileName: string): Promise<string | undefined>;
  update(fileName: string, text: string): Promise<PluginActionResult>;
  remove(fileName: string): Promise<PluginActionResult>;
  readBuiltinText(id: string): Promise<string | undefined>;
  saveBuiltin(id: string, text: string): Promise<PluginActionResult>;
  resetBuiltin(id: string): Promise<PluginActionResult>;
  findPluginByFile(fileName: string): PluginInfo | undefined;
  getPlatformDefinition(id: string): PlatformDefinition | undefined;
  listPlatformDefinitions(): PlatformDefinition[];
}

export interface AppServiceDeps {
  store: StoreLike;
  getBrowserHost: () => BrowserHost | undefined;
  plugins: PluginFacade;
  getVersion: () => string;
  fetchImpl: FetchLike;
  userDataDir: string;
  pluginDir: string;
  pluginSourcesFile?: string;
  getPageVersions: () => Promise<PageVersionReport>;
  checkPageVersions: () => Promise<PageVersionReport>;
  extractVideoCover: (videoPath: string) => Promise<{ path: string; dataUrl: string }>;
  now?: () => Date;
  createId?: () => string;
  publishTimeoutMs?: number;
  publishConcurrency?: () => number;
  env?: Record<string, string | undefined>;
  logger?: (message: string) => void;
}

export interface PublishPreviewTask {
  id: string;
  accountId: string;
  accountName?: string;
  platform: string;
  platformName?: string;
  status: TaskStatus;
  message: string;
}

export interface PublishPreview {
  draftId: string;
  title: string;
  taskCount: number;
  tasks: PublishPreviewTask[];
  missingAccounts: string[];
}

const DEFAULT_PUBLISH_TIMEOUT_MS = 45 * 60 * 1000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export class AppService {
  private readonly dataListeners = new Set<() => void>();
  private readonly publishTimeoutMs: number;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly env: Record<string, string | undefined>;
  private readonly logger?: (message: string) => void;
  private readonly deps: AppServiceDeps;

  constructor(deps: AppServiceDeps) {
    this.deps = deps;
    this.publishTimeoutMs =
      deps.publishTimeoutMs && deps.publishTimeoutMs > 0
        ? deps.publishTimeoutMs
        : DEFAULT_PUBLISH_TIMEOUT_MS;
    this.now = deps.now ?? (() => new Date());
    this.createId = deps.createId ?? (() => randomUUID());
    this.env = deps.env ?? process.env;
    this.logger = deps.logger;
  }

  onDataChanged(listener: () => void): () => void {
    this.dataListeners.add(listener);
    return () => {
      this.dataListeners.delete(listener);
    };
  }

  private emitDataChanged() {
    for (const listener of this.dataListeners) {
      try {
        listener();
      } catch (error) {
        this.logger?.("数据变更通知失败：" + errorText(error));
      }
    }
  }

  private nowIso() {
    return this.now().toISOString();
  }

  private async updateData(fn: (data: AppData) => void): Promise<AppData> {
    const result = await this.deps.store.update(fn);
    this.emitDataChanged();
    return result;
  }

  getVersion() {
    return this.deps.getVersion();
  }

  getData(): AppData {
    return this.deps.store.get();
  }

  getRecovery(): StoreRecovery {
    return this.deps.store.getRecovery();
  }

  async updateAccount(
    id: string,
    update: { name?: string; loginStatus?: LoginStatus },
  ): Promise<void> {
    let changed = false;
    await this.deps.store.update((data) => {
      const account = data.accounts.find((item) => item.id === id);
      if (!account) return;
      changed = Object.entries(update).some(
        ([key, value]) => account[key as keyof typeof account] !== value,
      );
      if (changed) Object.assign(account, update);
    });
    if (changed) this.emitDataChanged();
  }

  async updateAccountSelection(
    type: ContentType,
    accountIds: string[],
  ): Promise<AppData> {
    return this.updateData((data) => {
      const valid = new Set(data.accounts.map((account) => account.id));
      data.accountSelections[type] = Array.from(
        new Set(accountIds.filter((id) => valid.has(id))),
      );
    });
  }

  async addAccount(input: AccountInput): Promise<AppData> {
    return this.updateData((data) => {
      const definition = this.deps.plugins.getPlatformDefinition(input.platform);
      if (!definition)
        throw new Error("未知平台或插件未安装：" + input.platform);
      data.accounts.push({
        id: this.createId(),
        platform: definition.id,
        name: definition.name + "账号",
        loginStatus: "checking",
        createdAt: this.nowIso(),
      });
    });
  }

  async removeAccount(id: string): Promise<AppData> {
    await this.deps.getBrowserHost()?.remove(id);
    return this.updateData((data) => {
      data.accounts = data.accounts.filter((x) => x.id !== id);
      data.tasks = data.tasks.filter((x) => x.accountId !== id);
      for (const type of ["video", "image_text"] as const) {
        data.accountSelections[type] = (data.accountSelections[type] || []).filter(
          (accountId) => accountId !== id,
        );
      }
    });
  }

  listPlatformDescriptions(): PlatformDefinition[] {
    return this.deps.plugins.listPlatformDefinitions();
  }

  listAccounts(): Account[] {
    return this.deps.store.get().accounts;
  }

  listDrafts(): PublishDraft[] {
    return this.deps.store.get().drafts;
  }

  getDraft(id: string): PublishDraft | undefined {
    return this.deps.store.get().drafts.find((item) => item.id === id);
  }

  listTasks(): PublishTask[] {
    return this.deps.store.get().tasks;
  }

  getTask(id: string): PublishTask | undefined {
    return this.deps.store.get().tasks.find((item) => item.id === id);
  }

  async showBrowser(id: string, target: "home" | "publish" = "home") {
    const account = this.deps.store.get().accounts.find((x) => x.id === id);
    if (!account) throw new Error("账号不存在");
    await this.deps.getBrowserHost()?.show(account, target);
  }

  hideBrowser() {
    this.deps.getBrowserHost()?.hide();
  }

  closeBrowser(id: string) {
    return this.deps.getBrowserHost()?.close(id);
  }

  setBrowserBounds(bounds: BrowserBounds) {
    this.deps.getBrowserHost()?.setBounds(bounds);
  }

  browserNavigate(action: "back" | "forward" | "reload" | "home", id: string) {
    const account = this.deps.store.get().accounts.find((x) => x.id === id);
    this.deps.getBrowserHost()?.navigate(action, account);
  }

  async createDraft(
    input: Omit<PublishDraft, "id" | "createdAt">,
  ): Promise<AppData> {
    const draft: Omit<PublishDraft, "id" | "createdAt"> = { ...input };
    if (draft.type === "video" && draft.mediaPaths[0]) {
      try {
        draft.coverPath = (await this.deps.extractVideoCover(draft.mediaPaths[0])).path;
      } catch {
        draft.coverPath = undefined;
      }
    }
    const now = this.nowIso();
    const created: PublishDraft = {
      ...draft,
      id: this.createId(),
      createdAt: now,
    };
    return this.updateData((data) => {
      data.drafts.unshift(created);
      for (const id of created.accountIds) {
        const account = data.accounts.find((x) => x.id === id);
        if (account)
          data.tasks.unshift({
            id: this.createId(),
            draftId: created.id,
            accountId: id,
            platform: account.platform,
            title: created.title,
            status: "pending",
            message: created.scheduledAt
              ? "已提交，等待平台定时发布：" + created.scheduledAt
              : "等待自动发布",
            createdAt: now,
            updatedAt: now,
          });
      }
    });
  }

  previewPublish(draftId: string): PublishPreview {
    const data = this.deps.store.get();
    const draft = data.drafts.find((item) => item.id === draftId);
    if (!draft) throw new Error("发布内容不存在");
    const tasks = data.tasks
      .filter((task) => task.draftId === draftId && task.status !== "success")
      .map((task) => {
        const account = data.accounts.find((item) => item.id === task.accountId);
        return {
          id: task.id,
          accountId: task.accountId,
          accountName: account?.name,
          platform: task.platform,
          platformName:
            this.deps.plugins.getPlatformDefinition(task.platform)?.name,
          status: task.status,
          message: task.message,
        };
      });
    return {
      draftId,
      title: draft.title,
      taskCount: tasks.length,
      tasks,
      missingAccounts: draft.accountIds.filter(
        (id) => !data.accounts.some((account) => account.id === id),
      ),
    };
  }

  private resolveConcurrency(taskCount: number): number {
    const configured = this.deps.publishConcurrency
      ? this.deps.publishConcurrency()
      : Number(this.env.MULTIPUBLISH_PUBLISH_CONCURRENCY || "3");
    const requested = Number.isFinite(configured) ? configured : 1;
    return Math.max(1, Math.min(requested, taskCount));
  }

  private async runDraftTasks(draft: PublishDraft): Promise<void> {
    const tasks = this.deps.store
      .get()
      .tasks.filter(
        (item) => item.draftId === draft.id && item.status !== "success",
      );
    const concurrency = this.resolveConcurrency(tasks.length);
    let cursor = 0;
    const worker = async () => {
      while (true) {
        const task = tasks[cursor++];
        if (!task) return;
        await this.runTask(task, draft);
      }
    };
    await Promise.all(
      Array.from({ length: concurrency }, () => worker()),
    );
  }

  async autoPublish(draftId: string): Promise<AppData> {
    const draft = this.deps.store.get().drafts.find((x) => x.id === draftId);
    if (!draft) throw new Error("发布内容不存在");
    await this.runDraftTasks(draft);
    return this.deps.store.get();
  }

  startAutoPublish(draftId: string): AppData {
    const draft = this.deps.store.get().drafts.find((x) => x.id === draftId);
    if (!draft) throw new Error("发布内容不存在");
    void this.runDraftTasks(draft).catch((error) =>
      this.logger?.("后台发布任务异常：" + errorText(error)),
    );
    return this.deps.store.get();
  }

  private async runTask(task: PublishTask, draft: PublishDraft): Promise<void> {
    const account = this.deps.store
      .get()
      .accounts.find((x) => x.id === task.accountId);
    if (!account) return;
    const progress = async (status: TaskStatus, message: string) => {
      await this.updateData((data) => {
        const current = data.tasks.find((x) => x.id === task.id);
        if (current)
          Object.assign(current, {
            status,
            message,
            updatedAt: this.nowIso(),
          });
      });
    };
    const host = this.deps.getBrowserHost();
    if (!host) {
      await progress("failed", "浏览器自动化不可用，无法执行发布任务");
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      const result = await Promise.race([
        host.autoPublish(account, draft, progress),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), this.publishTimeoutMs);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (!result) {
        await host.abortPublish(account.id);
        const minutes = Math.max(1, Math.round(this.publishTimeoutMs / 60000));
        await progress(
          "failed",
          `发布超时（${minutes} 分钟未返回结果），已终止自动化窗口，可点“重新发布”重试`,
        );
        return;
      }
      await progress(result.status, result.message);
    } catch (error) {
      await progress("failed", "自动发布任务异常：" + errorText(error));
    }
  }

  async retryTask(id: string): Promise<AppData> {
    const data = this.deps.store.get();
    const task = data.tasks.find((x) => x.id === id);
    const draft = data.drafts.find((x) => x.id === task?.draftId);
    if (!task || !draft) throw new Error("任务或发布内容不存在");
    await this.runTask(task, draft);
    return this.deps.store.get();
  }

  startRetryTask(id: string): AppData {
    const data = this.deps.store.get();
    const task = data.tasks.find((x) => x.id === id);
    const draft = data.drafts.find((x) => x.id === task?.draftId);
    if (!task || !draft) throw new Error("任务或发布内容不存在");
    void this.runTask(task, draft).catch((error) =>
      this.logger?.("后台重试任务异常：" + errorText(error)),
    );
    return this.deps.store.get();
  }

  async openTask(id: string): Promise<AppData> {
    const data = this.deps.store.get();
    const task = data.tasks.find((x) => x.id === id);
    const account = data.accounts.find((x) => x.id === task?.accountId);
    if (!task || !account) throw new Error("任务或账号不存在");
    await this.deps.getBrowserHost()?.show(account, "publish");
    return this.updateData((state) => {
      const current = state.tasks.find((x) => x.id === id);
      if (current)
        Object.assign(current, {
          status: "manual_required",
          message: "官方发布页已打开，请检查并完成发布",
          updatedAt: this.nowIso(),
        });
    });
  }

  async completeTask(id: string): Promise<AppData> {
    return this.updateData((data) => {
      const task = data.tasks.find((x) => x.id === id);
      if (task)
        Object.assign(task, {
          status: "success",
          message: "发布成功",
          updatedAt: this.nowIso(),
        });
    });
  }

  async failTask(id: string, reason: string): Promise<AppData> {
    return this.updateData((data) => {
      const task = data.tasks.find((x) => x.id === id);
      if (task)
        Object.assign(task, {
          status: "failed",
          message: reason || "发布失败，未填写原因",
          updatedAt: this.nowIso(),
        });
    });
  }

  private fetchWithTimeout = async (
    url: string,
    init: FetchInitLike,
    timeoutMs = 15000,
  ): Promise<FetchResponseLike> => {
    let timer: NodeJS.Timeout | undefined;
    const request = this.deps.fetchImpl(url, init);
    request.catch(() => undefined);
    try {
      return await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `检查更新超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`,
                ),
              ),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  async checkAppUpdate(): Promise<UpdateCheckResult> {
    const currentVersion = this.deps.getVersion();
    const checkedAt = this.nowIso();
    const feedUrl = this.env.MULTIPUBLISH_UPDATE_FEED_URL || UPDATE_FEED_URL;
    const apiUrl = this.env.MULTIPUBLISH_UPDATE_API_URL || UPDATE_API_URL;
    const userAgent = "MultiPublish/" + currentVersion;
    try {
      let result;
      try {
        const response = await this.fetchWithTimeout(feedUrl, {
          headers: {
            Accept: "application/atom+xml, application/xml;q=0.9, */*;q=0.8",
            "User-Agent": userAgent,
          },
        });
        if (!response.ok) {
          throw new Error(
            response.status === 404
              ? "仓库还没有发布任何 Release"
              : `GitHub 返回状态码 ${response.status}，请稍后重试`,
          );
        }
        result = parseReleaseFeed(await response.text(), currentVersion);
      } catch (feedError) {
        // 订阅源失败时回退到 REST API（未认证接口有每小时 60 次限流）
        try {
          const response = await this.fetchWithTimeout(apiUrl, {
            headers: {
              Accept: "application/vnd.github+json",
              "User-Agent": userAgent,
            },
          });
          if (!response.ok) {
            throw new Error(
              response.status === 403
                ? "GitHub 接口访问受限（403，未认证接口限流），请稍后重试"
                : response.status === 404
                  ? "仓库还没有发布任何 Release"
                  : `GitHub 返回状态码 ${response.status}，请稍后重试`,
            );
          }
          result = parseReleasePayload(await response.json(), currentVersion);
        } catch (apiError) {
          throw feedError instanceof Error ? feedError : apiError;
        }
      }
      if (result.hasUpdate && result.downloadUrl) {
        try {
          const head = await this.fetchWithTimeout(
            result.downloadUrl,
            { method: "HEAD", headers: { "User-Agent": userAgent } },
            8000,
          );
          const length = Number(head.headers.get("content-length") || 0);
          if (head.ok && Number.isFinite(length) && length > 0) {
            result = { ...result, downloadSize: Math.round(length) };
          }
        } catch {
          // 拿不到安装包大小时省略展示，不影响更新提示
        }
      }
      return result;
    } catch (error) {
      let message = errorText(error);
      if (
        /ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_PROXY/i.test(
          message,
        )
      )
        message = "无法连接 GitHub（" + message + "），请检查网络后重试";
      return {
        ok: false,
        currentVersion,
        error: message,
        checkedAt,
      };
    }
  }

  private toUpdateSnapshot(snapshot: PluginSnapshot): PluginUpdateSnapshot {
    return {
      plugins: snapshot.plugins,
      builtins: snapshot.builtins
        .filter((item) => Boolean(item.file))
        .map((item) => ({
          file: item.file as string,
          id: item.id,
          name: item.name,
          version: item.version,
        })),
    };
  }

  private pluginUpdateRepo(): string {
    const configuredRepo = (
      this.env.MULTIPUBLISH_PLUGIN_REPO || PLUGIN_UPDATE_REPO
    ).trim();
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(configuredRepo)
      ? configuredRepo
      : PLUGIN_UPDATE_REPO;
  }

  private createPluginSourceStore() {
    return createPluginSourceStore({
      file:
        this.deps.pluginSourcesFile ??
        path.join(this.deps.userDataDir, "plugin-sources.json"),
      officialRepo: this.pluginUpdateRepo(),
      now: this.now,
    });
  }

  private createPluginFetchText(currentVersion: string) {
    return async (url: string) => {
      const userAgent = "MultiPublish/" + currentVersion;
      const timeoutMs = 20000;
      let timer: NodeJS.Timeout | undefined;
      const request = (async () => {
        const response = await this.deps.fetchImpl(url, {
          headers: {
            Accept:
              "application/json, application/atom+xml, text/plain;q=0.9, */*;q=0.8",
            "User-Agent": userAgent,
          },
        });
        if (!response.ok) {
          if (response.status === 404)
            throw new PluginFetchError(
              "资源不存在（404），请确认插件 Release 已包含对应资产",
              { status: 404, url },
            );
          throw new PluginFetchError(
            `GitHub 返回状态码 ${response.status}，请稍后重试`,
            { status: response.status, url },
          );
        }
        return response.text();
      })();
      request.catch(() => undefined);
      try {
        return await Promise.race([
          request,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(
                    `下载插件资源超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`,
                  ),
                ),
              timeoutMs,
            );
          }),
        ]).finally(() => {
          if (timer) clearTimeout(timer);
        });
      } catch (error) {
        if (error instanceof PluginFetchError) throw error;
        let message = errorText(error);
        if (
          /ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_PROXY/i.test(
            message,
          )
        )
          message =
            "无法连接 GitHub（" + message + "），请检查网络后重试";
        throw new Error(message);
      }
    };
  }

  private createPluginUpdater() {
    const repo = this.pluginUpdateRepo();
    const feedUrl =
      this.env.MULTIPUBLISH_PLUGIN_FEED_URL || pluginUpdateFeedUrl(repo);
    const currentVersion = this.deps.getVersion();
    const fetchText = this.createPluginFetchText(currentVersion);
    const sourceStore = this.createPluginSourceStore();
    const loadSource = createPluginSourceLoader({
      fetchText,
      officialRepo: repo,
      officialFeedUrl:
        this.env.MULTIPUBLISH_PLUGIN_FEED_URL || undefined,
      gitCacheDir: path.join(this.deps.userDataDir, "plugin-source-cache"),
    });
    return createPluginUpdateService({
      pluginDir: this.deps.pluginDir,
      stateFile: path.join(this.deps.userDataDir, "plugin-update-state.json"),
      backupDir: path.join(this.deps.userDataDir, "plugin-backups"),
      repo,
      feedUrl,
      now: this.now,
      fetchText,
      sourceStore,
      loadSource,
      getSnapshot: () => this.toUpdateSnapshot(this.deps.plugins.getSnapshot()),
      reload: async () => {
        await this.deps.plugins.reload();
        return this.toUpdateSnapshot(this.deps.plugins.getSnapshot());
      },
    });
  }

  listPluginSources(): Promise<PluginSourceInfo[]> {
    return this.createPluginSourceStore().list();
  }

  addPluginSource(input: unknown): Promise<PluginSourceInfo> {
    return this.createPluginSourceStore().add(input);
  }

  async removePluginSource(id: unknown): Promise<void> {
    await this.createPluginSourceStore().remove(String(id ?? ""));
  }

  async checkPluginUpdates(sourceId?: unknown): Promise<PluginUpdateCheckResult> {
    const requestedSource =
      typeof sourceId === "string" && sourceId.trim()
        ? sourceId.trim()
        : undefined;
    try {
      return await this.createPluginUpdater().checkUpdates(requestedSource);
    } catch (error) {
      const reason = errorText(error);
      return {
        ok: false,
        sourceId: requestedSource,
        checkedAt: this.nowIso(),
        currentEngineVersion: PLUGIN_ENGINE_VERSION,
        items: [],
        updates: 0,
        message: "检查插件更新失败：" + reason,
        error: reason,
      };
    }
  }

  async updateRemotePlugins(
    ids?: unknown,
    sourceId?: unknown,
  ): Promise<PluginUpdateRunResult> {
    const cleanIds = Array.isArray(ids)
      ? ids.map((id) => String(id ?? "").trim()).filter(Boolean)
      : undefined;
    const requestedSource =
      typeof sourceId === "string" && sourceId.trim()
        ? sourceId.trim()
        : undefined;
    try {
      return await this.createPluginUpdater().updatePlugins(
        cleanIds,
        requestedSource,
      );
    } catch (error) {
      return {
        ok: false,
        sourceId: requestedSource,
        checkedAt: this.nowIso(),
        message: "更新插件失败：" + errorText(error),
        items: [],
      };
    }
  }

  async importPluginsFromSource(
    sourceId?: unknown,
    ids?: unknown,
  ): Promise<PluginUpdateRunResult> {
    const cleanIds = Array.isArray(ids)
      ? ids.map((id) => String(id ?? "").trim()).filter(Boolean)
      : undefined;
    const requestedSource =
      typeof sourceId === "string" && sourceId.trim()
        ? sourceId.trim()
        : undefined;
    try {
      return await this.createPluginUpdater().importPlugins(
        cleanIds,
        requestedSource,
      );
    } catch (error) {
      return {
        ok: false,
        sourceId: requestedSource,
        checkedAt: this.nowIso(),
        message: "导入插件失败：" + errorText(error),
        items: [],
        imported: 0,
      };
    }
  }

  getPluginsSnapshot(): PluginSnapshot {
    return this.deps.plugins.getSnapshot();
  }

  reloadPlugins(): Promise<PluginSnapshot> {
    return this.deps.plugins.reload();
  }

  importPluginText(text: string, fileNameHint?: string) {
    return this.deps.plugins.importText(text, fileNameHint);
  }

  readPluginText(fileName: string) {
    return this.deps.plugins.readText(fileName);
  }

  updatePlugin(fileName: string, text: string) {
    return this.deps.plugins.update(fileName, text);
  }

  removePlugin(fileName: string) {
    return this.deps.plugins.remove(fileName);
  }

  readBuiltinPluginText(id: string) {
    return this.deps.plugins.readBuiltinText(id);
  }

  saveBuiltinPluginText(id: string, text: string) {
    return this.deps.plugins.saveBuiltin(id, text);
  }

  resetBuiltinPlugin(id: string) {
    return this.deps.plugins.resetBuiltin(id);
  }

  findPluginByFile(fileName: string) {
    return this.deps.plugins.findPluginByFile(fileName);
  }

  getPageVersions(): Promise<PageVersionReport> {
    return this.deps.getPageVersions();
  }

  checkPageVersions(): Promise<PageVersionReport> {
    return this.deps.checkPageVersions();
  }

  extractVideoCover(videoPath: string) {
    return this.deps.extractVideoCover(videoPath);
  }
}

export function createAppService(deps: AppServiceDeps): AppService {
  return new AppService(deps);
}

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}
