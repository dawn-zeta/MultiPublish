import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  createMcpServer,
  MCP_LATEST_PROTOCOL_VERSION,
} from "./mcp-server.ts";
import { RpcError, RPC_ERROR_CODES, RpcPeer } from "./rpc.ts";
import {
  createTestService,
  jsonResponse,
  seededData,
  type TestServiceOptions,
} from "./test-helpers.ts";

interface ToolCallResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

function createMcpTestClient(options: TestServiceOptions = {}) {
  const ctx = createTestService(options);
  let server!: RpcPeer;
  const client = new RpcPeer({
    send(message) {
      const copy = structuredClone(message);
      void server.handleMessage(copy);
    },
  });
  server = createMcpServer(
    {
      send(message) {
        const copy = structuredClone(message);
        void client.handleMessage(copy);
      },
    },
    {
      service: ctx.service,
      version: "1.2.3",
      logger: () => undefined,
    },
  );
  return { ...ctx, client, server };
}

function toolText(result: unknown): string {
  const record = result as ToolCallResult;
  assert.equal(record.isError, undefined, "期望工具调用成功");
  assert.equal(record.content[0]?.type, "text");
  const text = record.content[0]?.text;
  assert.equal(typeof text, "string");
  return text as string;
}

function toolJson<T = Record<string, unknown>>(result: unknown): T {
  return JSON.parse(toolText(result)) as T;
}

