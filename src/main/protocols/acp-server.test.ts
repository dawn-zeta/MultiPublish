import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import type { FetchInitLike, FetchLike } from "../app-service.ts";
import { createAcpAgent } from "./acp-server.ts";
import {
  RpcError,
  RPC_ERROR_CODES,
  RpcPeer,
  type RpcCallContext,
} from "./rpc.ts";
import {
  createTestService,
  jsonResponse,
  seededData,
  type TestServiceOptions,
} from "./test-helpers.ts";

interface SessionUpdateParams {
  sessionId: string;
  update: Record<string, unknown> & { sessionUpdate?: string };
}

interface PermissionParams {
  sessionId: string;
  toolCall: {
    toolCallId: string;
    title?: string;
    kind?: string;
    status?: string;
    rawInput?: Record<string, unknown>;
  };
  options: Array<{ optionId: string; name?: string; kind?: string }>;
}

type PermissionHandler = (
  params: PermissionParams,
  context: RpcCallContext,
) => unknown;

interface ChatMessage {
  role: string;
  content?: unknown;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

interface ChatRequestBody {
  model: string;
  stream: boolean;
  tool_choice: string;
  messages: ChatMessage[];
  tools: Array<{
    type: string;
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  }>;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForValue<T>(
  getValue: () => T | undefined,
  label: string,
  timeoutMs = 2000,
): Promise<T> {
  const start = Date.now();
  while (true) {
    const value = getValue();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error("等待超时：" + label);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function llmEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    MULTIPUBLISH_ACP_LLM_BASE_URL: "https://llm.example.test/v1/",
    MULTIPUBLISH_ACP_LLM_API_KEY: "sk-test",
    MULTIPUBLISH_ACP_LLM_MODEL: "test-model",
    ...overrides,
  };
}

function createAcpTestClient(
  options: {
    serviceOptions?: TestServiceOptions;
    env?: Record<string, string | undefined>;
    fetchImpl?: FetchLike;
  } = {},
) {
  const ctx = createTestService(options.serviceOptions ?? {});
  const updates: SessionUpdateParams[] = [];
  const permissions: PermissionParams[] = [];
  const fetchCalls: Array<{ url: string; init?: FetchInitLike }> = [];
  const outerFetch: FetchLike = async (url, init) => {
    fetchCalls.push({ url, init });
    if (options.fetchImpl) return options.fetchImpl(url, init);
    return jsonResponse({}, { status: 404 });
  };
  let permissionHandler: PermissionHandler = () => ({
    outcome: { outcome: "selected", optionId: "allow" },
  });
  let agent!: RpcPeer;
  const client = new RpcPeer({
    send(message) {
      const copy = structuredClone(message);
      void agent.handleMessage(copy);
    },
  });
  client.onNotification("session/update", (params) => {
    updates.push(params as SessionUpdateParams);
  });
  client.onRequest("session/request_permission", async (params, context) => {
    const typed = params as PermissionParams;
    permissions.push(typed);
    return permissionHandler(typed, context);
  });
  agent = createAcpAgent(
    {
      send(message) {
        const copy = structuredClone(message);
        void client.handleMessage(copy);
      },
    },
    {
      service: ctx.service,
      version: "1.2.3",
      env: options.env ?? {},
      fetchImpl: outerFetch,
      logger: () => undefined,
    },
  );
  return {
    ...ctx,
    client,
    agent,
    updates,
    permissions,
    fetchCalls,
    setPermissionHandler(handler: PermissionHandler) {
      permissionHandler = handler;
    },
  };
}

type AcpClientContext = ReturnType<typeof createAcpTestClient>;

async function openSession(
  ctx: Pick<AcpClientContext, "client" | "updates">,
): Promise<{
  sessionId: string;
  availableCommands: Array<{
    name: string;
    description: string;
    input?: { hint?: string };
  }>;
}> {
  const result = (await ctx.client.request("session/new", {
    cwd: os.tmpdir(),
    mcpServers: [],
  })) as { sessionId: string };
  assert.match(result.sessionId, /^mp-/);
  const commandUpdate = await waitForValue(
    () =>
      ctx.updates.find(
        (item) =>
          item.sessionId === result.sessionId &&
          item.update.sessionUpdate === "available_commands_update",
      ),
    "available_commands_update",
  );
  return {
    sessionId: result.sessionId,
    availableCommands: commandUpdate.update.availableCommands as Array<{
      name: string;
      description: string;
      input?: { hint?: string };
    }>,
  };
}

async function promptText(
  client: RpcPeer,
  sessionId: string,
  text: string,
): Promise<{ stopReason: string }> {
  return (await client.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text }],
  })) as { stopReason: string };
}

