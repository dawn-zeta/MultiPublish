import type { AppService, FetchLike } from "./app-service.ts";
import { attachAcpAgent } from "./protocols/acp-server.ts";
import type { BridgeConnectionHandler, BridgeKind } from "./protocols/bridge.ts";
import { attachMcpServer } from "./protocols/mcp-server.ts";
import { RpcPeer, type RpcTransport } from "./protocols/rpc.ts";

export type ProtocolKind = BridgeKind;

export function parseProtocolArg(
  argv: readonly string[],
): ProtocolKind | undefined {
  for (const arg of argv) {
    if (arg === "--mcp") return "mcp";
    if (arg === "--acp") return "acp";
  }
  return undefined;
}

export interface ProtocolHostOptions {
  service: AppService;
  version: string;
  env?: Record<string, string | undefined>;
  fetchImpl: FetchLike;
  logger?: (message: string) => void;
}

export function createProtocolPeer(
  options: ProtocolHostOptions,
  kind: ProtocolKind,
  transport: RpcTransport,
): RpcPeer {
  const peer = new RpcPeer(transport, {
    onHandlerError: (error, method) => {
      const message = error instanceof Error ? error.message : String(error);
      options.logger?.(`协议请求 ${method} 处理异常：${message}`);
    },
  });
  if (kind === "mcp") {
    attachMcpServer(peer, {
      service: options.service,
      version: options.version,
      logger: options.logger,
    });
  } else {
    attachAcpAgent(peer, {
      service: options.service,
      version: options.version,
      env: options.env,
      fetchImpl: options.fetchImpl,
      logger: options.logger,
    });
  }
  return peer;
}

export function createProtocolConnection(
  options: ProtocolHostOptions,
  kind: ProtocolKind,
  transport: RpcTransport,
): BridgeConnectionHandler {
  const peer = createProtocolPeer(options, kind, transport);
  return {
    handleMessage: (message) => peer.handleMessage(message),
    close: () => peer.close("连接已断开"),
  };
}
