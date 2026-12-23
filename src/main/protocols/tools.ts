import path from "node:path";
import type { PublishDraft } from "../../shared/types";
import type { AppService } from "../app-service.ts";

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  kind: AcpToolKind;
  inputSchema: Record<string, unknown>;
  requiresConfirm: boolean;
  /** publish_draft 等工具传 dryRun: true 时无需二次确认 */
  confirmUnlessDryRun?: boolean;
  run(args: Record<string, unknown>, service: AppService): Promise<unknown>;
}

export interface ExecuteToolOptions {
  /** 已由协议层（如 ACP 权限请求）获得用户批准 */
  confirmed?: boolean;
}

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export class ToolNotFoundError extends Error {
  readonly toolName: string;

  constructor(toolName: string) {
    super(`未知工具：${toolName}`);
    this.toolName = toolName;
    this.name = "ToolNotFoundError";
  }
}

export class ToolConfirmationRequiredError extends Error {
  readonly toolName: string;
  readonly title: string;
  readonly summary: string;

  constructor(toolName: string, title: string, summary: string) {
    super(
      `操作「${title}」需要二次确认（${summary}）。请先向用户确认，确认后传入 confirm: true 重试；发布任务可先用 dryRun: true 预览。`,
    );
    this.toolName = toolName;
    this.title = title;
    this.summary = summary;
    this.name = "ToolConfirmationRequiredError";
  }
}

const TASK_STATUSES = [
  "pending",
  "opening",
  "uploading",
  "publishing",
  "manual_required",
  "success",
  "failed",
] as const;

const CONTENT_TYPES = ["video", "image_text"] as const;

const DOUYIN_SYNC_TARGETS = ["toutiao", "fanqie", "dongchedi"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function requireString(
  args: Record<string, unknown>,
  key: string,
  options: { allowEmpty?: boolean } = {},
): string {
  const value = args[key];
  if (typeof value !== "string") {
    throw new ToolInputError(`参数 ${key} 必须是字符串`);
  }
  const trimmed = value.trim();
  if (!options.allowEmpty && !trimmed) {
    throw new ToolInputError(`参数 ${key} 不能为空`);
  }
  return options.allowEmpty ? value : trimmed;
}

function optionalString(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ToolInputError(`参数 ${key} 必须是字符串`);
  }
  return value;
}

function optionalBoolean(
  args: Record<string, unknown>,
  key: string,
  fallback = false,
): boolean {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") {
    throw new ToolInputError(`参数 ${key} 必须是布尔值`);
  }
  return value;
}

function optionalStringArray(
  args: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ToolInputError(`参数 ${key} 必须是字符串数组`);
  }
  return value as string[];
}

function requireStringArray(
  args: Record<string, unknown>,
  key: string,
  options: { nonEmpty?: boolean } = {},
): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ToolInputError(`参数 ${key} 必须是字符串数组`);
  }
  const items = (value as string[]).map((item) => item.trim()).filter(Boolean);
  if (options.nonEmpty !== false && items.length === 0) {
    throw new ToolInputError(`参数 ${key} 不能为空数组`);
  }
  return items;
}

function requireEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  values: readonly T[],
): T {
  const value = requireString(args, key);
  if (!values.includes(value as T)) {
    throw new ToolInputError(`参数 ${key} 只能是：${values.join("、")}`);
  }
  return value as T;
}

function optionalEnum<T extends string>(
  args: Record<string, unknown>,
  key: string,
  values: readonly T[],
): T | undefined {
  const value = optionalString(args, key);
  if (value === undefined || value === "") return undefined;
  if (!values.includes(value as T)) {
    throw new ToolInputError(`参数 ${key} 只能是：${values.join("、")}`);
  }
  return value as T;
}

function confirmProperty(): Record<string, unknown> {
  return {
    type: "boolean",
    description:
      "二次确认标记：必须传 true 才会真正执行该写操作；未传或为 false 时会提示先向用户确认。",
  };
}

function pluginFileName(args: Record<string, unknown>): string {
  const fileName = requireString(args, "fileName");
  if (path.basename(fileName) !== fileName || fileName.includes("..")) {
    throw new ToolInputError("fileName 只能是插件目录内的文件名");
  }
  return fileName;
}

function pluginSummary(service: AppService) {
  const snapshot = service.getPluginsSnapshot();
  return {
    platforms: snapshot.platforms,
    plugins: snapshot.plugins,
    builtins: snapshot.builtins,
    errors: snapshot.errors,
  };
}

