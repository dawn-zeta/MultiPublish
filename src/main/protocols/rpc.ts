export const RPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  CONNECTION_CLOSED: -32000,
  RESOURCE_NOT_FOUND: -32002,
  REQUEST_CANCELLED: -32800,
} as const;

export type RpcId = string | number;

export type RpcRequestId = string | number | null;

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export class RpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }

  toObject(): RpcErrorObject {
    return this.data === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, data: this.data };
  }
}

export interface RpcTransport {
  send(message: unknown): void;
}

export interface RpcCallContext {
  signal: AbortSignal;
  id: RpcRequestId;
  method: string;
  peer: RpcPeer;
}

export type RpcRequestHandler = (
  params: unknown,
  context: RpcCallContext,
) => unknown | Promise<unknown>;

export type RpcNotificationHandler = (params: unknown) => void | Promise<void>;

export interface RpcPeerOptions {
  onHandlerError?: (error: unknown, method: string) => void;
  onClose?: () => void;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === "string" || typeof value === "number";
}

function idKey(id: RpcId): string {
  return typeof id + ":" + String(id);
}

function parseRpcError(value: unknown): RpcError {
  if (isRecord(value) && typeof value.code === "number") {
    return new RpcError(
      value.code,
      typeof value.message === "string" ? value.message : "未知错误",
      value.data,
    );
  }
  return new RpcError(RPC_ERROR_CODES.INTERNAL_ERROR, "远端返回了无效的错误对象");
}

export class RpcPeer {
  private readonly requestHandlers = new Map<string, RpcRequestHandler>();
  private readonly notificationHandlers = new Map<
    string,
    RpcNotificationHandler
  >();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly inflightControllers = new Map<string, AbortController>();
  private nextRequestId = 1;
  private closed = false;

  private readonly transport: RpcTransport;
  private readonly options: RpcPeerOptions;

  constructor(transport: RpcTransport, options: RpcPeerOptions = {}) {
    this.transport = transport;
    this.options = options;
    this.notificationHandlers.set("$/cancel_request", (params) => {
      if (!isRecord(params)) return;
      this.cancelInFlight(params.requestId);
    });
    this.notificationHandlers.set("notifications/cancelled", (params) => {
      if (!isRecord(params)) return;
      this.cancelInFlight(params.requestId);
    });
  }

  isClosed() {
    return this.closed;
  }

  onRequest(method: string, handler: RpcRequestHandler): this {
    this.requestHandlers.set(method, handler);
    return this;
  }

  onNotification(method: string, handler: RpcNotificationHandler): this {
    this.notificationHandlers.set(method, handler);
    return this;
  }

  private send(message: unknown) {
    if (this.closed) return;
    try {
      this.transport.send(message);
    } catch (error) {
      this.options.onHandlerError?.(error, "transport.send");
    }
  }

  private cancelInFlight(rawId: unknown) {
    if (!isRpcId(rawId)) return;
    const controller = this.inflightControllers.get(idKey(rawId));
    if (controller) {
      controller.abort(
        new RpcError(RPC_ERROR_CODES.REQUEST_CANCELLED, "请求已取消"),
      );
    }
  }

  respond(id: RpcRequestId, result: unknown) {
    this.send({ jsonrpc: "2.0", id, result: result === undefined ? null : result });
  }

  error(id: RpcRequestId, error: RpcError | RpcErrorObject) {
    const payload = error instanceof RpcError ? error.toObject() : error;
    this.send({ jsonrpc: "2.0", id, error: payload });
  }

  notify(method: string, params?: unknown) {
    this.send(
      params === undefined
        ? { jsonrpc: "2.0", method }
        : { jsonrpc: "2.0", method, params },
    );
  }