function agentMessages(ctx: AcpClientContext, sessionId: string): string[] {
  return ctx.updates
    .filter(
      (item) =>
        item.sessionId === sessionId &&
        item.update.sessionUpdate === "agent_message_chunk",
    )
    .map((item) => {
      const content = item.update.content as { text?: string } | undefined;
      return typeof content?.text === "string" ? content.text : "";
    });
}

function lastAgentMessage(ctx: AcpClientContext, sessionId: string): string {
  const messages = agentMessages(ctx, sessionId);
  assert.ok(messages.length > 0, "应至少有 agent_message_chunk");
  return messages[messages.length - 1];
}

function toolUpdates(
  ctx: AcpClientContext,
  sessionId: string,
  toolCallId?: string,
): Array<Record<string, unknown> & { sessionUpdate?: string }> {
  return ctx.updates
    .filter(
      (item) =>
        item.sessionId === sessionId &&
        (item.update.sessionUpdate === "tool_call" ||
          item.update.sessionUpdate === "tool_call_update") &&
        (toolCallId === undefined || item.update.toolCallId === toolCallId),
    )
    .map((item) => item.update);
}

function toolUpdateText(update: Record<string, unknown>): string {
  const content = update.content as
    | Array<{ type?: string; content?: { type?: string; text?: string } }>
    | undefined;
  return content?.[0]?.content?.text ?? "";
}

test("initialize 结构与 protocolVersion 校验", async () => {
  const ctx = createAcpTestClient();
  const init = (await ctx.client.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  })) as {
    protocolVersion: number;
    agentCapabilities: {
      loadSession: boolean;
      promptCapabilities: {
        image: boolean;
        audio: boolean;
        embeddedContext: boolean;
      };
      mcpCapabilities: { http: boolean; sse: boolean };
      sessionCapabilities: Record<string, unknown>;
    };
    authMethods: unknown[];
    agentInfo: { name: string; title: string; version: string };
  };
  assert.deepEqual(init, {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: false,
      },
      mcpCapabilities: { http: false, sse: false },
      sessionCapabilities: {},
    },
    authMethods: [],
    agentInfo: {
      name: "multipublish",
      title: "MultiPublish",
      version: "1.2.3",
    },
  });
  const noParams = (await ctx.client.request("initialize")) as {
    protocolVersion: number;
  };
  assert.equal(noParams.protocolVersion, 1);

  for (const bad of [0, -1, 1.5, "1", null]) {
    await assert.rejects(
      ctx.client.request("initialize", { protocolVersion: bad }),
      (error: unknown) =>
        error instanceof RpcError &&
        error.code === RPC_ERROR_CODES.INVALID_PARAMS,
      String(bad),
    );
  }
  assert.deepEqual(await ctx.client.request("authenticate", {}), {});
});

