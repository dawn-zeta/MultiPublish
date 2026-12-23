import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { AppUpdateProgress } from "../shared/types.ts";
import {
  installAppUpdate,
  installerFileName,
  validateUpdateUrl,
  windowsInstallerArgs,
  type UpdateFetch,
  type UpdateFetchResponse,
} from "./app-updater.ts";

const UPDATE_URL =
  "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.1.71/MultiPublish-Setup-0.1.71.exe";

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), "mp-updater-test-"));

function streamResponse(
  chunks: Uint8Array[],
  options: { total?: number; status?: number } = {},
): UpdateFetchResponse {
  let index = 0;
  const total =
    options.total ??
    chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  return {
    ok: (options.status ?? 200) < 400,
    status: options.status ?? 200,
    headers: {
      get: (name) =>
        name.toLowerCase() === "content-length" ? String(total) : null,
    },
    body: {
      getReader: () => ({
        read: async () => {
          const value = chunks[index++];
          return value
            ? { done: false, value }
            : { done: true, value: undefined };
        },
        cancel: async () => undefined,
      }),
    },
  };
}

const fetchStub = (response: UpdateFetchResponse): UpdateFetch => async () =>
  response;

test("只允许从 GitHub 的 https 发布地址下载安装包", () => {
  assert.doesNotThrow(() => validateUpdateUrl(UPDATE_URL));
  assert.throws(() => validateUpdateUrl("http://github.com/a.exe"), /https/);
  assert.throws(() => validateUpdateUrl("https://evil.example.com/a.exe"), /GitHub/);
  assert.throws(() => validateUpdateUrl("not a url"), /无效/);
  assert.equal(installerFileName(new URL(UPDATE_URL)), "MultiPublish-Setup-0.1.71.exe");
  assert.throws(
    () =>
      installerFileName(
        new URL("https://github.com/dawn-zeta/MultiPublish/releases/download/v1/evil.bat"),
      ),
    /文件名/,
  );
  assert.throws(
    () =>
      installerFileName(
        new URL("https://github.com/dawn-zeta/MultiPublish/releases/download/v1/..%2Fevil.exe"),
      ),
    /文件名/,
  );
});

test("Windows 静默安装参数包含更新标记与安装目录", () => {
  assert.deepEqual(windowsInstallerArgs("C:\\Program Files\\MultiPublish"), [
    "/S",
    "--updated",
    "--force-run",
    "/D=C:\\Program Files\\MultiPublish",
  ]);
});