function toolErrorText(result: unknown): string {
  const record = result as ToolCallResult;
  assert.equal(record.isError, true, "期望工具调用失败");
  assert.equal(record.content[0]?.type, "text");
  const text = record.content[0]?.text;
  assert.equal(typeof text, "string");
  return text as string;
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

test("initialize 协商协议版本，ping 与未知方法", async () => {
  const { client } = createMcpTestClient();
  const supported = (await client.request("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  })) as {
    protocolVersion: string;
    capabilities: { tools: { listChanged: boolean } };
    serverInfo: { name: string; title: string; version: string };
    instructions: string;
  };
  assert.equal(supported.protocolVersion, "2025-03-26");
  assert.equal(supported.capabilities.tools.listChanged, false);
  assert.deepEqual(supported.serverInfo, {
    name: "multipublish",
    title: "MultiPublish",
    version: "1.2.3",
  });
  assert.match(supported.instructions, /MultiPublish/);
  assert.match(supported.instructions, /confirm: true/);

  const unknownVersion = (await client.request("initialize", {
    protocolVersion: "2099-01-01",
  })) as { protocolVersion: string };
  assert.equal(unknownVersion.protocolVersion, MCP_LATEST_PROTOCOL_VERSION);

  const noParams = (await client.request("initialize")) as {
    protocolVersion: string;
  };
  assert.equal(noParams.protocolVersion, MCP_LATEST_PROTOCOL_VERSION);

  assert.deepEqual(await client.request("ping"), {});
  client.notify("notifications/initialized");
  assert.deepEqual(await client.request("ping"), {});

  await assert.rejects(
    client.request("unknown/method"),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.METHOD_NOT_FOUND,
  );
});

test("tools/list 暴露完整工具清单与确认标记", async () => {
  const { client } = createMcpTestClient();
  const result = (await client.request("tools/list")) as {
    tools: Array<{
      name: string;
      title: string;
      description: string;
      inputSchema: {
        type?: string;
        properties?: Record<string, { type?: string }>;
      };
      annotations: {
        title: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
      };
    }>;
  };
  const expectedNames = [
    "get_app_status",
    "list_platforms",
    "list_accounts",
    "add_account",
    "remove_account",
    "show_account_browser",
    "hide_browser",
    "list_drafts",
    "get_draft",
    "create_draft",
    "list_tasks",
    "get_task",
    "publish_draft",
    "retry_task",
    "open_task",
    "complete_task",
    "fail_task",
    "check_app_update",
    "list_plugins",
    "reload_plugins",
    "read_plugin_text",
    "check_plugin_updates",
    "update_remote_plugins",
    "import_plugin_text",
    "save_builtin_plugin",
    "reset_builtin_plugin",
    "check_page_versions",
  ];
  assert.equal(result.tools.length, expectedNames.length);
  assert.deepEqual(
    result.tools.map((tool) => tool.name).sort(),
    [...expectedNames].sort(),
  );
  const byName = new Map(result.tools.map((tool) => [tool.name, tool]));
  for (const tool of result.tools) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.equal(tool.annotations.title, tool.title, tool.name);
    assert.ok(tool.description.length > 0, tool.name);
  }
  const confirmTools = [
    "remove_account",
    "show_account_browser",
    "publish_draft",
    "retry_task",
    "open_task",
    "complete_task",
    "fail_task",
    "update_remote_plugins",
    "import_plugin_text",
    "save_builtin_plugin",
    "reset_builtin_plugin",
  ];
  for (const name of confirmTools) {
    const tool = byName.get(name);
    assert.ok(tool, name);
    assert.equal(tool.inputSchema.properties?.confirm?.type, "boolean", name);
  }
  for (const name of ["get_app_status", "list_accounts", "read_plugin_text"]) {
    assert.equal(byName.get(name)?.inputSchema.properties?.confirm, undefined);
  }

  const status = byName.get("get_app_status");
  assert.ok(status);
  assert.equal(status.annotations.readOnlyHint, true);
  assert.equal(status.annotations.destructiveHint, false);
  assert.equal(status.annotations.idempotentHint, true);
  assert.equal(status.annotations.openWorldHint, false);
  const publish = byName.get("publish_draft");
  assert.ok(publish);
  assert.equal(publish.annotations.readOnlyHint, false);
  assert.equal(publish.annotations.destructiveHint, true);
  assert.equal(publish.annotations.idempotentHint, false);
  const removeAccount = byName.get("remove_account");
  assert.equal(removeAccount?.annotations.destructiveHint, true);
  const checkUpdate = byName.get("check_app_update");
  assert.equal(checkUpdate?.annotations.readOnlyHint, true);
  assert.equal(checkUpdate?.annotations.openWorldHint, true);
});

test("tools/call 只读工具与参数校验", async () => {
  const { client, host } = createMcpTestClient({ data: seededData() });
  const status = toolJson<{
    name: string;
    version: string;
    accounts: number;
    loggedInAccounts: number;
    drafts: number;
    tasks: { total: number; byStatus: Record<string, number> };
    platforms: Array<{ id: string; name: string; custom: boolean }>;
    pluginErrors: unknown[];
  }>(await client.request("tools/call", { name: "get_app_status" }));
  assert.equal(status.name, "MultiPublish");
  assert.equal(status.version, "1.2.3");
  assert.equal(status.accounts, 2);
  assert.equal(status.loggedInAccounts, 2);
  assert.equal(status.drafts, 1);
  assert.deepEqual(status.tasks, { total: 2, byStatus: { pending: 2 } });
  assert.deepEqual(status.platforms, [
    { id: "douyin", name: "抖音", custom: false },
    { id: "kuaishou", name: "快手", custom: false },
  ]);
  assert.deepEqual(status.pluginErrors, []);

  const platforms = toolJson<Array<{ id: string }>>(
    await client.request("tools/call", { name: "list_platforms" }),
  );
  assert.deepEqual(
    platforms.map((item) => item.id),
    ["douyin", "kuaishou"],
  );
  const accounts = toolJson<Array<{ id: string }>>(
    await client.request("tools/call", { name: "list_accounts" }),
  );
  assert.deepEqual(
    accounts.map((item) => item.id),
    ["acc-dy", "acc-ks"],
  );
  const drafts = toolJson<Array<{ id: string }>>(
    await client.request("tools/call", { name: "list_drafts" }),
  );
  assert.deepEqual(
    drafts.map((item) => item.id),
    ["draft-1"],
  );
  const draft = toolJson<{ id: string; title: string }>(
    await client.request("tools/call", {
      name: "get_draft",
      arguments: { draftId: "draft-1" },
    }),
  );
  assert.equal(draft.title, "测试视频");
  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "get_draft",
        arguments: { draftId: "missing" },
      }),
    ),
    "执行失败：发布内容不存在：missing",
  );

  const filteredTasks = toolJson<Array<{ id: string }>>(
    await client.request("tools/call", {
      name: "list_tasks",
      arguments: { status: "pending", limit: 1 },
    }),
  );
  assert.equal(filteredTasks.length, 1);
  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "list_tasks",
        arguments: { status: "bad" },
      }),
    ),
    "执行失败：参数 status 只能是：pending、opening、uploading、publishing、manual_required、success、failed",
  );
  const task = toolJson<{ id: string }>(
    await client.request("tools/call", {
      name: "get_task",
      arguments: { taskId: "task-1" },
    }),
  );
  assert.equal(task.id, "task-1");

  const pluginText = toolJson<{ fileName: string; text: string }>(
    await client.request("tools/call", {
      name: "read_plugin_text",
      arguments: { fileName: "douyin.json" },
    }),
  );
  assert.deepEqual(pluginText, {
    fileName: "douyin.json",
    text: '{"id":"douyin"}',
  });
  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "read_plugin_text",
        arguments: { fileName: "../evil.json" },
      }),
    ),
    "执行失败：fileName 只能是插件目录内的文件名",
  );
  const plugins = toolJson<{
    platforms: unknown[];
    plugins: unknown[];
    builtins: unknown[];
    errors: unknown[];
  }>(await client.request("tools/call", { name: "list_plugins" }));
  assert.equal(plugins.platforms.length, 2);
  assert.deepEqual(plugins.errors, []);
  const reloaded = toolJson<{ ok: boolean; platforms: unknown[] }>(
    await client.request("tools/call", { name: "reload_plugins" }),
  );
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.platforms.length, 2);

  const pluginUpdates = toolJson<{
    ok: boolean;
    unavailable?: boolean;
    error?: string;
  }>(await client.request("tools/call", { name: "check_plugin_updates" }));
  assert.equal(pluginUpdates.ok, false);
  assert.equal(pluginUpdates.unavailable, true);
  assert.match(
    pluginUpdates.error ?? "",
    /插件仓库尚未创建或尚未发布插件版本/,
  );
  assert.equal(
    toolErrorText(
      await client.request("tools/call", { name: "check_page_versions" }),
    ),
    "执行失败：未在测试中配置 checkPageVersions",
  );
  assert.deepEqual(host.calls, []);

  await assert.rejects(
    client.request("tools/call", { name: "no_such_tool", arguments: {} }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS &&
      error.message === "未知工具：no_such_tool",
  );
  await assert.rejects(
    client.request("tools/call"),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS,
  );
  await assert.rejects(
    client.request("tools/call", { arguments: {} }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS,
  );
  await assert.rejects(
    client.request("tools/call", { name: "list_accounts", arguments: "bad" }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS,
  );
});

test("publish_draft 的 dryRun、confirm 与 wait 语义", async () => {
  const { client, host } = createMcpTestClient({ data: seededData() });

  const dryRun = toolJson<{
    dryRun: boolean;
    draftId: string;
    title: string;
    taskCount: number;
    tasks: Array<{ id: string; accountName: string; platformName: string }>;
    missingAccounts: string[];
  }>(
    await client.request("tools/call", {
      name: "publish_draft",
      arguments: { draftId: "draft-1", dryRun: true },
    }),
  );
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.draftId, "draft-1");
  assert.equal(dryRun.title, "测试视频");
  assert.equal(dryRun.taskCount, 2);
  assert.deepEqual(dryRun.missingAccounts, []);
  assert.deepEqual(
    dryRun.tasks.map((item) => item.accountName).sort(),
    ["快手账号", "抖音账号"],
  );
  assert.equal(host.calls.length, 0);

  const confirmError = toolErrorText(
    await client.request("tools/call", {
      name: "publish_draft",
      arguments: { draftId: "draft-1" },
    }),
  );
  assert.match(confirmError, /操作「发布草稿」需要二次确认（draftId=draft-1）/);
  assert.match(confirmError, /confirm: true/);
  assert.match(confirmError, /dryRun: true/);
  assert.equal(host.calls.length, 0);

  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "publish_draft",
        arguments: { draftId: "draft-1", confirm: true, dryRun: "yes" },
      }),
    ),
    "执行失败：参数 dryRun 必须是布尔值",
  );
  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "publish_draft",
        arguments: { draftId: "missing", dryRun: true },
      }),
    ),
    "执行失败：发布内容不存在",
  );

  const published = toolJson<{
    ok: boolean;
    dryRun: boolean;
    waited: boolean;
    draftId: string;
    tasks: Array<{ id: string; status: string; message: string }>;
  }>(
    await client.request("tools/call", {
      name: "publish_draft",
      arguments: { draftId: "draft-1", confirm: true, wait: true },
    }),
  );
  assert.equal(published.ok, true);
  assert.equal(published.dryRun, false);
  assert.equal(published.waited, true);
  assert.equal(published.draftId, "draft-1");
  assert.equal(published.tasks.length, 2);
  for (const task of published.tasks) {
    assert.equal(task.status, "success");
    assert.match(task.message, /^发布成功：/);
  }
  assert.deepEqual(
    host.calls.filter((call) => call.startsWith("auto:")).sort(),
    ["auto:acc-dy", "auto:acc-ks"],
  );

  // 后台发布：立即返回 background: true，任务稍后完成
  const background = createMcpTestClient({ data: seededData() });
  const started = toolJson<{
    ok: boolean;
    waited: boolean;
    background: boolean;
    tasks: Array<{ id: string }>;
  }>(
    await background.client.request("tools/call", {
      name: "publish_draft",
      arguments: { draftId: "draft-1", confirm: true },
    }),
  );
  assert.equal(started.ok, true);
  assert.equal(started.waited, false);
  assert.equal(started.background, true);
  assert.equal(started.tasks.length, 2);
  await waitUntil(
    () =>
      background.store.data.tasks.every((task) => task.status === "success"),
    "后台发布完成",
  );
});