test("session/new 校验 cwd 并下发可用命令列表", async () => {
  const ctx = createAcpTestClient();
  await assert.rejects(
    ctx.client.request("session/new", { cwd: "relative/path" }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS &&
      error.message === "cwd 必须是绝对路径",
  );
  await assert.rejects(
    ctx.client.request("session/new", { cwd: "   " }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS,
  );
  await assert.rejects(
    ctx.client.request("session/new", {}),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS,
  );

  const first = await openSession(ctx);
  assert.deepEqual(
    first.availableCommands.map((item) => item.name),
    [
      "help",
      "status",
      "platforms",
      "accounts",
      "drafts",
      "tasks",
      "plugins",
      "publish",
    ],
  );
  const tasksCommand = first.availableCommands.find(
    (item) => item.name === "tasks",
  );
  assert.equal(tasksCommand?.input?.hint, "[draftId|status]");
  const publishCommand = first.availableCommands.find(
    (item) => item.name === "publish",
  );
  assert.equal(
    publishCommand?.input?.hint,
    "<draftId> [--dry-run|--confirm] [--no-wait]",
  );
  assert.match(publishCommand?.description ?? "", /--confirm/);
  const second = await openSession(ctx);
  assert.notEqual(second.sessionId, first.sessionId);
});

test("斜杠命令：help、status、筛选任务、未知命令与无模型提示", async () => {
  const ctx = createAcpTestClient({ serviceOptions: { data: seededData() } });
  const { sessionId } = await openSession(ctx);

  const helpResult = await promptText(ctx.client, sessionId, "/help");
  assert.equal(helpResult.stopReason, "end_turn");
  assert.match(lastAgentMessage(ctx, sessionId), /MultiPublish ACP 可用命令/);
  assert.match(lastAgentMessage(ctx, sessionId), /\/publish <draftId>/);

  const statusResult = await promptText(ctx.client, sessionId, "/status");
  assert.equal(statusResult.stopReason, "end_turn");
  const statusMessage = lastAgentMessage(ctx, sessionId);
  assert.ok(statusMessage.startsWith("/status 结果：\n"));
  const statusPayload = JSON.parse(
    statusMessage.slice("/status 结果：\n".length),
  ) as {
    version: string;
    accounts: number;
    drafts: number;
    tasks: { total: number };
  };
  assert.equal(statusPayload.version, "1.2.3");
  assert.equal(statusPayload.accounts, 2);
  assert.equal(statusPayload.drafts, 1);
  assert.equal(statusPayload.tasks.total, 2);
  const statusToolCalls = toolUpdates(ctx, sessionId).filter(
    (item) => item.name === "get_app_status" || item.status === "completed",
  );
  assert.ok(statusToolCalls.some((item) => item.sessionUpdate === "tool_call"));
  assert.ok(
    statusToolCalls.some(
      (item) =>
        item.sessionUpdate === "tool_call_update" &&
        item.status === "completed",
    ),
  );

  await promptText(ctx.client, sessionId, "/accounts");
  assert.ok(lastAgentMessage(ctx, sessionId).startsWith("/accounts 结果："));
  assert.match(lastAgentMessage(ctx, sessionId), /acc-dy/);

  await promptText(ctx.client, sessionId, "/tasks pending");
  const pendingMessage = lastAgentMessage(ctx, sessionId);
  assert.ok(pendingMessage.startsWith("/tasks 结果："));
  const pendingCalls = toolUpdates(ctx, sessionId).filter(
    (item) => item.name === "list_tasks",
  );
  assert.deepEqual(pendingCalls[0]?.rawInput, { status: "pending" });

  await promptText(ctx.client, sessionId, "/tasks draft-1");
  const draftTasksCalls = toolUpdates(ctx, sessionId).filter(
    (item) => item.name === "list_tasks",
  );
  assert.deepEqual(draftTasksCalls.at(-1)?.rawInput, { draftId: "draft-1" });
  assert.match(lastAgentMessage(ctx, sessionId), /task-1/);

  const unknown = await promptText(ctx.client, sessionId, "/nope");
  assert.equal(unknown.stopReason, "end_turn");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "未知命令 /nope，使用 /help 查看可用命令。",
  );

  const noLlm = await promptText(ctx.client, sessionId, "你好");
  assert.equal(noLlm.stopReason, "end_turn");
  const noLlmMessage = lastAgentMessage(ctx, sessionId);
  assert.match(noLlmMessage, /当前会话未配置自然语言模型/);
  assert.match(noLlmMessage, /MULTIPUBLISH_ACP_LLM_BASE_URL/);

  const empty = (await ctx.client.request("session/prompt", {
    sessionId,
    prompt: [],
  })) as { stopReason: string };
  assert.equal(empty.stopReason, "end_turn");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "请输入文本内容，或使用 /help 查看内置命令。",
  );

  await assert.rejects(
    ctx.client.request("session/prompt", {
      sessionId: "mp-missing",
      prompt: [{ type: "text", text: "/help" }],
    }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.RESOURCE_NOT_FOUND,
  );
  await assert.rejects(
    ctx.client.request("session/prompt", {
      sessionId,
      prompt: "bad",
    }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS &&
      error.message === "prompt 必须是内容块数组",
  );
});

test("斜杠 /publish 默认预览与参数校验", async () => {
  const ctx = createAcpTestClient({ serviceOptions: { data: seededData() } });
  const { sessionId } = await openSession(ctx);

  await promptText(ctx.client, sessionId, "/publish");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]",
  );

  await promptText(ctx.client, sessionId, "/publish draft-1 --confirm --dry-run");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "--confirm 与 --dry-run 不能同时使用。",
  );

  await promptText(ctx.client, sessionId, "/publish draft-1 --bad");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "未知参数 --bad。用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]",
  );

  await promptText(ctx.client, sessionId, "/publish draft-1 extra");
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]",
  );

  await promptText(ctx.client, sessionId, "/publish missing --dry-run");
  assert.equal(lastAgentMessage(ctx, sessionId), "预览失败：发布内容不存在");

  const preview = await promptText(ctx.client, sessionId, "/publish draft-1");
  assert.equal(preview.stopReason, "end_turn");
  const previewMessage = lastAgentMessage(ctx, sessionId);
  assert.ok(previewMessage.startsWith("发布预览（未真正发布）：\n"));
  assert.match(previewMessage, /"dryRun": true/);
  assert.match(previewMessage, /"draftId": "draft-1"/);
  assert.match(
    previewMessage,
    /确认无误后请使用 \/publish draft-1 --confirm 真实发布（会再次请求你确认）。/,
  );
  assert.equal(ctx.permissions.length, 0);
  assert.deepEqual(ctx.host.calls, []);
  const previewToolCalls = toolUpdates(ctx, sessionId);
  const publishCall = previewToolCalls
    .filter(
      (item) =>
        item.sessionUpdate === "tool_call" && item.name === "publish_draft",
    )
    .at(-1);
  assert.ok(publishCall);
  assert.equal(publishCall.status, "in_progress");
  assert.deepEqual(publishCall.rawInput, {
    draftId: "draft-1",
    dryRun: true,
    wait: true,
  });
  assert.ok(
    previewToolCalls.some(
      (item) =>
        item.sessionUpdate === "tool_call_update" &&
        item.toolCallId === publishCall.toolCallId &&
        item.status === "completed",
    ),
  );
});