test("打包版 Windows 下载校验后启动静默安装并上报进度", async () => {
  const dir = await tempDir();
  try {
    const downloadDir = path.join(dir, "updates");
    await fs.mkdir(downloadDir, { recursive: true });
    await fs.writeFile(path.join(downloadDir, "MultiPublish-Setup-0.1.70.exe"), "old");
    const chunks = [new TextEncoder().encode("hello "), new TextEncoder().encode("world")];
    const progress: AppUpdateProgress[] = [];
    const launched: Array<{ installerPath: string; installDir: string }> = [];
    const result = await installAppUpdate({
      url: UPDATE_URL,
      platform: "win32",
      isPackaged: true,
      installDir: "C:\\Users\\demo\\AppData\\Local\\Programs\\MultiPublish",
      downloadDir,
      userAgent: "MultiPublish/0.1.70",
      fetchImpl: fetchStub(streamResponse(chunks)),
      signal: new AbortController().signal,
      onProgress: (item) => progress.push(item),
      launchInstaller: (installerPath, installDir) =>
        launched.push({ installerPath, installDir }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.started, true);
    assert.equal(launched.length, 1);
    assert.equal(launched[0]!.installDir, "C:\\Users\\demo\\AppData\\Local\\Programs\\MultiPublish");
    const installerPath = launched[0]!.installerPath;
    assert.equal(await fs.readFile(installerPath, "utf8"), "hello world");
    assert.deepEqual(await fs.readdir(downloadDir), ["MultiPublish-Setup-0.1.71.exe"]);
    assert.equal(progress[0]?.phase, "downloading");
    assert.equal(progress[0]?.received, 0);
    assert.ok(progress.some((item) => item.phase === "verifying" && item.percent === 100));
    const lastDownload = [...progress].reverse().find((item) => item.phase === "downloading");
    assert.equal(lastDownload?.received, 11);
    assert.equal(lastDownload?.percent, 100);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("安装包大小不一致时报错且不启动安装", async () => {
  const dir = await tempDir();
  try {
    const launched: string[] = [];
    const result = await installAppUpdate({
      url: UPDATE_URL,
      platform: "win32",
      isPackaged: true,
      installDir: dir,
      downloadDir: path.join(dir, "updates"),
      userAgent: "MultiPublish/0.1.70",
      fetchImpl: fetchStub(
        streamResponse([new TextEncoder().encode("short")], { total: 999 }),
      ),
      signal: new AbortController().signal,
      launchInstaller: (installerPath) => launched.push(installerPath),
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /不完整/);
    assert.equal(launched.length, 0);
    assert.deepEqual(await fs.readdir(path.join(dir, "updates")), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("取消下载返回已取消状态并清理残留文件", async () => {
  const dir = await tempDir();
  try {
    const downloadDir = path.join(dir, "updates");
    const controller = new AbortController();
    const response: UpdateFetchResponse = {
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: {
        getReader: () => ({
          read: async () => {
            controller.abort();
            return { done: false, value: new TextEncoder().encode("chunk") };
          },
          cancel: async () => undefined,
        }),
      },
    };
    const result = await installAppUpdate({
      url: UPDATE_URL,
      platform: "win32",
      isPackaged: true,
      installDir: dir,
      downloadDir,
      userAgent: "MultiPublish/0.1.70",
      fetchImpl: fetchStub(response),
      signal: controller.signal,
      launchInstaller: () => assert.fail("取消后不应启动安装"),
    });
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.deepEqual(await fs.readdir(downloadDir), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("开发模式与不支持的系统不做下载", async () => {
  const dir = await tempDir();
  try {
    let called = false;
    const fetchImpl: UpdateFetch = async () => {
      called = true;
      return streamResponse([]);
    };
    const dev = await installAppUpdate({
      url: UPDATE_URL,
      platform: "win32",
      isPackaged: false,
      installDir: dir,
      downloadDir: path.join(dir, "updates"),
      userAgent: "MultiPublish/0.1.70",
      fetchImpl,
      signal: new AbortController().signal,
      launchInstaller: () => undefined,
    });
    assert.equal(dev.ok, false);
    assert.match(dev.message, /开发模式/);
    const linux = await installAppUpdate({
      url: UPDATE_URL,
      platform: "linux",
      isPackaged: true,
      installDir: dir,
      downloadDir: path.join(dir, "updates"),
      userAgent: "MultiPublish/0.1.70",
      fetchImpl,
      signal: new AbortController().signal,
    });
    assert.equal(linux.ok, false);
    assert.equal(called, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("macOS 下载后打开安装包并提示手动拖入应用程序", async () => {
  const dir = await tempDir();
  try {
    const url =
      "https://github.com/dawn-zeta/MultiPublish/releases/download/v0.1.71/MultiPublish-macOS-0.1.71-arm64.dmg";
    const opened: string[] = [];
    const result = await installAppUpdate({
      url,
      platform: "darwin",
      isPackaged: true,
      installDir: "/Applications/MultiPublish.app",
      downloadDir: path.join(dir, "updates"),
      userAgent: "MultiPublish/0.1.70",
      fetchImpl: fetchStub(streamResponse([new TextEncoder().encode("dmg")])),
      signal: new AbortController().signal,
      openPath: async (filePath) => {
        opened.push(filePath);
        return "";
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.started, false);
    assert.match(result.message, /应用程序/);
    assert.equal(opened.length, 1);
    assert.equal(await fs.readFile(opened[0]!, "utf8"), "dmg");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
