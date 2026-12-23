import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AppService, FetchLike } from "../app-service.ts";
import {
  RpcError,
  RPC_ERROR_CODES,
  RpcPeer,
  type RpcTransport,
} from "./rpc.ts";
import {
  executeTool,
  getToolDefinition,
  getToolDefinitions,
  stringifyToolResult,
  toolNeedsConfirm,
} from "./tools.ts";

export const ACP_PROTOCOL_VERSION = 1;

const MAX_LLM_STEPS = 8;
const MAX_LLM_HISTORY_MESSAGES = 40;

const TASK_STATUSES = [
  "pending",
  "opening",
  "uploading",
  "publishing",
  "manual_required",
  "success",
  "failed",
] as const;

export interface AcpAgentOptions {
  service: AppService;
  version: string;
  env?: Record<string, string | undefined>;
  fetchImpl: FetchLike;
  logger?: (message: string) => void;
}

type StopReason =
  | "end_turn"
  | "max_tokens"
  | "max_turn_requests"
  | "refusal"
  | "cancelled";

interface AcpSession {
  id: string;
  cwd: string;
  createdAt: string;
  history: LlmMessage[];
  running?: { abort: AbortController };
}

interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: string;
}

type LlmMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: NormalizedToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface LlmConfig {
  endpoint: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

interface ToolRunOutcome {
  ok: boolean;
  toolCallId: string;
  result?: unknown;
  text?: string;
  error?: string;
}

class AcpCancelledError extends Error {
  constructor() {
    super("请求已取消");
    this.name = "AcpCancelledError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function throwIfCancelled(signal: AbortSignal) {
  if (signal.aborted) throw new AcpCancelledError();
}

function isCancelledError(error: unknown): boolean {
  if (error instanceof AcpCancelledError) return true;
  return (
    error instanceof RpcError &&
    error.code === RPC_ERROR_CODES.REQUEST_CANCELLED
  );
}

function awaitWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new AcpCancelledError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new AcpCancelledError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(new AcpCancelledError());
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) reject(new AcpCancelledError());
        else reject(error);
      },
    );
  });
}

function sendUpdate(
  peer: RpcPeer,
  sessionId: string,
  update: Record<string, unknown>,
) {
  peer.notify("session/update", { sessionId, update });
}