test("斜杠 /publish --confirm 经权限允许后执行真实发布", async () => {
  const ctx = createAcpTestClient({ serviceOptions: { data: seededData() } });
  const { sessionId } = await openSession(ctx);
  const result = await promptText(
    ctx.client,
    sessionId,
    "/publish draft-1 --confirm",
  );
  assert.equal(result.stopReason, "end_turn");
  assert.equal(ctx.permissions.length, 1);
  const permission = ctx.permissions[0];
  assert.equal(permission.sessionId, sessionId);
  assert.equal(permission.toolCall.title, "发布草稿");
  assert.deepEqual(permission.options, [
    { optionId: "allow", name: "允许执行", kind: "allow_once" },
    { optionId: "reject", name: "拒绝", kind: "reject_once" },
  ]);
  assert.deepEqual(permission.toolCall.rawInput, {
    draftId: "draft-1",
    dryRun: false,
    wait: true,
  });
  const calls = toolUpdates(ctx, sessionId, permission.toolCall.toolCallId);
  assert.equal(calls[0]?.sessionUpdate, "tool_call");
  assert.equal(calls[0]?.status, "pending");
  assert.equal(calls[0]?.kind, "execute");
  assert.ok(
    calls.some(
      (item) =>
        item.sessionUpdate === "tool_call_update" &&
        item.status === "in_progress",
    ),
  );
  const completed = calls.find(
    (item) =>
      item.sessionUpdate === "tool_call_update" && item.status === "completed",
  );
  assert.ok(completed);
  assert.match(toolUpdateText(completed), /发布成功：acc-dy/);

  const message = lastAgentMessage(ctx, sessionId);
  assert.ok(message.startsWith("发布结果：\n"));
  assert.match(message, /"waited": true/);
  assert.match(message, /发布成功：acc-ks/);
  assert.deepEqual(
    ctx.host.calls.filter((call) => call.startsWith("auto:")).sort(),
    ["auto:acc-dy", "auto:acc-ks"],
  );
  assert.ok(
    ctx.store.data.tasks.every((task) => task.status === "success"),
  );
});

