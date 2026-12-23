import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import fsSync from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { NdjsonDecoder } from "./ndjson.ts";

export type BridgeKind = "mcp" | "acp";

export interface BridgeInfo {
  version: 1;
  port: number;
  token: string;
  pid: number;
  createdAt: string;
}

export const BRIDGE_INFO_FILE = "protocol-bridge.json";
const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const DEFAULT_POLL_TIMEOUT_MS = 20000;

export function bridgeInfoPath(userDataDir: string): string {
  return path.join(userDataDir, BRIDGE_INFO_FILE);
}

export function parseBridgeInfo(raw: unknown): BridgeInfo | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  if (
    record.version !== 1 ||
    typeof record.port !== "number" ||
    !Number.isInteger(record.port) ||
    record.port <= 0 ||
    record.port > 65535 ||
    typeof record.token !== "string" ||
    !record.token ||
    typeof record.pid !== "number" ||
    typeof record.createdAt !== "string"
  ) {
    return undefined;
  }
  return {
    version: 1,
    port: record.port,
    token: record.token,
    pid: record.pid,
    createdAt: record.createdAt,
  };
}

export async function readBridgeInfo(
  userDataDir: string,
): Promise<BridgeInfo | undefined> {
  try {
    const text = await fs.readFile(bridgeInfoPath(userDataDir), "utf8");
    return parseBridgeInfo(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export interface BridgeTransport {
  send(message: unknown): void;
}

export interface BridgeConnectionHandler {
  handleMessage(message: unknown): void | Promise<void>;
  close?(): void;
}

export type BridgeConnectionFactory = (
  kind: BridgeKind,
  transport: BridgeTransport,
) => BridgeConnectionHandler;

export interface BridgeServerOptions {
  userDataDir: string;
  createConnection: BridgeConnectionFactory;
  logger?: (message: string) => void;
  pollTimeoutMs?: number;
}

interface BridgeConnection {
  id: string;
  kind: BridgeKind;
  outbox: unknown[];
  closed: boolean;
  finished: boolean;
  handler: BridgeConnectionHandler;
  waiters: Set<() => void>;
  notify(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        failed = true;
        reject(new Error("payload-too-large"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => {
      if (!failed) {
        failed = true;
        reject(error);
      }
    });
    req.on("aborted", () => {
      if (!failed) {
        failed = true;
        reject(new Error("aborted"));
      }
    });
  });
}

export class ProtocolBridgeServer {
  private server?: http.Server;
  private info?: BridgeInfo;
  private readonly connections = new Map<string, BridgeConnection>();
  private readonly pollTimeoutMs: number;
  private readonly options: BridgeServerOptions;

  constructor(options: BridgeServerOptions) {
    this.options = options;
    this.pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  }

  getInfo(): BridgeInfo | undefined {
    return this.info;
  }

  async start(): Promise<BridgeInfo> {
    if (this.info) return this.info;
    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res).catch((error) => {
        this.options.logger?.("桥接请求处理失败：" + errorText(error));
        sendJson(res, 500, { error: "internal-error" });
      });
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (error: unknown) => reject(error);
      server.once("error", onError);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", onError);
        resolve();
      });
    });
    const address = server.address() as AddressInfo | string | null;
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("无法获取桥接服务监听端口");
    }
    const info: BridgeInfo = {
      version: 1,
      port: address.port,
      token: randomBytes(32).toString("hex"),
      pid: process.pid,
      createdAt: new Date().toISOString(),
    };
    const file = bridgeInfoPath(this.options.userDataDir);
    await fs.mkdir(this.options.userDataDir, { recursive: true });
    await fs.writeFile(file, JSON.stringify(info), {
      encoding: "utf8",
      mode: 0o600,
    });
    try {
      await fs.chmod(file, 0o600);
    } catch {
      // Windows 上 chmod 语义有限，忽略失败
    }
    this.server = server;
    this.info = info;
    return info;
  }

  async stop(): Promise<void> {
    const info = this.info;
    this.info = undefined;
    const server = this.server;
    this.server = undefined;
    for (const conn of [...this.connections.values()]) {
      conn.closed = true;
      conn.notify();
      this.finishConnection(conn);
    }
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
    if (info) {
      const file = bridgeInfoPath(this.options.userDataDir);
      try {
        const text = await fs.readFile(file, "utf8");
        const parsed = parseBridgeInfo(JSON.parse(text));
        if (!parsed || parsed.token === info.token) await fs.unlink(file);
      } catch {
        // 文件不存在或无法读取时无需处理
      }
    }
  }

  /** 退出前同步清理端口文件（不等待连接关闭） */
  disposeSync(): void {
    const info = this.info;
    this.info = undefined;
    const server = this.server;
    this.server = undefined;
    for (const conn of [...this.connections.values()]) {
      conn.closed = true;
      conn.notify();
      this.finishConnection(conn);
    }
    try {
      server?.close();
      server?.closeAllConnections?.();
    } catch {
      // 忽略关闭错误
    }
    if (info) {
      try {
        const file = bridgeInfoPath(this.options.userDataDir);
        const parsed = parseBridgeInfo(
          JSON.parse(fsSync.readFileSync(file, "utf8")),
        );
        if (!parsed || parsed.token === info.token) fsSync.unlinkSync(file);
      } catch {
        // 文件不存在时忽略
      }
    }
  }

  private finishConnection(conn: BridgeConnection): void {
    if (conn.finished) return;
    conn.finished = true;
    this.connections.delete(conn.id);
    try {
      conn.handler.close?.();
    } catch (error) {
      this.options.logger?.("关闭桥接连接失败：" + errorText(error));
    }
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    if (!this.info) return false;
    const header = req.headers.authorization;
    if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
    const provided = Buffer.from(header.slice("Bearer ".length), "utf8");
    const expected = Buffer.from(this.info.token, "utf8");
    return (
      provided.length === expected.length &&
      timingSafeEqual(provided, expected)
    );
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!this.isAuthorized(req)) {
      req.resume();
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const method = req.method || "GET";
    if (method === "POST" && url.pathname === "/connect") {
      await this.handleConnect(req, res);
      return;
    }
    if (method === "POST" && url.pathname === "/message") {
      await this.handleMessageRequest(req, res, url);
      return;
    }
    if (method === "GET" && url.pathname === "/poll") {
      await this.handlePoll(req, res, url);
      return;
    }
    if (method === "POST" && url.pathname === "/disconnect") {
      await this.handleDisconnect(req, res, url);
      return;
    }
    req.resume();
    sendJson(res, 404, { error: "not-found" });
  }

  private async handleConnect(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let raw: string;
    try {
      raw = await readBody(req);
    } catch (error) {
      sendJson(res, errorText(error) === "payload-too-large" ? 413 : 400, {
        error: "invalid-body",
      });
      return;
    }
    let parsed: unknown;
    try {
      parsed = raw ? JSON.parse(raw) : {};
    } catch {
      sendJson(res, 400, { error: "invalid-json" });
      return;
    }
    const kind = isRecord(parsed) ? parsed.kind : undefined;
    if (kind !== "mcp" && kind !== "acp") {
      sendJson(res, 400, { error: "invalid-kind" });
      return;
    }
    const id = randomUUID();
    const conn: BridgeConnection = {
      id,
      kind,
      outbox: [],
      closed: false,
      finished: false,
      handler: { handleMessage: () => undefined },
      waiters: new Set(),
      notify() {
        for (const wake of [...this.waiters]) wake();
      },
    };
    const transport: BridgeTransport = {
      send(message: unknown) {
        if (conn.finished) return;
        conn.outbox.push(message);
        conn.notify();
      },
    };
    try {
      conn.handler = this.options.createConnection(kind, transport);
    } catch (error) {
      this.options.logger?.("创建协议连接失败：" + errorText(error));
      sendJson(res, 500, { error: "connection-failed" });
      return;
    }
    this.connections.set(id, conn);
    sendJson(res, 200, { connectionId: id });
  }

  private async handleMessageRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    const connectionId = url.searchParams.get("connectionId") || "";
    const conn = this.connections.get(connectionId);
    let raw: string;
    try {
      raw = await readBody(req);
    } catch (error) {
      sendJson(res, errorText(error) === "payload-too-large" ? 413 : 400, {
        error: "invalid-body",
      });
      return;
    }
    if (!conn || conn.finished) {
      sendJson(res, 404, { error: "connection-not-found" });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      conn.outbox.push({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      conn.notify();
      sendJson(res, 200, { ok: true });
      return;
    }
    try {
      const pending = conn.handler.handleMessage(parsed);
      if (pending && typeof (pending as Promise<void>).catch === "function") {
        (pending as Promise<void>).catch((error) => {
          this.options.logger?.("协议消息处理异常：" + errorText(error));
        });
      }
    } catch (error) {
      this.options.logger?.("协议消息处理异常：" + errorText(error));
    }
    sendJson(res, 200, { ok: true });
  }

  private async handlePoll(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    const connectionId = url.searchParams.get("connectionId") || "";
    const conn = this.connections.get(connectionId);
    if (!conn) {
      sendJson(res, 404, { error: "connection-not-found" });
      return;
    }
    if (conn.outbox.length === 0 && !conn.closed) {
      await new Promise<void>((resolve) => {
        let settled = false;
        let timer: NodeJS.Timeout | undefined;
        const wake = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          conn.waiters.delete(wake);
          res.off("close", wake);
          resolve();
        };
        timer = setTimeout(wake, this.pollTimeoutMs);
        conn.waiters.add(wake);
        res.on("close", wake);
      });
    }
    if (res.destroyed || res.writableEnded) return;
    const messages = conn.outbox.splice(0);
    const closed = conn.closed;
    if (closed) this.finishConnection(conn);
    sendJson(res, 200, { messages, closed });
  }

  private async handleDisconnect(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    req.resume();
    const connectionId = url.searchParams.get("connectionId") || "";
    const conn = this.connections.get(connectionId);
    if (conn) {
      conn.closed = true;
      try {
        conn.handler.close?.();
      } catch (error) {
        this.options.logger?.("关闭协议连接异常：" + errorText(error));
      }
      if (conn.waiters.size > 0) {
        conn.notify();
      } else {
        this.finishConnection(conn);
      }
    }
    sendJson(res, 200, { ok: true });
  }
}