test("写工具二次确认与账号、草稿、任务、插件操作", async () => {
  const { client, host, store } = createMcpTestClient({
    data: seededData(),
  });
  const videoPath = path.resolve("videos", "new.mp4");

  const added = toolJson<{
    ok: boolean;
    account: { id: string; platform: string; loginStatus: string };
    hint: string;
  }>(
    await client.request("tools/call", {
      name: "add_account",
      arguments: { platform: "douyin" },
    }),
  );
  assert.equal(added.ok, true);
  assert.equal(added.account.id, "id-1");
  assert.equal(added.account.platform, "douyin");
  assert.equal(added.account.loginStatus, "checking");
  assert.match(added.hint, /用户本人/);
  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "add_account",
        arguments: { platform: "unknown" },
      }),
    ),
    /未知平台或插件未安装：unknown/,
  );

  const removeError = toolErrorText(
    await client.request("tools/call", {
      name: "remove_account",
      arguments: { accountId: "id-1" },
    }),
  );
  assert.match(removeError, /操作「删除账号」需要二次确认（accountId=id-1）/);
  const removed = toolJson<{
    ok: boolean;
    removedAccountId: string;
    accounts: Array<{ id: string }>;
  }>(
    await client.request("tools/call", {
      name: "remove_account",
      arguments: { accountId: "id-1", confirm: true },
    }),
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.removedAccountId, "id-1");
  assert.deepEqual(
    removed.accounts.map((item) => item.id),
    ["acc-dy", "acc-ks"],
  );
  assert.ok(host.calls.includes("remove:id-1"));

  assert.equal(
    toolErrorText(
      await client.request("tools/call", {
        name: "create_draft",
        arguments: {
          title: "相对路径",
          mediaPaths: ["relative.mp4"],
          accountIds: ["acc-dy"],
        },
      }),
    ),
    "执行失败：mediaPaths 必须是本机绝对路径：relative.mp4",
  );
  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "create_draft",
        arguments: {
          title: "缺少账号",
          mediaPaths: [videoPath],
          accountIds: ["acc-dy", "ghost"],
        },
      }),
    ),
    /以下账号不存在：ghost/,
  );
  const created = toolJson<{
    ok: boolean;
    draft: {
      id: string;
      title: string;
      topics: string[];
      type: string;
      coverPath?: string;
    };
    tasks: Array<{ id: string; accountId: string; status: string }>;
    hint: string;
  }>(
    await client.request("tools/call", {
      name: "create_draft",
      arguments: {
        title: "新视频",
        description: "新简介",
        topics: ["#话题", " 标签 "],
        mediaPaths: [videoPath],
        accountIds: ["acc-dy"],
      },
    }),
  );
  assert.equal(created.ok, true);
  assert.equal(created.draft.title, "新视频");
  assert.deepEqual(created.draft.topics, ["话题", "标签"]);
  assert.equal(created.draft.type, "video");
  assert.equal(
    created.draft.coverPath,
    "/fake/covers/" + videoPath.length + ".jpg",
  );
  assert.equal(created.tasks.length, 1);
  assert.equal(created.tasks[0].accountId, "acc-dy");
  assert.equal(created.tasks[0].status, "pending");
  assert.match(created.hint, /dryRun: true/);
  assert.equal(store.data.drafts.length, 2);

  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "show_account_browser",
        arguments: { accountId: "acc-dy" },
      }),
    ),
    /需要二次确认/,
  );
  const shown = toolJson<{ ok: boolean; message: string }>(
    await client.request("tools/call", {
      name: "show_account_browser",
      arguments: { accountId: "acc-dy", target: "publish", confirm: true },
    }),
  );
  assert.equal(shown.ok, true);
  assert.match(shown.message, /用户本人/);
  assert.ok(host.calls.includes("show:acc-dy:publish"));
  assert.deepEqual(
    toolJson(
      await client.request("tools/call", { name: "hide_browser" }),
    ),
    { ok: true },
  );
  assert.ok(host.calls.includes("hide"));

  const opened = toolJson<{
    ok: boolean;
    task: { status: string; message: string };
    message: string;
  }>(
    await client.request("tools/call", {
      name: "open_task",
      arguments: { taskId: "task-1", confirm: true },
    }),
  );
  assert.equal(opened.ok, true);
  assert.equal(opened.task.status, "manual_required");
  assert.equal(opened.task.message, "官方发布页已打开，请检查并完成发布");
  assert.match(opened.message, /用户在窗口中/);

  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "fail_task",
        arguments: { taskId: "task-2", reason: "素材问题" },
      }),
    ),
    /需要二次确认/,
  );
  const failed = toolJson<{ ok: boolean; task: { status: string; message: string } }>(
    await client.request("tools/call", {
      name: "fail_task",
      arguments: { taskId: "task-2", reason: "素材问题", confirm: true },
    }),
  );
  assert.equal(failed.ok, true);
  assert.equal(failed.task.status, "failed");
  assert.equal(failed.task.message, "素材问题");

  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "complete_task",
        arguments: { taskId: "task-2" },
      }),
    ),
    /需要二次确认/,
  );
  const completed = toolJson<{ ok: boolean; task: { status: string; message: string } }>(
    await client.request("tools/call", {
      name: "complete_task",
      arguments: { taskId: "task-2", confirm: true },
    }),
  );
  assert.equal(completed.ok, true);
  assert.equal(completed.task.status, "success");
  assert.equal(completed.task.message, "发布成功");

  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "retry_task",
        arguments: { taskId: "task-2" },
      }),
    ),
    /需要二次确认/,
  );
  const retried = toolJson<{ ok: boolean; waited: boolean; task: { status: string; message: string } }>(
    await client.request("tools/call", {
      name: "retry_task",
      arguments: { taskId: "task-2", wait: true, confirm: true },
    }),
  );
  assert.equal(retried.ok, true);
  assert.equal(retried.waited, true);
  assert.equal(retried.task.status, "success");
  assert.equal(retried.task.message, "发布成功：acc-ks");

  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "import_plugin_text",
        arguments: { text: "{}" },
      }),
    ),
    /需要二次确认/,
  );
  assert.deepEqual(
    toolJson(
      await client.request("tools/call", {
        name: "import_plugin_text",
        arguments: {
          text: "{}",
          fileNameHint: " demo.json ",
          confirm: true,
        },
      }),
    ),
    { ok: true, message: "已导入：demo.json" },
  );
  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "save_builtin_plugin",
        arguments: { id: "douyin", text: "{}" },
      }),
    ),
    /需要二次确认/,
  );
  assert.deepEqual(
    toolJson(
      await client.request("tools/call", {
        name: "save_builtin_plugin",
        arguments: { id: "douyin", text: "{}", confirm: true },
      }),
    ),
    { ok: true, message: "已保存" },
  );
  assert.match(
    toolErrorText(
      await client.request("tools/call", {
        name: "reset_builtin_plugin",
        arguments: { id: "douyin" },
      }),
    ),
    /需要二次确认/,
  );
  assert.deepEqual(
    toolJson(
      await client.request("tools/call", {
        name: "reset_builtin_plugin",
        arguments: { id: "douyin", confirm: true },
      }),
    ),
    { ok: true, message: "已重置" },
  );
});