test("斜杠 /publish --confirm 拒绝、取消与权限请求失败时不会执行发布", async () => {
  const ctx = createAcpTestClient({ serviceOptions: { data: seededData() } });
  const { sessionId } = await openSession(ctx);

  ctx.setPermissionHandler(() => ({
    outcome: { outcome: "selected", optionId: "reject" },
  }));
  const rejected = await promptText(
    ctx.client,
    sessionId,
    "/publish draft-1 --confirm",
  );
  assert.equal(rejected.stopReason, "end_turn");
  assert.equal(ctx.permissions.length, 1);
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "发布未执行：用户拒绝执行该操作",
  );
  const rejectedUpdate = toolUpdates(
    ctx,
    sessionId,
    ctx.permissions[0].toolCall.toolCallId,
  ).find(
    (item) =>
      item.sessionUpdate === "tool_call_update" && item.status === "failed",
  );
  assert.equal(toolUpdateText(rejectedUpdate ?? {}), "用户拒绝执行该操作");
  assert.deepEqual(ctx.host.calls, []);

  ctx.setPermissionHandler(() => ({ outcome: { outcome: "cancelled" } }));
  await promptText(ctx.client, sessionId, "/publish draft-1 --confirm");
  assert.equal(ctx.permissions.length, 2);
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "发布未执行：用户拒绝执行该操作",
  );
  assert.deepEqual(ctx.host.calls, []);

  ctx.setPermissionHandler(() => {
    throw new Error("客户端权限面板异常");
  });
  await promptText(ctx.client, sessionId, "/publish draft-1 --confirm");
  assert.equal(ctx.permissions.length, 3);
  assert.equal(
    lastAgentMessage(ctx, sessionId),
    "发布未执行：请求用户确认失败：客户端权限面板异常",
  );
  const failedUpdate = toolUpdates(
    ctx,
    sessionId,
    ctx.permissions[2].toolCall.toolCallId,
  ).find(
    (item) =>
      item.sessionUpdate === "tool_call_update" && item.status === "failed",
  );
  assert.equal(
    toolUpdateText(failedUpdate ?? {}),
    "请求用户确认失败：客户端权限面板异常",
  );
  assert.deepEqual(ctx.host.calls, []);
  assert.ok(
    ctx.store.data.tasks.every((task) => task.status === "pending"),
  );
});