function sendAgentMessage(peer: RpcPeer, sessionId: string, text: string) {
  sendUpdate(peer, sessionId, {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
}

function sendToolCall(
  peer: RpcPeer,
  sessionId: string,
  payload: {
    toolCallId: string;
    title: string;
    name?: string;
    kind?: string;
    status?: string;
    rawInput?: unknown;
    content?: unknown[];
  },
) {
  sendUpdate(peer, sessionId, {
    sessionUpdate: "tool_call",
    ...payload,
  });
}

function sendToolCallUpdate(
  peer: RpcPeer,
  sessionId: string,
  payload: {
    toolCallId: string;
    status?: string;
    content?: unknown[];
  },
) {
  sendUpdate(peer, sessionId, {
    sessionUpdate: "tool_call_update",
    ...payload,
  });
}

function toolTextContent(text: string) {
  return [{ type: "content", content: { type: "text", text } }];
}

function availableCommands() {
  return [
    { name: "help", description: "显示可用命令与自然语言配置说明" },
    { name: "status", description: "查看应用版本、账号、草稿与任务统计" },
    { name: "platforms", description: "列出内置及插件提供的发布平台" },
    { name: "accounts", description: "列出账号及登录状态" },
    { name: "drafts", description: "列出发布草稿" },
    {
      name: "tasks",
      description: "列出发布任务，可按草稿 id 或任务状态筛选",
      input: { hint: "[draftId|status]" },
    },
    { name: "plugins", description: "列出插件与内置平台状态" },
    {
      name: "publish",
      description:
        "发布草稿：默认仅预览；加 --confirm 真实发布（会先请求用户权限确认）",
      input: { hint: "<draftId> [--dry-run|--confirm] [--no-wait]" },
    },
  ];
}

function helpText(): string {
  return [
    "MultiPublish ACP 可用命令：",
    "/help 显示本帮助",
    "/status 查看应用版本、账号、草稿与任务统计",
    "/platforms 列出可用平台",
    "/accounts 列出账号及登录状态",
    "/drafts 列出发布草稿",
    "/tasks [draftId|status] 列出发布任务",
    "/plugins 列出插件与内置平台状态",
    "/publish <draftId> [--dry-run|--confirm] [--no-wait] 预览或发布草稿",
    "",
    "说明：/publish 默认仅做发布预览；加 --confirm 会先通过 ACP 权限请求获得用户批准再真实发布（默认等待任务完成，可加 --no-wait 后台执行）。",
  ].join("\n");
}

function noLlmHelpText(): string {
  return [
    "当前会话未配置自然语言模型，仅支持内置斜杠命令。",
    "如需自然语言调用工具，请在启动 MultiPublish 时设置环境变量：",
    "  MULTIPUBLISH_ACP_LLM_BASE_URL=<OpenAI 兼容接口地址，例如 https://api.example.com/v1>",
    "  MULTIPUBLISH_ACP_LLM_API_KEY=<API Key，可留空>",
    "  MULTIPUBLISH_ACP_LLM_MODEL=<模型名称>",
    "可选：MULTIPUBLISH_ACP_LLM_TIMEOUT_MS=<单次请求超时毫秒，默认 120000>",
    "",
    helpText(),
  ].join("\n");
}

function parseSlashCommand(input: string): { command: string; rest: string } {
  const match = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(input.trim());
  return {
    command: (match?.[1] ?? "").toLowerCase(),
    rest: (match?.[2] ?? "").trim(),
  };
}

function extractPromptText(prompt: unknown[]): string {
  const parts: string[] = [];
  for (const block of prompt) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (block.type === "resource_link") {
      const name =
        typeof block.name === "string"
          ? block.name
          : typeof block.title === "string"
            ? block.title
            : "";
      const uri = typeof block.uri === "string" ? block.uri : "";
      if (uri) parts.push(`[资源链接${name ? " " + name : ""}: ${uri}]`);
    } else if (
      block.type === "resource" &&
      isRecord(block.resource) &&
      typeof block.resource.text === "string"
    ) {
      parts.push(block.resource.text);
    }
  }
  return parts.join("\n");
}

function readLlmConfig(
  env: Record<string, string | undefined>,
): LlmConfig | undefined {
  const baseUrl = (env.MULTIPUBLISH_ACP_LLM_BASE_URL || "").trim();
  const model = (env.MULTIPUBLISH_ACP_LLM_MODEL || "").trim();
  if (!baseUrl || !model) return undefined;
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const endpoint = /\/chat\/completions$/.test(normalizedBase)
    ? normalizedBase
    : normalizedBase + "/chat/completions";
  const timeoutRaw = Number(env.MULTIPUBLISH_ACP_LLM_TIMEOUT_MS || "");
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 120000;
  return {
    endpoint,
    apiKey: (env.MULTIPUBLISH_ACP_LLM_API_KEY || "").trim(),
    model,
    timeoutMs,
  };
}

function buildSystemPrompt(version: string): string {
  return `你是 MultiPublish（多平台视频/图文发布工具）的 ACP 助手，运行在 MultiPublish 应用内。当前应用版本：${version}。
你可以通过工具查询平台、账号、草稿和任务，并创建草稿、发布内容、管理插件。
规则：
1. 不得虚构账号、草稿、任务或插件 id；操作前先查询确认。
2. 真实发布、重试、删除账号、修改插件等操作会向用户发起权限确认；用户拒绝时必须停止并说明，不得绕过。
3. 登录、扫码、短信验证码必须由用户本人在 MultiPublish 窗口中完成，不要索取或代输密码、验证码等凭据。
4. 回答使用简洁中文；涉及平台发布能力时以工具实际返回为准。`;
}

function trimHistory(history: LlmMessage[]): LlmMessage[] {
  if (history.length <= MAX_LLM_HISTORY_MESSAGES) return history;
  const system = history[0]?.role === "system" ? [history[0]] : [];
  let start = system.length;
  while (history.length - start > MAX_LLM_HISTORY_MESSAGES - system.length) {
    let next = -1;
    for (let i = start + 1; i < history.length; i++) {
      if (history[i].role === "user") {
        next = i;
        break;
      }
    }
    if (next === -1) break;
    start = next;
  }
  return [...system, ...history.slice(start)];
}

function toApiMessages(history: LlmMessage[]) {
  return history.map((message) => {
    if (message.role === "assistant") {
      const out: Record<string, unknown> = {
        role: "assistant",
        content: message.content ?? null,
      };
      if (message.tool_calls && message.tool_calls.length > 0) {
        out.tool_calls = message.tool_calls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        }));
      }
      return out;
    }
    if (message.role === "tool") {
      return {
        role: "tool",
        tool_call_id: message.tool_call_id,
        content: message.content,
      };
    }
    return { role: message.role, content: message.content };
  });
}