  request(
    method: string,
    params?: unknown,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(
        new RpcError(RPC_ERROR_CODES.CONNECTION_CLOSED, "连接已关闭"),
      );
    }
    if (options.signal?.aborted) {
      return Promise.reject(
        new RpcError(RPC_ERROR_CODES.REQUEST_CANCELLED, "请求已取消"),
      );
    }
    const id = this.nextRequestId++;
    const key = idKey(id);
    return new Promise<unknown>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const settle = () => {
        const entry = this.pending.get(key);
        if (entry) {
          this.pending.delete(key);
          entry.cleanup();
        }
      };
      const onAbort = () => {
        if (!this.pending.has(key)) return;
        settle();
        this.notify("$/cancel_request", { requestId: id });
        reject(new RpcError(RPC_ERROR_CODES.REQUEST_CANCELLED, "请求已取消"));
      };
      if (options.signal) {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      if (options.timeoutMs && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(key)) return;
          settle();
          this.notify("$/cancel_request", { requestId: id });
          reject(
            new RpcError(
              RPC_ERROR_CODES.INTERNAL_ERROR,
              `请求超时（${Math.round(options.timeoutMs! / 1000)} 秒）`,
            ),
          );
        }, options.timeoutMs);
      }
      this.pending.set(key, { resolve, reject, cleanup });
      this.send({
        jsonrpc: "2.0",
        id,
        method,
        ...(params === undefined ? {} : { params }),
      });
    });
  }

  async handleRawLine(text: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.error(null, new RpcError(RPC_ERROR_CODES.PARSE_ERROR, "Parse error"));
      return;
    }
    await this.handleMessage(parsed);
  }

  async handleMessage(message: unknown): Promise<void> {
    if (Array.isArray(message)) {
      this.error(
        null,
        new RpcError(
          RPC_ERROR_CODES.INVALID_REQUEST,
          "JSON-RPC batches are not supported",
        ),
      );
      return;
    }
    if (!isRecord(message)) {
      this.error(
        null,
        new RpcError(RPC_ERROR_CODES.INVALID_REQUEST, "Invalid Request"),
      );
      return;
    }
    if (message.jsonrpc !== "2.0") {
      const id = message.id === undefined ? null : message.id;
      this.error(
        isRpcId(id) ? id : null,
        new RpcError(
          RPC_ERROR_CODES.INVALID_REQUEST,
          'Invalid Request: jsonrpc 必须为 "2.0"',
        ),
      );
      return;
    }
    const hasMethod = typeof message.method === "string";
    const hasId = Object.prototype.hasOwnProperty.call(message, "id");
    if (hasMethod) {
      if (hasId) {
        await this.handleRequest(message);
      } else {
        await this.handleNotification(message);
      }
      return;
    }
    if (hasId && ("result" in message || "error" in message)) {
      this.handleResponse(message);
      return;
    }
    this.error(
      isRpcId(message.id) ? message.id : null,
      new RpcError(RPC_ERROR_CODES.INVALID_REQUEST, "Invalid Request"),
    );
  }

  private async handleRequest(message: Record<string, unknown>): Promise<void> {
    const id = message.id;
    const method = message.method as string;
    if (!isRpcId(id)) {
      this.error(
        null,
        new RpcError(
          RPC_ERROR_CODES.INVALID_REQUEST,
          "Invalid Request: id 必须是字符串或数字",
        ),
      );
      return;
    }
    const handler = this.requestHandlers.get(method);
    if (!handler) {
      this.error(
        id,
        new RpcError(
          RPC_ERROR_CODES.METHOD_NOT_FOUND,
          `Method not found: ${method}`,
        ),
      );
      return;
    }
    const controller = new AbortController();
    const key = idKey(id);
    this.inflightControllers.set(key, controller);
    try {
      const result = await handler(message.params, {
        signal: controller.signal,
        id,
        method,
        peer: this,
      });
      if (!controller.signal.aborted) this.respond(id, result);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof RpcError) {
          this.error(id, error);
        } else {
          this.options.onHandlerError?.(error, method);
          this.error(
            id,
            new RpcError(
              RPC_ERROR_CODES.INTERNAL_ERROR,
              error instanceof Error ? error.message : String(error),
            ),
          );
        }
      }
    } finally {
      this.inflightControllers.delete(key);
    }
  }

  private async handleNotification(
    message: Record<string, unknown>,
  ): Promise<void> {
    const method = message.method as string;
    const handler = this.notificationHandlers.get(method);
    if (!handler) return;
    try {
      await handler(message.params);
    } catch (error) {
      this.options.onHandlerError?.(error, method);
    }
  }

  private handleResponse(message: Record<string, unknown>): void {
    const id = message.id;
    if (!isRpcId(id)) return;
    const key = idKey(id);
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    entry.cleanup();
    if ("error" in message && message.error !== undefined) {
      entry.reject(parseRpcError(message.error));
    } else {
      entry.resolve(message.result);
    }
  }

  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    const error = new RpcError(
      RPC_ERROR_CODES.CONNECTION_CLOSED,
      reason || "连接已关闭",
    );
    for (const [key, entry] of this.pending) {
      this.pending.delete(key);
      entry.cleanup();
      entry.reject(error);
    }
    for (const controller of this.inflightControllers.values()) {
      controller.abort(error);
    }
    this.inflightControllers.clear();
    this.options.onClose?.();
  }
}