test("取消等待中的权限请求返回 cancelled，并保护同会话并发", async () => {
  const ctx = createAcpTestClient({ serviceOptions: { data: seededData() } });
  const { sessionId } = await openSession(ctx);
  const pendingPermission = deferred<unknown>();
  ctx.setPermissionHandler(() => pendingPermission.promise);

  const firstPrompt = ctx.client.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "/publish draft-1 --confirm" }],
  }) as Promise<{ stopReason: string }>;
  await waitForValue(
    () => (ctx.permissions.length === 1 ? true : undefined),
    "权限请求到达客户端",
  );

  await assert.rejects(
    ctx.client.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "/status" }],
    }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INTERNAL_ERROR &&
      /已有正在处理的请求/.test(error.message),
  );

  ctx.client.notify("session/cancel", { sessionId });
  const firstResult = await firstPrompt;
  assert.equal(firstResult.stopReason, "cancelled");
  assert.equal(
    ctx.host.calls.some((call) => call.startsWith("auto:")),
    false,
  );
  const toolCall = toolUpdates(ctx, sessionId).find(
    (item) => item.sessionUpdate === "tool_call",
  );
  assert.equal(toolCall?.status, "pending");
  assert.equal(
    toolUpdates(ctx, sessionId).some(
      (item) => item.sessionUpdate === "tool_call_update",
    ),
    false,
  );

  // 取消后会话恢复可用
  ctx.setPermissionHandler(() => ({
    outcome: { outcome: "selected", optionId: "allow" },
  }));
  const statusResult = await promptText(ctx.client, sessionId, "/status");
  assert.equal(statusResult.stopReason, "end_turn");
  assert.ok(
    lastAgentMessage(ctx, sessionId).startsWith("/status 结果：\n"),
  );

  assert.deepEqual(
    await ctx.client.request("session/close", { sessionId }),
    {},
  );
  await assert.rejects(
    ctx.client.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: "/help" }],
    }),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.RESOURCE_NOT_FOUND,
  );
  assert.deepEqual(
    await ctx.client.request("session/close", { sessionId: "mp-missing" }),
    {},
  );
});

test("LLM 模式：工具调用循环、接口请求格式与历史消息", async () => {
  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "list_accounts", arguments: "{}" },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        { message: { role: "assistant", content: "共有 2 个账号。" } },
      ],
    },
  ];
  let callIndex = 0;
  const ctx = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv(),
    fetchImpl: async () =>
      jsonResponse(responses[Math.min(callIndex++, responses.length - 1)]),
  });
  const { sessionId } = await openSession(ctx);
  const result = await promptText(ctx.client, sessionId, "我有哪些账号？");
  assert.equal(result.stopReason, "end_turn");

  assert.equal(ctx.fetchCalls.length, 2);
  const firstCall = ctx.fetchCalls[0];
  assert.equal(firstCall.url, "https://llm.example.test/v1/chat/completions");
  assert.equal(firstCall.init?.method, "POST");
  assert.equal(firstCall.init?.headers?.["Content-Type"], "application/json");
  assert.equal(firstCall.init?.headers?.Authorization, "Bearer sk-test");
  const firstBody = JSON.parse(firstCall.init?.body ?? "{}") as ChatRequestBody;
  assert.equal(firstBody.model, "test-model");
  assert.equal(firstBody.stream, false);
  assert.equal(firstBody.tool_choice, "auto");
  assert.equal(firstBody.tools.length, 27);
  const toolNames = firstBody.tools.map((item) => item.function.name);
  assert.ok(toolNames.includes("publish_draft"));
  assert.ok(toolNames.includes("get_app_status"));
  const publishTool = firstBody.tools.find(
    (item) => item.function.name === "publish_draft",
  );
  assert.match(publishTool?.function.description ?? "", /执行前会向用户请求权限确认/);
  const statusTool = firstBody.tools.find(
    (item) => item.function.name === "get_app_status",
  );
  assert.equal(
    (statusTool?.function.parameters as { type?: string }).type,
    "object",
  );
  assert.equal(firstBody.messages[0].role, "system");
  assert.match(String(firstBody.messages[0].content), /MultiPublish/);
  assert.match(String(firstBody.messages[0].content), /当前应用版本：1\.2\.3/);
  assert.deepEqual(firstBody.messages[1], {
    role: "user",
    content: "我有哪些账号？",
  });

  const secondBody = JSON.parse(
    ctx.fetchCalls[1].init?.body ?? "{}",
  ) as ChatRequestBody;
  const assistantCall = secondBody.messages.find(
    (message) => message.role === "assistant" && message.tool_calls?.length,
  );
  assert.ok(assistantCall?.tool_calls);
  assert.deepEqual(assistantCall.tool_calls[0], {
    id: "call_1",
    type: "function",
    function: { name: "list_accounts", arguments: "{}" },
  });
  const toolMessage = secondBody.messages.find(
    (message) => message.role === "tool",
  );
  assert.equal(toolMessage?.tool_call_id, "call_1");
  assert.match(String(toolMessage?.content), /acc-dy/);
  assert.match(String(toolMessage?.content), /抖音账号/);

  const calls = toolUpdates(ctx, sessionId, "call_1");
  const toolCall = calls.find((item) => item.sessionUpdate === "tool_call");
  assert.equal(toolCall?.name, "list_accounts");
  assert.equal(toolCall?.title, "列出账号");
  assert.equal(toolCall?.kind, "read");
  assert.equal(toolCall?.status, "in_progress");
  assert.deepEqual(toolCall?.rawInput, {});
  const completed = calls.find(
    (item) =>
      item.sessionUpdate === "tool_call_update" && item.status === "completed",
  );
  assert.match(toolUpdateText(completed ?? {}), /acc-dy/);
  assert.equal(lastAgentMessage(ctx, sessionId), "共有 2 个账号。");
});

