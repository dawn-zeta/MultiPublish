import assert from "node:assert/strict";
import test from "node:test";
import {
  RpcError,
  RPC_ERROR_CODES,
  RpcPeer,
  type RpcTransport,
} from "./rpc.ts";
import { NdjsonDecoder } from "./ndjson.ts";

function collectTransport(): RpcTransport & { messages: unknown[] } {
  const messages: unknown[] = [];
  return {
    messages,
    send(message: unknown) {
      messages.push(structuredClone(message));
    },
  };
}

function createLinkedPeers() {
  let peerA!: RpcPeer;
  let peerB!: RpcPeer;
  peerA = new RpcPeer({
    send(message) {
      const copy = structuredClone(message);
      queueMicrotask(() => {
        void peerB.handleMessage(copy);
      });
    },
  });
  peerB = new RpcPeer({
    send(message) {
      const copy = structuredClone(message);
      queueMicrotask(() => {
        void peerA.handleMessage(copy);
      });
    },
  });
  return { peerA, peerB };
}

test("NdjsonDecoder 支持分片、CRLF、空行与末尾无换行", () => {
  const lines: string[] = [];
  const decoder = new NdjsonDecoder((line) => lines.push(line));
  decoder.push('{"a":1}\n\n{"b":');
  decoder.push('2}\r\n   \n{"c":');
  decoder.push("3}");
  decoder.flush();
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("NdjsonDecoder 超长行触发 onOverflow 并丢弃缓冲", () => {
  let overflow = 0;
  const lines: string[] = [];
  const decoder = new NdjsonDecoder((line) => lines.push(line), {
    maxLineBytes: 8,
    onOverflow: () => {
      overflow += 1;
    },
  });
  decoder.push("123456789012345");
  decoder.push('{"ok":1}\n');
  assert.equal(overflow, 1);
  assert.deepEqual(lines, ['{"ok":1}']);
});

test("双向请求/响应与通知", async () => {
  const { peerA, peerB } = createLinkedPeers();
  const notifications: unknown[] = [];
  peerB.onRequest("echo", (params, ctx) => ({ params, method: ctx.method }));
  peerB.onNotification("note", (params) => {
    notifications.push(params);
  });
  const result = await peerA.request("echo", { x: 1 });
  assert.deepEqual(result, { params: { x: 1 }, method: "echo" });
  peerA.notify("note", { hello: "world" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(notifications, [{ hello: "world" }]);

  // 服务端在处理请求期间反向请求客户端
  peerA.onRequest("askClient", (params) => ({ answer: params }));
  peerB.onRequest("serverInitiated", async (_params, ctx) =>
    ctx.peer.request("askClient", { q: 42 }),
  );
  const reverse = await peerA.request("serverInitiated", {});
  assert.deepEqual(reverse, { answer: { q: 42 } });
});

test("错误码：方法不存在、参数错误、处理异常", async () => {
  const { peerA, peerB } = createLinkedPeers();
  peerB.onRequest("badParams", () => {
    throw new RpcError(RPC_ERROR_CODES.INVALID_PARAMS, "参数不合法");
  });
  peerB.onRequest("boom", () => {
    throw new Error("内部炸了");
  });
  await assert.rejects(
    peerA.request("missingMethod"),
    (error: unknown) =>
      error instanceof RpcError && error.code === RPC_ERROR_CODES.METHOD_NOT_FOUND,
  );
  await assert.rejects(
    peerA.request("badParams"),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INVALID_PARAMS &&
      error.message === "参数不合法",
  );
  await assert.rejects(
    peerA.request("boom"),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.INTERNAL_ERROR &&
      error.message.includes("内部炸了"),
  );
});

test("解析失败、批量请求与非法 jsonrpc 返回协议错误", async () => {
  const transport = collectTransport();
  const peer = new RpcPeer(transport);
  await peer.handleRawLine("{bad json");
  assert.equal(transport.messages.length, 1);
  assert.deepEqual(transport.messages[0], {
    jsonrpc: "2.0",
    id: null,
    error: { code: RPC_ERROR_CODES.PARSE_ERROR, message: "Parse error" },
  });
  await peer.handleMessage([
    { jsonrpc: "2.0", id: 1, method: "ping" },
  ]);
  const batchResponse = transport.messages[1] as {
    id: unknown;
    error: { code: number; message: string };
  };
  assert.equal(batchResponse.id, null);
  assert.equal(batchResponse.error.code, RPC_ERROR_CODES.INVALID_REQUEST);
  assert.match(batchResponse.error.message, /batches/i);
  await peer.handleMessage({ jsonrpc: "1.0", id: 9, method: "ping" });
  const versionResponse = transport.messages[2] as {
    id: unknown;
    error: { code: number };
  };
  assert.equal(versionResponse.id, 9);
  assert.equal(versionResponse.error.code, RPC_ERROR_CODES.INVALID_REQUEST);
});

test("$/cancel_request 中止进行中的请求且不返回响应", async () => {
  const transport = collectTransport();
  const peer = new RpcPeer(transport);
  let aborted = false;
  let started = false;
  peer.onRequest("slow", (_params, ctx) => {
    started = true;
    return new Promise<void>((resolve) => {
      ctx.signal.addEventListener("abort", () => {
        aborted = true;
        resolve();
      });
    });
  });
  const pending = peer.handleMessage({
    jsonrpc: "2.0",
    id: 7,
    method: "slow",
  });
  assert.equal(started, true);
  await peer.handleMessage({
    jsonrpc: "2.0",
    method: "$/cancel_request",
    params: { requestId: 7 },
  });
  await pending;
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(aborted, true);
  assert.equal(
    transport.messages.some((message) => (message as { id?: unknown }).id === 7),
    false,
  );
});

test("本地 AbortSignal 取消发出的请求并通知对端", async () => {
  const transport = collectTransport();
  const peer = new RpcPeer(transport);
  const controller = new AbortController();
  const request = peer.request("never", {}, { signal: controller.signal });
  controller.abort();
  await assert.rejects(
    request,
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.REQUEST_CANCELLED,
  );
  const cancelNotification = transport.messages.find(
    (message) =>
      (message as { method?: string }).method === "$/cancel_request",
  ) as { params?: { requestId?: number } } | undefined;
  assert.ok(cancelNotification);
  assert.equal(cancelNotification.params?.requestId, 1);
  // 之后对端迟到的响应不会导致异常
  await peer.handleMessage({ jsonrpc: "2.0", id: 1, result: { late: true } });
});

test("close 拒绝全部挂起请求并中止处理器", async () => {
  const transport = collectTransport();
  const peer = new RpcPeer(transport);
  let signalAborted = false;
  peer.onRequest("hang", (_params, ctx) => {
    return new Promise<void>((resolve) => {
      ctx.signal.addEventListener("abort", () => {
        signalAborted = true;
        resolve();
      });
    });
  });
  const handling = peer.handleMessage({
    jsonrpc: "2.0",
    id: 1,
    method: "hang",
  });
  const pending = peer.request("other");
  peer.close("测试关闭");
  await assert.rejects(
    pending,
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.CONNECTION_CLOSED &&
      error.message === "测试关闭",
  );
  await handling;
  assert.equal(signalAborted, true);
  assert.equal(peer.isClosed(), true);
  await assert.rejects(
    peer.request("afterClose"),
    (error: unknown) =>
      error instanceof RpcError &&
      error.code === RPC_ERROR_CODES.CONNECTION_CLOSED,
  );
});