function normalizeToolCalls(raw: unknown): NormalizedToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: NormalizedToolCall[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item.function)) continue;
    const name = item.function.name;
    if (typeof name !== "string" || !name.trim()) continue;
    const rawArgs = item.function.arguments;
    const args =
      typeof rawArgs === "string"
        ? rawArgs
        : rawArgs === undefined || rawArgs === null
          ? "{}"
          : JSON.stringify(rawArgs);
    const rawId = item.id;
    const id =
      typeof rawId === "string" && rawId.trim()
        ? rawId
        : `call_${randomUUID()}`;
    calls.push({ id, name: name.trim(), arguments: args });
  }
  return calls;
}

async function requestChatCompletion(
  fetchImpl: FetchLike,
  config: LlmConfig,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (config.apiKey) headers.Authorization = "Bearer " + config.apiKey;
  const controller = new AbortController();
  const onAbort = () => controller.abort(new AcpCancelledError());
  if (signal.aborted) controller.abort(new AcpCancelledError());
  else signal.addEventListener("abort", onAbort, { once: true });
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("大模型请求超时"));
      reject(new Error("timeout"));
    }, config.timeoutMs);
  });
  const fetchPromise = fetchImpl(config.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: controller.signal,
  });
  fetchPromise.catch(() => undefined);
  try {
    const response = await awaitWithAbort(
      Promise.race([fetchPromise, timeoutPromise]),
      signal,
    );
    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.text()).slice(0, 300);
      } catch {
        // 读取错误响应正文失败时忽略
      }
      throw new Error(
        `大模型接口返回状态码 ${response.status}${detail ? "：" + detail : ""}`,
      );
    }
    const data = await awaitWithAbort(response.json(), signal);
    if (!isRecord(data) || !Array.isArray(data.choices)) {
      throw new Error("大模型返回格式不符合 OpenAI 兼容协议（缺少 choices）");
    }
    const first = data.choices[0];
    if (!isRecord(first) || !isRecord(first.message)) {
      throw new Error("大模型返回格式不符合 OpenAI 兼容协议（缺少 message）");
    }
    return first.message;
  } catch (error) {
    if (signal.aborted || error instanceof AcpCancelledError) {
      throw new AcpCancelledError();
    }
    if (timedOut) {
      throw new Error(
        `大模型请求超时（${Math.round(config.timeoutMs / 1000)} 秒）`,
      );
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

export function attachAcpAgent(peer: RpcPeer, options: AcpAgentOptions): void {
  const { service } = options;
  const env = options.env ?? process.env;
  const sessions = new Map<string, AcpSession>();

  const runToolInSession = async (input: {
    session: AcpSession;
    toolName: string;
    args: Record<string, unknown>;
    toolCallId?: string;
    signal: AbortSignal;
  }): Promise<ToolRunOutcome> => {
    const { session, toolName, args, signal } = input;
    const toolCallId = input.toolCallId || `call_${randomUUID()}`;
    const tool = getToolDefinition(toolName);
    if (!tool) {
      const text = `未知工具：${toolName}`;
      sendToolCall(peer, session.id, {
        toolCallId,
        title: toolName,
        name: toolName,
        kind: "other",
        status: "failed",
        content: toolTextContent(text),
      });
      return { ok: false, toolCallId, error: text };
    }
    const needsConfirm = toolNeedsConfirm(tool, args);
    sendToolCall(peer, session.id, {
      toolCallId,
      title: tool.title,
      name: tool.name,
      kind: tool.kind,
      status: needsConfirm ? "pending" : "in_progress",
      rawInput: args,
    });
    if (needsConfirm) {
      let approved = false;
      try {
        const response = await peer.request(
          "session/request_permission",
          {
            sessionId: session.id,
            toolCall: {
              toolCallId,
              title: tool.title,
              kind: tool.kind,
              status: "pending",
              rawInput: args,
            },
            options: [
              { optionId: "allow", name: "允许执行", kind: "allow_once" },
              { optionId: "reject", name: "拒绝", kind: "reject_once" },
            ],
          },
          { signal },
        );
        const outcome = isRecord(response) ? response.outcome : undefined;
        approved =
          isRecord(outcome) &&
          outcome.outcome === "selected" &&
          outcome.optionId === "allow";
      } catch (error) {
        if (signal.aborted || isCancelledError(error)) {
          throw new AcpCancelledError();
        }
        const text = "请求用户确认失败：" + errorText(error);
        sendToolCallUpdate(peer, session.id, {
          toolCallId,
          status: "failed",
          content: toolTextContent(text),
        });
        return { ok: false, toolCallId, error: text };
      }
      if (!approved) {
        const text = "用户拒绝执行该操作";
        sendToolCallUpdate(peer, session.id, {
          toolCallId,
          status: "failed",
          content: toolTextContent(text),
        });
        return { ok: false, toolCallId, error: text };
      }
      sendToolCallUpdate(peer, session.id, {
        toolCallId,
        status: "in_progress",
      });
    }
    try {
      throwIfCancelled(signal);
      const result = await awaitWithAbort(
        executeTool(tool.name, args, service, { confirmed: needsConfirm }),
        signal,
      );
      const text = stringifyToolResult(result);
      sendToolCallUpdate(peer, session.id, {
        toolCallId,
        status: "completed",
        content: toolTextContent(text),
      });
      return { ok: true, toolCallId, result, text };
    } catch (error) {
      if (signal.aborted || isCancelledError(error)) {
        throw new AcpCancelledError();
      }
      const text = error instanceof Error ? error.message : String(error);
      sendToolCallUpdate(peer, session.id, {
        toolCallId,
        status: "failed",
        content: toolTextContent(text),
      });
      return { ok: false, toolCallId, error: text };
    }
  };

  const runSlashCommand = async (
    session: AcpSession,
    input: string,
    signal: AbortSignal,
  ): Promise<void> => {
    const { command, rest } = parseSlashCommand(input);
    if (!command) {
      await sendAgentMessage(peer, session.id, "请输入 /命令，例如 /help。");
      return;
    }
    if (command === "help") {
      await sendAgentMessage(peer, session.id, helpText());
      return;
    }
    if (command === "publish") {
      const tokens = rest.split(/\s+/).filter(Boolean);
      let draftId: string | undefined;
      let wantConfirm = false;
      let wantDryRun = false;
      let wait = true;
      for (const token of tokens) {
        if (token === "--confirm") wantConfirm = true;
        else if (token === "--dry-run") wantDryRun = true;
        else if (token === "--wait") wait = true;
        else if (token === "--no-wait") wait = false;
        else if (token.startsWith("--")) {
          await sendAgentMessage(
            peer,
            session.id,
            `未知参数 ${token}。用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]`,
          );
          return;
        } else if (!draftId) draftId = token;
        else {
          await sendAgentMessage(
            peer,
            session.id,
            "用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]",
          );
          return;
        }
      }
      if (wantConfirm && wantDryRun) {
        await sendAgentMessage(
          peer,
          session.id,
          "--confirm 与 --dry-run 不能同时使用。",
        );
        return;
      }
      if (!draftId) {
        await sendAgentMessage(
          peer,
          session.id,
          "用法：/publish <draftId> [--dry-run|--confirm] [--no-wait]",
        );
        return;
      }
      const dryRun = !wantConfirm;
      const outcome = await runToolInSession({
        session,
        toolName: "publish_draft",
        args: { draftId, dryRun, wait },
        signal,
      });
      if (dryRun) {
        if (outcome.ok) {
          await sendAgentMessage(
            peer,
            session.id,
            `发布预览（未真正发布）：\n${outcome.text}\n\n确认无误后请使用 /publish ${draftId} --confirm 真实发布（会再次请求你确认）。`,
          );
        } else {
          await sendAgentMessage(
            peer,
            session.id,
            `预览失败：${outcome.error}`,
          );
        }
      } else if (outcome.ok) {
        await sendAgentMessage(peer, session.id, `发布结果：\n${outcome.text}`);
      } else {
        await sendAgentMessage(
          peer,
          session.id,
          `发布未执行：${outcome.error}`,
        );
      }
      return;
    }
    const direct: Record<
      string,
      { tool: string; args: Record<string, unknown> }
    > = {
      status: { tool: "get_app_status", args: {} },
      platforms: { tool: "list_platforms", args: {} },
      accounts: { tool: "list_accounts", args: {} },
      drafts: { tool: "list_drafts", args: {} },
      plugins: { tool: "list_plugins", args: {} },
    };
    if (command === "tasks") {
      const filter = rest.split(/\s+/).filter(Boolean)[0];
      const args: Record<string, unknown> = {};
      if (filter) {
        if ((TASK_STATUSES as readonly string[]).includes(filter)) {
          args.status = filter;
        } else {
          args.draftId = filter;
        }
      }
      const outcome = await runToolInSession({
        session,
        toolName: "list_tasks",
        args,
        signal,
      });
      await sendAgentMessage(
        peer,
        session.id,
        outcome.ok
          ? `/${command} 结果：\n${outcome.text}`
          : `/${command} 执行失败：${outcome.error}`,
      );
      return;
    }
    const mapped = direct[command];
    if (!mapped) {
      await sendAgentMessage(
        peer,
        session.id,
        `未知命令 /${command}，使用 /help 查看可用命令。`,
      );
      return;
    }
    const outcome = await runToolInSession({
      session,
      toolName: mapped.tool,
      args: mapped.args,
      signal,
    });
    await sendAgentMessage(
      peer,
      session.id,
      outcome.ok
        ? `/${command} 结果：\n${outcome.text}`
        : `/${command} 执行失败：${outcome.error}`,
    );
  };

  const runLlmTurn = async (
    session: AcpSession,
    userText: string,
    config: LlmConfig,
    signal: AbortSignal,
  ): Promise<StopReason> => {
    session.history.push({ role: "user", content: userText });
    const toolDefs = getToolDefinitions().map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description:
          tool.description +
          (tool.requiresConfirm ? "（执行前会向用户请求权限确认）" : ""),
        parameters: tool.inputSchema,
      },
    }));
    for (let step = 0; step < MAX_LLM_STEPS; step++) {
      throwIfCancelled(signal);
      const message = await requestChatCompletion(
        options.fetchImpl,
        config,
        {
          model: config.model,
          messages: toApiMessages(trimHistory(session.history)),
          tools: toolDefs,
          tool_choice: "auto",
          stream: false,
        },
        signal,
      );
      const contentText =
        typeof message.content === "string" ? message.content : "";
      const toolCalls = normalizeToolCalls(message.tool_calls);
      if (toolCalls.length > 0) {
        session.history.push({
          role: "assistant",
          content: contentText || null,
          tool_calls: toolCalls,
        });
        for (const call of toolCalls) {
          throwIfCancelled(signal);
          let parsedArgs: Record<string, unknown> = {};
          let parseError: string | undefined;
          try {
            const raw = JSON.parse(call.arguments || "{}");
            if (!isRecord(raw)) parseError = "工具参数必须是 JSON 对象";
            else parsedArgs = raw;
          } catch {
            parseError = "工具参数不是合法 JSON：" + call.arguments.slice(0, 200);
          }
          let outcome: ToolRunOutcome;
          if (parseError) {
            const text = parseError;
            sendToolCall(peer, session.id, {
              toolCallId: call.id,
              title: call.name,
              name: call.name,
              kind: "other",
              status: "failed",
              content: toolTextContent(text),
            });
            outcome = { ok: false, toolCallId: call.id, error: text };
          } else {
            outcome = await runToolInSession({
              session,
              toolName: call.name,
              args: parsedArgs,
              toolCallId: call.id,
              signal,
            });
          }
          session.history.push({
            role: "tool",
            tool_call_id: call.id,
            content: outcome.ok ? outcome.text ?? "" : `执行失败：${outcome.error}`,
          });
        }
        continue;
      }
      session.history.push({ role: "assistant", content: contentText });
      await sendAgentMessage(
        peer,
        session.id,
        contentText.trim() ? contentText : "（模型没有返回内容）",
      );
      return "end_turn";
    }
    await sendAgentMessage(
      peer,
      session.id,
      `已达到单轮工具调用上限（${MAX_LLM_STEPS} 轮），请继续说明下一步需求。`,
    );
    return "max_turn_requests";
  };

  peer.onRequest("initialize", (params) => {
    if (isRecord(params) && params.protocolVersion !== undefined) {
      const version = params.protocolVersion;
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        throw new RpcError(
          RPC_ERROR_CODES.INVALID_PARAMS,
          "protocolVersion 必须是正整数",
        );
      }
    }
    return {
      protocolVersion: ACP_PROTOCOL_VERSION,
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
        version: options.version,
      },
    };
  });

  peer.onRequest("authenticate", () => ({}));

  peer.onRequest("session/new", (params) => {
    if (!isRecord(params) || typeof params.cwd !== "string" || !params.cwd.trim()) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "session/new 需要绝对路径 cwd",
      );
    }
    const cwd = params.cwd;
    if (!path.isAbsolute(cwd)) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "cwd 必须是绝对路径",
      );
    }
    const sessionId = `mp-${randomUUID()}`;
    const session: AcpSession = {
      id: sessionId,
      cwd,
      createdAt: new Date().toISOString(),
      history: [{ role: "system", content: buildSystemPrompt(options.version) }],
    };
    sessions.set(sessionId, session);
    setImmediate(() => {
      if (peer.isClosed()) return;
      sendUpdate(peer, sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: availableCommands(),
      });
    });
    return { sessionId };
  });

  peer.onRequest("session/prompt", async (params, context) => {
    const record = isRecord(params) ? params : {};
    const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
    const session = sessions.get(sessionId);
    if (!session) {
      throw new RpcError(
        RPC_ERROR_CODES.RESOURCE_NOT_FOUND,
        `会话不存在：${sessionId || "(空)"}`,
      );
    }
    if (!Array.isArray(record.prompt)) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "prompt 必须是内容块数组",
      );
    }
    if (session.running) {
      throw new RpcError(
        RPC_ERROR_CODES.INTERNAL_ERROR,
        "该会话已有正在处理的请求，请先等待完成或发送 session/cancel",
      );
    }
    const abort = new AbortController();
    const onProtocolAbort = () => abort.abort(context.signal.reason);
    if (context.signal.aborted) abort.abort(context.signal.reason);
    else context.signal.addEventListener("abort", onProtocolAbort, { once: true });
    session.running = { abort };
    try {
      const promptText = extractPromptText(record.prompt);
      const trimmed = promptText.trim();
      if (!trimmed) {
        await sendAgentMessage(
          peer,
          session.id,
          "请输入文本内容，或使用 /help 查看内置命令。",
        );
        return { stopReason: "end_turn" };
      }
      if (trimmed.startsWith("/")) {
        await runSlashCommand(session, trimmed, abort.signal);
        return { stopReason: "end_turn" };
      }
      const config = readLlmConfig(env);
      if (!config) {
        await sendAgentMessage(peer, session.id, noLlmHelpText());
        return { stopReason: "end_turn" };
      }
      const stopReason = await runLlmTurn(
        session,
        promptText,
        config,
        abort.signal,
      );
      return { stopReason };
    } catch (error) {
      if (abort.signal.aborted || error instanceof AcpCancelledError) {
        return { stopReason: "cancelled" };
      }
      const message = errorText(error);
      options.logger?.("ACP prompt 处理失败：" + message);
      await sendAgentMessage(peer, session.id, "处理请求失败：" + message);
      return { stopReason: "end_turn" };
    } finally {
      context.signal.removeEventListener("abort", onProtocolAbort);
      if (session.running?.abort === abort) session.running = undefined;
    }
  });

  peer.onNotification("session/cancel", (params) => {
    if (!isRecord(params)) return;
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const session = sessions.get(sessionId);
    session?.running?.abort.abort(new AcpCancelledError());
  });

  peer.onRequest("session/close", (params) => {
    if (!isRecord(params)) return {};
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const session = sessions.get(sessionId);
    if (session) {
      session.running?.abort.abort(new AcpCancelledError());
      sessions.delete(sessionId);
    }
    return {};
  });
}

export function createAcpAgent(
  transport: RpcTransport,
  options: AcpAgentOptions,
): RpcPeer {
  const peer = new RpcPeer(transport, {
    onHandlerError: (error, method) => {
      const message = error instanceof Error ? error.message : String(error);
      options.logger?.(`ACP 请求 ${method} 处理异常：${message}`);
    },
  });
  attachAcpAgent(peer, options);
  return peer;
}