test("LLM 模式：写工具触发 ACP 权限确认并执行发布", async () => {
  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_pub",
                type: "function",
                function: {
                  name: "publish_draft",
                  arguments: JSON.stringify({
                    draftId: "draft-1",
                    wait: true,
                    dryRun: false,
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        { message: { role: "assistant", content: "发布任务已完成。" } },
      ],
    },
  ];
  let callIndex = 0;
  const ctx = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv({
      MULTIPUBLISH_ACP_LLM_BASE_URL:
        "https://llm.example.test/v1/chat/completions",
    }),
    fetchImpl: async () =>
      jsonResponse(responses[Math.min(callIndex++, responses.length - 1)]),
  });
  const { sessionId } = await openSession(ctx);
  const result = await promptText(ctx.client, sessionId, "帮我发布测试视频");
  assert.equal(result.stopReason, "end_turn");

  assert.equal(
    ctx.fetchCalls[0].url,
    "https://llm.example.test/v1/chat/completions",
  );
  assert.equal(ctx.fetchCalls.length, 2);
  assert.equal(ctx.permissions.length, 1);
  const permission = ctx.permissions[0];
  assert.equal(permission.sessionId, sessionId);
  assert.equal(permission.toolCall.toolCallId, "call_pub");
  assert.deepEqual(permission.toolCall.rawInput, {
    draftId: "draft-1",
    wait: true,
    dryRun: false,
  });
  assert.deepEqual(
    permission.options.map((item) => item.kind),
    ["allow_once", "reject_once"],
  );
  const calls = toolUpdates(ctx, sessionId, "call_pub");
  const toolCall = calls.find((item) => item.sessionUpdate === "tool_call");
  assert.equal(toolCall?.status, "pending");
  assert.equal(toolCall?.kind, "execute");
  assert.equal(toolCall?.name, "publish_draft");
  assert.ok(
    calls.some(
      (item) =>
        item.sessionUpdate === "tool_call_update" &&
        item.status === "in_progress",
    ),
  );
  const completed = calls.find(
    (item) =>
      item.sessionUpdate === "tool_call_update" && item.status === "completed",
  );
  assert.match(toolUpdateText(completed ?? {}), /发布成功：acc-dy/);
  assert.deepEqual(
    ctx.host.calls.filter((call) => call.startsWith("auto:")).sort(),
    ["auto:acc-dy", "auto:acc-ks"],
  );
  const secondBody = JSON.parse(
    ctx.fetchCalls[1].init?.body ?? "{}",
  ) as ChatRequestBody;
  const toolMessage = secondBody.messages.find(
    (message) => message.role === "tool",
  );
  assert.equal(toolMessage?.tool_call_id, "call_pub");
  assert.match(String(toolMessage?.content), /发布成功：acc-dy/);
  assert.match(String(toolMessage?.content), /"waited": true/);
  assert.equal(lastAgentMessage(ctx, sessionId), "发布任务已完成。");
});