function needsConfirmFor(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): boolean {
  if (!tool.requiresConfirm) return false;
  if (tool.confirmUnlessDryRun && args.dryRun === true) return false;
  return true;
}

function describeConfirm(tool: ToolDefinition, args: Record<string, unknown>) {
  const keys = ["draftId", "taskId", "accountId", "id", "fileName", "reason"];
  const parts = keys
    .filter((key) => typeof args[key] === "string")
    .map((key) => `${key}=${args[key]}`);
  return parts.length > 0 ? parts.join("，") : tool.title;
}

function createTools(): ToolDefinition[] {
  const tools: ToolDefinition[] = [
    {
      name: "get_app_status",
      title: "查看应用状态",
      description: "查看 MultiPublish 版本、账号/草稿/任务数量统计及可用平台。",
      kind: "read",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        const data = service.getData();
        const snapshot = service.getPluginsSnapshot();
        const tasksByStatus: Record<string, number> = {};
        for (const task of data.tasks) {
          tasksByStatus[task.status] = (tasksByStatus[task.status] || 0) + 1;
        }
        return {
          name: "MultiPublish",
          version: service.getVersion(),
          accounts: data.accounts.length,
          loggedInAccounts: data.accounts.filter(
            (account) => account.loginStatus === "logged_in",
          ).length,
          drafts: data.drafts.length,
          tasks: { total: data.tasks.length, byStatus: tasksByStatus },
          platforms: snapshot.platforms.map((item) => ({
            id: item.id,
            name: item.name,
            custom: Boolean(item.custom),
          })),
          pluginErrors: snapshot.errors,
        };
      },
    },
    {
      name: "list_platforms",
      title: "列出可用平台",
      description: "列出内置及插件提供的全部发布平台（含 id、名称、主页地址）。",
      kind: "read",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.listPlatformDescriptions();
      },
    },
    {
      name: "list_accounts",
      title: "列出账号",
      description: "列出已添加的账号及其登录状态（logged_in 表示可发布）。",
      kind: "read",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.listAccounts();
      },
    },
    {
      name: "add_account",
      title: "添加账号",
      description:
        "为指定平台新建一个账号条目。添加后需由用户在 MultiPublish 窗口或 show_account_browser 打开的窗口中手动完成登录。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          platform: {
            type: "string",
            description: "平台或插件 id，例如 douyin、kuaishou；可先调用 list_platforms 查看。",
          },
        },
        required: ["platform"],
      },
      requiresConfirm: false,
      async run(args, service) {
        const platform = requireString(args, "platform");
        const before = new Set(service.listAccounts().map((item) => item.id));
        await service.addAccount({ platform: platform as never });
        const account = service
          .listAccounts()
          .find((item) => !before.has(item.id));
        return {
          ok: true,
          account,
          hint: "账号已创建。登录、扫码或短信验证码必须由用户本人完成，可调用 show_account_browser 打开账号窗口。",
        };
      },
    },
    {
      name: "remove_account",
      title: "删除账号",
      description: "删除账号及其关联的发布任务和选择记录（不可恢复）。",
      kind: "delete",
      inputSchema: {
        type: "object",
        properties: {
          accountId: { type: "string", description: "要删除的账号 id" },
          confirm: confirmProperty(),
        },
        required: ["accountId", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const accountId = requireString(args, "accountId");
        if (!service.listAccounts().some((item) => item.id === accountId)) {
          throw new Error("账号不存在：" + accountId);
        }
        await service.removeAccount(accountId);
        return {
          ok: true,
          removedAccountId: accountId,
          accounts: service.listAccounts(),
        };
      },
    },
    {
      name: "show_account_browser",
      title: "打开账号窗口",
      description:
        "在 MultiPublish 应用中打开指定账号的官方页面（主页或发布页），供用户本人登录或操作。",
      kind: "execute",
      inputSchema: {
        type: "object",
        properties: {
          accountId: { type: "string", description: "账号 id" },
          target: {
            type: "string",
            enum: ["home", "publish"],
            description: "打开主页还是发布页，默认 home",
          },
          confirm: confirmProperty(),
        },
        required: ["accountId", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const accountId = requireString(args, "accountId");
        const target =
          optionalEnum(args, "target", ["home", "publish"] as const) ??
          "home";
        await service.showBrowser(accountId, target);
        return {
          ok: true,
          message:
            "已打开账号页面。登录、扫码、短信验证码等必须由用户本人在窗口中完成，请勿代输凭据。",
        };
      },
    },
    {
      name: "hide_browser",
      title: "隐藏账号窗口",
      description: "隐藏 MultiPublish 中打开的账号浏览器视图。",
      kind: "other",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        service.hideBrowser();
        return { ok: true };
      },
    },
    {
      name: "list_drafts",
      title: "列出发布草稿",
      description: "列出所有发布草稿（含标题、媒体路径、目标账号、定时时间等）。",
      kind: "read",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.listDrafts();
      },
    },
    {
      name: "get_draft",
      title: "查看草稿详情",
      description: "按草稿 id 查看发布草稿详情。",
      kind: "read",
      inputSchema: {
        type: "object",
        properties: {
          draftId: { type: "string", description: "草稿 id" },
        },
        required: ["draftId"],
      },
      requiresConfirm: false,
      async run(args, service) {
        const draftId = requireString(args, "draftId");
        const draft = service.getDraft(draftId);
        if (!draft) throw new Error("发布内容不存在：" + draftId);
        return draft;
      },
    },
    {
      name: "create_draft",
      title: "创建发布草稿",
      description:
        "创建发布草稿：填写标题、描述、话题、媒体文件（本机绝对路径）和目标账号 id，会为每个目标账号生成一条待发布任务。不会自动发布。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "标题" },
          description: { type: "string", description: "正文/简介，默认空" },
          topics: {
            type: "array",
            items: { type: "string" },
            description: "话题标签数组（不含 # 前缀也可）",
          },
          type: {
            type: "string",
            enum: ["video", "image_text"],
            description: "内容类型：video 视频（默认）或 image_text 图文",
          },
          mediaPaths: {
            type: "array",
            items: { type: "string" },
            description: "媒体文件的本机绝对路径列表（视频或图片）",
          },
          accountIds: {
            type: "array",
            items: { type: "string" },
            description: "要发布到的账号 id 列表（须已存在）",
          },
          coverPath: { type: "string", description: "可选：封面图片绝对路径" },
          declareOriginal: {
            type: "boolean",
            description: "可选：是否声明原创",
          },
          douyinSyncTargets: {
            type: "array",
            items: { type: "string", enum: [...DOUYIN_SYNC_TARGETS] },
            description: "可选：抖音同步目标",
          },
          scheduledAt: {
            type: "string",
            description: "可选：平台定时发布时间（ISO 8601 字符串）",
          },
        },
        required: ["title", "mediaPaths", "accountIds"],
      },
      requiresConfirm: false,
      async run(args, service) {
        const title = requireString(args, "title");
        const type = optionalEnum(args, "type", CONTENT_TYPES) ?? "video";
        const description = optionalString(args, "description") ?? "";
        const rawTopics = optionalStringArray(args, "topics") ?? [];
        const topics = rawTopics
          .map((topic) => topic.replace(/^#+/, "").trim())
          .filter(Boolean);
        const mediaPaths = requireStringArray(args, "mediaPaths");
        for (const mediaPath of mediaPaths) {
          if (!path.isAbsolute(mediaPath)) {
            throw new ToolInputError("mediaPaths 必须是本机绝对路径：" + mediaPath);
          }
        }
        const accountIds = Array.from(
          new Set(requireStringArray(args, "accountIds")),
        );
        const accounts = service.listAccounts();
        const missing = accountIds.filter(
          (id) => !accounts.some((account) => account.id === id),
        );
        if (missing.length > 0) {
          throw new ToolInputError(
            "以下账号不存在：" +
              missing.join("、") +
              "（可用账号：" +
              (accounts.map((account) => `${account.id}(${account.platform})`).join("、") || "无") +
              "）",
          );
        }
        const coverPath = optionalString(args, "coverPath");
        const declareOriginalRaw = args.declareOriginal;
        if (
          declareOriginalRaw !== undefined &&
          typeof declareOriginalRaw !== "boolean"
        ) {
          throw new ToolInputError("参数 declareOriginal 必须是布尔值");
        }
        const douyinSyncTargetsRaw = args.douyinSyncTargets;
        let douyinSyncTargets: PublishDraft["douyinSyncTargets"];
        if (douyinSyncTargetsRaw !== undefined) {
          if (
            !Array.isArray(douyinSyncTargetsRaw) ||
            douyinSyncTargetsRaw.some(
              (item) => !DOUYIN_SYNC_TARGETS.includes(item as never),
            )
          ) {
            throw new ToolInputError(
              `参数 douyinSyncTargets 只能是：${DOUYIN_SYNC_TARGETS.join("、")}`,
            );
          }
          douyinSyncTargets = douyinSyncTargetsRaw as PublishDraft["douyinSyncTargets"];
        }
        const scheduledAt = optionalString(args, "scheduledAt");
        if (scheduledAt && Number.isNaN(Date.parse(scheduledAt))) {
          throw new ToolInputError("参数 scheduledAt 必须是合法的日期时间字符串");
        }
        const input: Omit<PublishDraft, "id" | "createdAt"> = {
          type,
          title,
          description,
          topics,
          mediaPaths,
          accountIds,
          ...(coverPath ? { coverPath } : {}),
          ...(declareOriginalRaw !== undefined
            ? { declareOriginal: declareOriginalRaw }
            : {}),
          ...(douyinSyncTargets ? { douyinSyncTargets } : {}),
          ...(scheduledAt ? { scheduledAt } : {}),
        };
        const before = new Set(service.listDrafts().map((item) => item.id));
        const data = await service.createDraft(input);
        const draft = data.drafts.find((item) => !before.has(item.id));
        const tasks = draft
          ? data.tasks.filter((task) => task.draftId === draft.id)
          : [];
        return {
          ok: true,
          draft,
          tasks,
          hint: "草稿已创建但尚未发布。可先调用 publish_draft 并传 dryRun: true 预览，再经用户确认后传 confirm: true 发布。",
        };
      },
    },
    {
      name: "list_tasks",
      title: "列出发布任务",
      description: "列出发布任务，可按草稿、账号或状态筛选。",
      kind: "read",
      inputSchema: {
        type: "object",
        properties: {
          draftId: { type: "string", description: "可选：按草稿 id 筛选" },
          accountId: { type: "string", description: "可选：按账号 id 筛选" },
          status: {
            type: "string",
            enum: [...TASK_STATUSES],
            description: "可选：按任务状态筛选",
          },
          limit: {
            type: "integer",
            description: "最多返回条数，默认 100",
          },
        },
      },
      requiresConfirm: false,
      async run(args, service) {
        const draftId = optionalString(args, "draftId");
        const accountId = optionalString(args, "accountId");
        const status = optionalEnum(args, "status", TASK_STATUSES);
        const rawLimit = args.limit;
        let limit = 100;
        if (rawLimit !== undefined && rawLimit !== null) {
          if (
            typeof rawLimit !== "number" ||
            !Number.isInteger(rawLimit) ||
            rawLimit <= 0
          ) {
            throw new ToolInputError("参数 limit 必须是正整数");
          }
          limit = Math.min(rawLimit, 500);
        }
        return service
          .listTasks()
          .filter(
            (task) =>
              (!draftId || task.draftId === draftId) &&
              (!accountId || task.accountId === accountId) &&
              (!status || task.status === status),
          )
          .slice(0, limit);
      },
    },
    {
      name: "get_task",
      title: "查看任务详情",
      description: "按任务 id 查看发布任务状态与消息。",
      kind: "read",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "任务 id" },
        },
        required: ["taskId"],
      },
      requiresConfirm: false,
      async run(args, service) {
        const taskId = requireString(args, "taskId");
        const task = service.getTask(taskId);
        if (!task) throw new Error("任务不存在：" + taskId);
        return task;
      },
    },
    {
      name: "publish_draft",
      title: "发布草稿",
      description:
        "发布指定草稿：dryRun: true 仅预览将与任务和缺失账号（不执行发布、无需确认）；真实发布会操作浏览器自动发布，必须传 confirm: true。wait: true 等待任务完成，默认 false 在后台启动并立即返回。",
      kind: "execute",
      inputSchema: {
        type: "object",
        properties: {
          draftId: { type: "string", description: "要发布的草稿 id" },
          dryRun: {
            type: "boolean",
            description: "仅预览发布计划，不真正执行",
          },
          wait: {
            type: "boolean",
            description: "是否等待任务完成，默认 false（后台执行）",
          },
          confirm: confirmProperty(),
        },
        required: ["draftId", "confirm"],
      },
      requiresConfirm: true,
      confirmUnlessDryRun: true,
      async run(args, service) {
        const draftId = requireString(args, "draftId");
        const dryRun = optionalBoolean(args, "dryRun", false);
        const wait = optionalBoolean(args, "wait", false);
        if (dryRun) {
          return { dryRun: true, ...service.previewPublish(draftId) };
        }
        if (wait) {
          const data = await service.autoPublish(draftId);
          return {
            ok: true,
            dryRun: false,
            waited: true,
            draftId,
            tasks: data.tasks.filter((task) => task.draftId === draftId),
          };
        }
        const data = service.startAutoPublish(draftId);
        return {
          ok: true,
          dryRun: false,
          waited: false,
          background: true,
          draftId,
          tasks: data.tasks.filter((task) => task.draftId === draftId),
          hint: "发布任务已在后台启动，请用 list_tasks / get_task 查询进度。",
        };
      },
    },
    {
      name: "retry_task",
      title: "重新发布任务",
      description:
        "重新执行一个发布任务（任务或草稿不存在时报错）。真实会操作浏览器，必须传 confirm: true；wait 默认 false。",
      kind: "execute",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "任务 id" },
          wait: {
            type: "boolean",
            description: "是否等待任务完成，默认 false（后台执行）",
          },
          confirm: confirmProperty(),
        },
        required: ["taskId", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const taskId = requireString(args, "taskId");
        const wait = optionalBoolean(args, "wait", false);
        if (wait) {
          const data = await service.retryTask(taskId);
          return {
            ok: true,
            waited: true,
            task: data.tasks.find((task) => task.id === taskId),
          };
        }
        const data = service.startRetryTask(taskId);
        return {
          ok: true,
          waited: false,
          task: data.tasks.find((task) => task.id === taskId),
        };
      },
    },
    {
      name: "open_task",
      title: "打开任务发布页",
      description:
        "在 MultiPublish 中打开该任务对应账号的官方发布页，并把任务标记为需人工处理。必须传 confirm: true。",
      kind: "execute",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "任务 id" },
          confirm: confirmProperty(),
        },
        required: ["taskId", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const taskId = requireString(args, "taskId");
        const data = await service.openTask(taskId);
        return {
          ok: true,
          task: data.tasks.find((task) => task.id === taskId),
          message: "官方发布页已打开，请用户在窗口中检查并完成发布。",
        };
      },
    },
    {
      name: "complete_task",
      title: "标记任务成功",
      description: "手动把任务标记为发布成功。必须传 confirm: true。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "任务 id" },
          confirm: confirmProperty(),
        },
        required: ["taskId", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const taskId = requireString(args, "taskId");
        if (!service.getTask(taskId)) throw new Error("任务不存在：" + taskId);
        const data = await service.completeTask(taskId);
        return { ok: true, task: data.tasks.find((task) => task.id === taskId) };
      },
    },
    {
      name: "fail_task",
      title: "标记任务失败",
      description: "手动把任务标记为失败并记录原因。必须传 confirm: true。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "任务 id" },
          reason: { type: "string", description: "失败原因" },
          confirm: confirmProperty(),
        },
        required: ["taskId", "reason", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const taskId = requireString(args, "taskId");
        const reason = requireString(args, "reason");
        if (!service.getTask(taskId)) throw new Error("任务不存在：" + taskId);
        const data = await service.failTask(taskId, reason);
        return { ok: true, task: data.tasks.find((task) => task.id === taskId) };
      },
    },
    {
      name: "check_app_update",
      title: "检查软件更新",
      description: "检查 MultiPublish 是否有新版本（只读网络请求）。",
      kind: "fetch",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.checkAppUpdate();
      },
    },
    {
      name: "list_plugins",
      title: "列出插件与平台",
      description:
        "查看插件目录中的自定义插件、内置平台清单覆盖状态及加载错误。",
      kind: "read",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return pluginSummary(service);
      },
    },
    {
      name: "reload_plugins",
      title: "重新加载插件",
      description: "从磁盘重新加载全部插件与内置平台配置，使手工改动生效。",
      kind: "other",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        await service.reloadPlugins();
        return { ok: true, ...pluginSummary(service) };
      },
    },
    {
      name: "read_plugin_text",
      title: "读取插件文件",
      description: "读取插件目录中指定 JSON 插件文件的原始文本。",
      kind: "read",
      inputSchema: {
        type: "object",
        properties: {
          fileName: { type: "string", description: "插件文件名，例如 douyin.json" },
        },
        required: ["fileName"],
      },
      requiresConfirm: false,
      async run(args, service) {
        const fileName = pluginFileName(args);
        const text = await service.readPluginText(fileName);
        if (text === undefined) throw new Error("插件文件不存在：" + fileName);
        return { fileName, text };
      },
    },
    {
      name: "check_plugin_updates",
      title: "检查插件更新",
      description: "检查插件 Release 仓库是否有可用更新。",
      kind: "fetch",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.checkPluginUpdates();
      },
    },
    {
      name: "update_remote_plugins",
      title: "更新远程插件",
      description:
        "从插件 Release 仓库下载并应用插件/内置平台清单更新；可传 ids 只更新指定平台，否则更新全部可用项。必须传 confirm: true。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          ids: {
            type: "array",
            items: { type: "string" },
            description: "可选：只更新这些平台/插件 id",
          },
          confirm: confirmProperty(),
        },
        required: ["confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const ids = optionalStringArray(args, "ids");
        return service.updateRemotePlugins(ids);
      },
    },
    {
      name: "import_plugin_text",
      title: "导入插件文本",
      description:
        "把一段 JSON 插件配置文本导入到插件目录（会先校验合法性）。必须传 confirm: true。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "完整 JSON 插件配置文本" },
          fileNameHint: {
            type: "string",
            description: "可选：期望保存的文件名，例如 my-plugin.json",
          },
          confirm: confirmProperty(),
        },
        required: ["text", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const text = requireString(args, "text");
        const fileNameHint = optionalString(args, "fileNameHint");
        return service.importPluginText(
          text,
          fileNameHint && fileNameHint.trim() ? fileNameHint.trim() : undefined,
        );
      },
    },
    {
      name: "save_builtin_plugin",
      title: "保存内置平台清单",
      description:
        "保存内置平台（如 douyin）的自定义插件清单 JSON 以覆盖默认配置。必须传 confirm: true。",
      kind: "edit",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "内置平台 id，例如 douyin" },
          text: { type: "string", description: "完整 JSON 插件清单文本" },
          confirm: confirmProperty(),
        },
        required: ["id", "text", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const id = requireString(args, "id");
        const text = requireString(args, "text");
        return service.saveBuiltinPluginText(id, text);
      },
    },
    {
      name: "reset_builtin_plugin",
      title: "重置内置平台清单",
      description:
        "删除内置平台的自定义覆盖清单，恢复为程序内置默认配置。必须传 confirm: true。",
      kind: "delete",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "内置平台 id，例如 douyin" },
          confirm: confirmProperty(),
        },
        required: ["id", "confirm"],
      },
      requiresConfirm: true,
      async run(args, service) {
        const id = requireString(args, "id");
        return service.resetBuiltinPlugin(id);
      },
    },
    {
      name: "check_page_versions",
      title: "检测平台页面变化",
      description:
        "抓取并比对内置平台页面版本信息，用于判断平台页面是否改版（只读网络请求）。",
      kind: "fetch",
      inputSchema: { type: "object", properties: {} },
      requiresConfirm: false,
      async run(_args, service) {
        return service.checkPageVersions();
      },
    },
  ];
  return tools;
}

