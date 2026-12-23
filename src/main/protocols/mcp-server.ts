import {
  RpcError,
  RPC_ERROR_CODES,
  RpcPeer,
  type RpcTransport,
} from "./rpc.ts";
import type { AppService } from "../app-service.ts";
import {
  executeTool,
  getToolDefinitions,
  getToolDefinition,
  stringifyToolResult,
  ToolNotFoundError,
  type ToolDefinition,
} from "./tools.ts";

export const MCP_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
] as const;

export const MCP_LATEST_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0];

export interface McpServerOptions {
  service: AppService;
  version: string;
  logger?: (message: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function toolAnnotations(tool: ToolDefinition) {
  const destructive =
    tool.kind === "delete" ||
    [
      "publish_draft",
      "retry_task",
      "update_remote_plugins",
      "import_plugin_text",
      "save_builtin_plugin",
    ].includes(tool.name);
  const readOnly = tool.kind === "read" || tool.kind === "fetch";
  return {
    title: tool.title,
    readOnlyHint: readOnly,
    destructiveHint: destructive,
    idempotentHint: readOnly,
    openWorldHint: tool.kind === "fetch",
  };
}

export function attachMcpServer(peer: RpcPeer, options: McpServerOptions): void {
  const { service } = options;
  peer.onRequest("initialize", (params) => {
    const record = isRecord(params) ? params : {};
    const requested =
      typeof record.protocolVersion === "string"
        ? record.protocolVersion
        : undefined;
    const protocolVersion =
      requested &&
      (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
        ? requested
        : MCP_LATEST_PROTOCOL_VERSION;
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: "multipublish",
        title: "MultiPublish",
        version: options.version,
      },
      instructions:
        "MultiPublish 多平台视频发布工具。先调用 list_platforms / list_accounts 查看平台与账号，再用 create_draft 创建草稿；publish_draft 可先用 dryRun: true 预览，真实发布会要求传入 confirm: true（或在支持权限确认的客户端中由用户确认）。登录、扫码、短信验证码必须由用户在 MultiPublish 窗口中完成，不要索取或代输凭据。",
    };
  });
  peer.onNotification("notifications/initialized", () => undefined);
  peer.onRequest("ping", () => ({}));
  peer.onRequest("tools/list", () => ({
    tools: getToolDefinitions().map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: toolAnnotations(tool),
    })),
  }));
  peer.onRequest("tools/call", async (params) => {
    if (!isRecord(params)) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "tools/call 参数必须是对象",
      );
    }
    const name = params.name;
    if (typeof name !== "string" || !name.trim()) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "tools/call 缺少工具名称 name",
      );
    }
    const tool = getToolDefinition(name);
    if (!tool) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        `未知工具：${name}`,
      );
    }
    const rawArguments = params.arguments;
    if (
      rawArguments !== undefined &&
      rawArguments !== null &&
      !isRecord(rawArguments)
    ) {
      throw new RpcError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        "tools/call 的 arguments 必须是对象",
      );
    }
    try {
      const result = await executeTool(
        name,
        isRecord(rawArguments) ? rawArguments : {},
        service,
      );
      return {
        content: [{ type: "text", text: stringifyToolResult(result) }],
      };
    } catch (error) {
      if (error instanceof ToolNotFoundError) {
        throw new RpcError(RPC_ERROR_CODES.INVALID_PARAMS, error.message);
      }
      const message = error instanceof Error ? error.message : String(error);
      options.logger?.(`MCP 工具 ${name} 执行失败：${message}`);
      return {
        content: [
          {
            type: "text",
            text:
              error instanceof Error && error.name === "ToolConfirmationRequiredError"
                ? message
                : `执行失败：${message}`,
          },
        ],
        isError: true,
      };
    }
  });
}

export function createMcpServer(
  transport: RpcTransport,
  options: McpServerOptions,
): RpcPeer {
  const peer = new RpcPeer(transport, {
    onHandlerError: (error, method) => {
      const message = error instanceof Error ? error.message : String(error);
      options.logger?.(`MCP 请求 ${method} 处理异常：${message}`);
    },
  });
  attachMcpServer(peer, options);
  return peer;
}