test("LLM 模式：接口错误、格式错误、网络错误与非法工具调用", async () => {
  const httpError = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv(),
    fetchImpl: async () => jsonResponse("unauthorized", { status: 401 }),
  });
  const httpSession = await openSession(httpError);
  const httpResult = await promptText(httpError.client, httpSession.sessionId, "你好");
  assert.equal(httpResult.stopReason, "end_turn");
  assert.equal(
    lastAgentMessage(httpError, httpSession.sessionId),
    "处理请求失败：大模型接口返回状态码 401：unauthorized",
  );

  const badFormat = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv(),
    fetchImpl: async () => jsonResponse({ foo: "bar" }),
  });
  const badFormatSession = await openSession(badFormat);
  await promptText(badFormat.client, badFormatSession.sessionId, "你好");
  assert.equal(
    lastAgentMessage(badFormat, badFormatSession.sessionId),
    "处理请求失败：大模型返回格式不符合 OpenAI 兼容协议（缺少 choices）",
  );

  const network = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv(),
    fetchImpl: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  });
  const networkSession = await openSession(network);
  await promptText(network.client, networkSession.sessionId, "你好");
  assert.equal(
    lastAgentMessage(network, networkSession.sessionId),
    "处理请求失败：connect ECONNREFUSED",
  );

  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_unknown",
                type: "function",
                function: { name: "no_such_tool", arguments: "{}" },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_bad_args",
                type: "function",
                function: { name: "list_accounts", arguments: "{bad" },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [{ message: { role: "assistant", content: "完成处理。" } }],
    },
  ];
  let callIndex = 0;
  const badCalls = createAcpTestClient({
    serviceOptions: { data: seededData() },
    env: llmEnv(),
    fetchImpl: async () =>
      jsonResponse(responses[Math.min(callIndex++, responses.length - 1)]),
  });
  const badSession = await openSession(badCalls);
  const badResult = await promptText(
    badCalls.client,
    badSession.sessionId,
    "随便试试",
  );
  assert.equal(badResult.stopReason, "end_turn");
  assert.equal(badCalls.fetchCalls.length, 3);
  const unknownUpdate = toolUpdates(
    badCalls,
    badSession.sessionId,
    "call_unknown",
  ).find((item) => item.sessionUpdate === "tool_call");
  assert.equal(unknownUpdate?.status, "failed");
  assert.equal(toolUpdateText(unknownUpdate ?? {}), "未知工具：no_such_tool");
  const badArgsUpdate = toolUpdates(
    badCalls,
    badSession.sessionId,
    "call_bad_args",
  ).find((item) => item.sessionUpdate === "tool_call");
  assert.equal(badArgsUpdate?.status, "failed");
  assert.match(
    toolUpdateText(badArgsUpdate ?? {}),
    /^工具参数不是合法 JSON：\{bad/,
  );
  const thirdBody = JSON.parse(
    badCalls.fetchCalls[2].init?.body ?? "{}",
  ) as ChatRequestBody;
  const toolMessages = thirdBody.messages.filter(
    (message) => message.role === "tool",
  );
  assert.equal(toolMessages.length, 2);
  assert.equal(toolMessages[0].tool_call_id, "call_unknown");
  assert.match(String(toolMessages[0].content), /执行失败：未知工具：no_such_tool/);
  assert.equal(toolMessages[1].tool_call_id, "call_bad_args");
  assert.match(
    String(toolMessages[1].content),
    /执行失败：工具参数不是合法 JSON：\{bad/,
  );
  assert.equal(lastAgentMessage(badCalls, badSession.sessionId), "完成处理。");
  assert.deepEqual(badCalls.host.calls, []);
});