export interface BridgeForwarderOptions {
  kind: BridgeKind;
  bridge: BridgeInfo;
  input: Readable;
  output: Writable;
  logger?: (message: string) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runBridgeForwarder(
  options: BridgeForwarderOptions,
): Promise<void> {
  const log = options.logger ?? (() => undefined);
  const base = `http://127.0.0.1:${options.bridge.port}`;
  const authHeaders = { Authorization: `Bearer ${options.bridge.token}` };
  const connectResponse = await fetch(`${base}/connect`, {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: options.kind }),
  });
  if (!connectResponse.ok) {
    throw new Error(
      `连接 MultiPublish 桥接服务失败（HTTP ${connectResponse.status}）`,
    );
  }
  const connectData = (await connectResponse.json()) as {
    connectionId?: unknown;
  };
  const connectionId =
    typeof connectData.connectionId === "string"
      ? connectData.connectionId
      : "";
  if (!connectionId) throw new Error("桥接服务未返回 connectionId");
  const query = `?connectionId=${encodeURIComponent(connectionId)}`;
  let inputEnded = false;
  let stopped = false;
  let sendChain: Promise<void> = Promise.resolve();

  const pollLoop = (async () => {
    let failures = 0;
    while (!stopped) {
      try {
        const response = await fetch(`${base}/poll${query}`, {
          headers: authHeaders,
        });
        if (response.status === 404) {
          stopped = true;
          break;
        }
        if (!response.ok) {
          failures += 1;
          if (failures >= 5) {
            stopped = true;
            break;
          }
          await delay(200);
          continue;
        }
        failures = 0;
        const data = (await response.json()) as {
          messages?: unknown[];
          closed?: boolean;
        };
        const messages = Array.isArray(data.messages) ? data.messages : [];
        for (const message of messages) {
          options.output.write(JSON.stringify(message) + "\n");
        }
        if (data.closed) {
          stopped = true;
          break;
        }
      } catch (error) {
        if (stopped) break;
        failures += 1;
        if (failures >= 5) {
          log("桥接轮询连续失败，停止转发：" + errorText(error));
          stopped = true;
          break;
        }
        await delay(200);
      }
    }
  })();

  const inputDone = new Promise<void>((resolve) => {
    const decoder = new NdjsonDecoder((line) => {
      sendChain = sendChain.then(async () => {
        try {
          const response = await fetch(`${base}/message${query}`, {
            method: "POST",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: line,
          });
          if (response.status === 404) stopped = true;
        } catch (error) {
          if (!inputEnded) log("桥接发送消息失败：" + errorText(error));
        }
      });
    });
    const finish = () => {
      options.input.off("data", onData);
      options.input.off("end", onEnd);
      options.input.off("error", onError);
      resolve();
    };
    const onData = (chunk: Buffer | string) => decoder.push(chunk);
    const onEnd = () => {
      decoder.flush();
      finish();
    };
    const onError = () => finish();
    options.input.on("data", onData);
    options.input.on("end", onEnd);
    options.input.on("error", onError);
    if (typeof options.input.resume === "function") options.input.resume();
  });

  const outcome = await Promise.race([
    inputDone.then(() => "input" as const),
    pollLoop.then(() => "remote" as const),
  ]);
  inputEnded = true;
  if (outcome === "input") {
    await sendChain;
    stopped = true;
    try {
      await fetch(`${base}/disconnect${query}`, {
        method: "POST",
        headers: authHeaders,
      });
    } catch (error) {
      log("桥接断开连接失败：" + errorText(error));
    }
    await pollLoop;
  } else {
    stopped = true;
    try {
      await fetch(`${base}/disconnect${query}`, {
        method: "POST",
        headers: authHeaders,
      });
    } catch {
      // 主进程已退出时忽略断开失败
    }
  }
}