let cachedTools: ToolDefinition[] | undefined;
const toolMap = new Map<string, ToolDefinition>();

export function getToolDefinitions(): ToolDefinition[] {
  if (!cachedTools) {
    cachedTools = createTools();
    for (const tool of cachedTools) toolMap.set(tool.name, tool);
  }
  return cachedTools;
}

export function getToolDefinition(name: string): ToolDefinition | undefined {
  getToolDefinitions();
  return toolMap.get(name);
}

export function toolNeedsConfirm(
  tool: ToolDefinition,
  args: Record<string, unknown>,
): boolean {
  return needsConfirmFor(tool, args);
}

export async function executeTool(
  name: string,
  rawArgs: unknown,
  service: AppService,
  options: ExecuteToolOptions = {},
): Promise<unknown> {
  const tool = getToolDefinition(name);
  if (!tool) throw new ToolNotFoundError(name);
  const args = isRecord(rawArgs) ? rawArgs : {};
  if (needsConfirmFor(tool, args) && options.confirmed !== true) {
    if (args.confirm !== true) {
      throw new ToolConfirmationRequiredError(
        tool.name,
        tool.title,
        describeConfirm(tool, args),
      );
    }
  }
  return tool.run(args, service);
}

export function stringifyToolResult(value: unknown, maxChars = 12000): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  if (text.length > maxChars) {
    return text.slice(0, maxChars) + `\n…（输出过长，已截断，共 ${text.length} 字符）`;
  }
  return text;
}
