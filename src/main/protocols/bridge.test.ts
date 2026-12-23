import assert from "node:assert/strict";
import test from "node:test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  bridgeInfoPath,
  parseBridgeInfo,
  ProtocolBridgeServer,
  readBridgeInfo,
  runBridgeForwarder,
  type BridgeConnectionFactory,
} from "./bridge.ts";

function createDemoFactory(state: { closed: number }): BridgeConnectionFactory {
  return (kind, transport) => ({
    handleMessage(message) {
      const record = message as {
        id?: unknown;
        method?: string;
        params?: unknown;
      };
      if (record.method === "ping") {
        transport.send({
          jsonrpc: "2.0",
          id: typeof record.id === "number" ? record.id : 1,
          result: { kind, echo: record.params ?? null },
        });
      } else if (record.method === "notify") {
        transport.send({
          jsonrpc: "2.0",
          method: "server_note",
          params: { kind },
        });
      }
    },
    close() {
      state.closed += 1;
    },
  });
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`等待超时：${label}`)),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function waitForLine(
  lines: string[],
  index: number,
  timeoutMs = 2000,
): Promise<string> {
  const start = Date.now();
  while (lines.length <= index) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`等待输出第 ${index} 行超时，已有：${JSON.stringify(lines)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return lines[index];
}

test("parseBridgeInfo 校验字段", () => {
  const valid = {
    version: 1,
    port: 3456,
    token: "abc",
    pid: 100,
    createdAt: "2026-12-23T00:00:00.000Z",
  };
  assert.deepEqual(parseBridgeInfo(valid), valid);
  assert.equal(parseBridgeInfo({ ...valid, version: 2 }), undefined);
  assert.equal(parseBridgeInfo({ ...valid, port: 0 }), undefined);
  assert.equal(parseBridgeInfo({ ...valid, token: "" }), undefined);
  assert.equal(parseBridgeInfo(null), undefined);
  assert.equal(parseBridgeInfo([]), undefined);
});

test("桥接服务：鉴权、消息往返、长轮询、断开与端口文件清理", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mp-bridge-test-"));
  const state = { closed: 0 };
  const server = new ProtocolBridgeServer({
    userDataDir: dir,
    createConnection: createDemoFactory(state),
    pollTimeoutMs: 60,
  });
  try {
    const info = await server.start();
    assert.equal(server.getInfo()?.token, info.token);
    const onDisk = await readBridgeInfo(dir);
    assert.deepEqual(onDisk, info);
    const base = `http://127.0.0.1:${info.port}`;
    const auth = {
      Authorization: `Bearer ${info.token}`,
      "Content-Type": "application/json",
    };

    const unauthorized = await fetch(`${base}/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "mcp" }),
    });
    assert.equal(unauthorized.status, 401);

    const badKind = await fetch(`${base}/connect`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ kind: "other" }),
    });
    assert.equal(badKind.status, 400);

    const connect = await fetch(`${base}/connect`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ kind: "mcp" }),
    });
    assert.equal(connect.status, 200);
    const { connectionId } = (await connect.json()) as {
      connectionId: string;
    };
    assert.ok(connectionId);

    const query = `?connectionId=${encodeURIComponent(connectionId)}`;
    const badJson = await fetch(`${base}/message${query}`, {
      method: "POST",
      headers: auth,
      body: "{bad",
    });
    assert.equal(badJson.status, 200);
    const parsePoll = await fetch(`${base}/poll${query}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const parsePayload = (await parsePoll.json()) as {
      messages: Array<{ error?: { code?: number } }>;
      closed: boolean;
    };
    assert.equal(parsePayload.closed, false);
    assert.equal(parsePayload.messages.length, 1);
    assert.equal(parsePayload.messages[0].error?.code, -32700);

    // 空轮询在超时后返回空消息
    const started = Date.now();
    const emptyPoll = await fetch(`${base}/poll${query}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const emptyPayload = (await emptyPoll.json()) as {
      messages: unknown[];
      closed: boolean;
    };
    assert.deepEqual(emptyPayload, { messages: [], closed: false });
    assert.ok(Date.now() - started >= 30);

    await fetch(`${base}/message${query}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "ping",
        params: { v: 1 },
      }),
    });
    const pingPoll = await fetch(`${base}/poll${query}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const pingPayload = (await pingPoll.json()) as {
      messages: Array<{ id?: number; result?: { kind?: string } }>;
    };
    assert.equal(pingPayload.messages[0].id, 5);
    assert.deepEqual(pingPayload.messages[0].result, {
      kind: "mcp",
      echo: { v: 1 },
    });

    await fetch(`${base}/message${query}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notify" }),
    });
    const notifyPoll = await fetch(`${base}/poll${query}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    const notifyPayload = (await notifyPoll.json()) as {
      messages: Array<{ method?: string; params?: unknown }>;
    };
    assert.equal(notifyPayload.messages[0].method, "server_note");
    assert.deepEqual(notifyPayload.messages[0].params, { kind: "mcp" });

    // 挂起的轮询在断开时被唤醒并收到 closed 标记
    const pendingPoll = fetch(`${base}/poll?connectionId=${encodeURIComponent(connectionId)}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const disconnect = await fetch(`${base}/disconnect${query}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${info.token}` },
    });
    assert.equal(disconnect.status, 200);
    const closedPoll = await pendingPoll;
    assert.deepEqual(await closedPoll.json(), { messages: [], closed: true });
    const missingPoll = await fetch(`${base}/poll${query}`, {
      headers: { Authorization: `Bearer ${info.token}` },
    });
    assert.equal(missingPoll.status, 404);
    assert.ok(state.closed >= 1);

    await server.stop();
    assert.equal(await readBridgeInfo(dir), undefined);
    await assert.rejects(fs.access(bridgeInfoPath(dir)));
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("runBridgeForwarder 转发 NDJSON 并在输入结束时收尾", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mp-fwd-test-"));
  const state = { closed: 0 };
  const server = new ProtocolBridgeServer({
    userDataDir: dir,
    createConnection: createDemoFactory(state),
    pollTimeoutMs: 200,
  });
  try {
    const info = await server.start();
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        lines.push(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    });
    const forwarder = runBridgeForwarder({
      kind: "acp",
      bridge: info,
      input,
      output,
    });
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "ping",
        params: { v: 2 },
      }) + "\n",
    );
    const first = JSON.parse(await waitForLine(lines, 0)) as {
      id?: number;
      result?: unknown;
    };
    assert.equal(first.id, 1);
    assert.deepEqual(first.result, { kind: "acp", echo: { v: 2 } });

    input.write(
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) + "\n",
    );
    const second = JSON.parse(await waitForLine(lines, 1)) as {
      id?: number;
      result?: unknown;
    };
    assert.equal(second.id, 2);
    assert.deepEqual(second.result, { kind: "acp", echo: null });

    input.end();
    await withTimeout(forwarder, 3000, "转发器结束");
    assert.ok(state.closed >= 1);
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("主进程关闭时转发器自动退出", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mp-fwd-close-"));
  const state = { closed: 0 };
  const server = new ProtocolBridgeServer({
    userDataDir: dir,
    createConnection: createDemoFactory(state),
    pollTimeoutMs: 500,
  });
  try {
    const info = await server.start();
    const input = new PassThrough();
    const output = new PassThrough();
    let out = "";
    output.on("data", (chunk: Buffer | string) => {
      out += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    const forwarder = runBridgeForwarder({
      kind: "mcp",
      bridge: info,
      input,
      output,
    });
    input.write(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" }) + "\n",
    );
    const start = Date.now();
    while (!out.includes('"id":3')) {
      if (Date.now() - start > 2000) throw new Error("未收到 ping 响应");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await server.stop();
    await withTimeout(forwarder, 5000, "主进程关闭后转发器退出");
    input.destroy();
  } finally {
    await server.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
