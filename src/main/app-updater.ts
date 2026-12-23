import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  AppUpdateInstallResult,
  AppUpdateProgress,
} from "../shared/types.ts";

export interface UpdateFetchResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel?(): Promise<unknown>;
    };
  } | null;
}

export interface UpdateFetchInit {
  headers?: Record<string, string>;
  redirect?: "follow";
  signal?: AbortSignal;
}

export type UpdateFetch = (
  url: string,
  init?: UpdateFetchInit,
) => Promise<UpdateFetchResponse>;

const INSTALLER_NAME_PATTERN =
  /^MultiPublish-(?:Setup-[0-9A-Za-z.-]+\.exe|macOS-[0-9A-Za-z.-]+\.(?:dmg|zip))$/;

const MB = 1024 * 1024;
const formatMb = (bytes: number) => (bytes / MB).toFixed(1) + " MB";
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** 只允许从 GitHub 的 Release 下载安装包，避免被伪造的更新地址利用 */
export function validateUpdateUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl ?? ""));
  } catch {
    throw new Error("更新地址无效");
  }
  if (parsed.protocol !== "https:") throw new Error("更新地址必须使用 https");
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && !host.endsWith(".github.com"))
    throw new Error("只允许从 GitHub 下载更新安装包");
  return parsed;
}

export function installerFileName(url: URL): string {
  const raw = decodeURIComponent(url.pathname.split("/").pop() || "");
  if (!INSTALLER_NAME_PATTERN.test(raw))
    throw new Error("安装包文件名不符合预期：" + (raw || "（空）"));
  return raw;
}

export function windowsInstallerArgs(installDir: string): string[] {
  // /S 静默安装；--updated 让安装器等待旧进程退出并按更新流程覆盖安装；--force-run 安装完成后重启应用
  return ["/S", "--updated", "--force-run", `/D=${installDir}`];
}

export function launchWindowsInstaller(
  installerPath: string,
  installDir: string,
): void {
  const child = spawn(installerPath, windowsInstallerArgs(installDir), {
    detached: true,
    stdio: "ignore",
    windowsVerbatimArguments: true,
  });
  child.on("error", () => undefined);
  child.unref();
}

async function cleanupDownloadDir(dir: string, keep: string): Promise<void> {
  try {
    const entries = await fs.readdir(dir);
    await Promise.all(
      entries
        .filter(
          (name) =>
            name !== keep &&
            name !== keep + ".part" &&
            /\.(?:exe|dmg|zip|part)$/i.test(name),
        )
        .map((name) =>
          fs.rm(path.join(dir, name), { force: true }).catch(() => undefined),
        ),
    );
  } catch {
    // 清理旧安装包失败不影响本次更新
  }
}

async function downloadUpdate(options: {
  url: URL;
  downloadDir: string;
  userAgent: string;
  fetchImpl: UpdateFetch;
  signal: AbortSignal;
  onProgress?: (progress: AppUpdateProgress) => void;
}): Promise<{ filePath: string; size: number }> {
  const fileName = installerFileName(options.url);
  await fs.mkdir(options.downloadDir, { recursive: true });
  await cleanupDownloadDir(options.downloadDir, fileName);
  const filePath = path.join(options.downloadDir, fileName);
  const partialPath = filePath + ".part";
  const response = await options.fetchImpl(options.url.toString(), {
    headers: {
      "User-Agent": options.userAgent,
      Accept: "application/octet-stream",
    },
    redirect: "follow",
    signal: options.signal,
  });
  if (!response.ok)
    throw new Error("下载安装包失败：GitHub 返回状态码 " + response.status);
  const totalHeader = Number(response.headers.get("content-length") || 0);
  const total =
    Number.isFinite(totalHeader) && totalHeader > 0
      ? Math.round(totalHeader)
      : undefined;
  const body = response.body;
  if (!body) throw new Error("下载安装包失败：没有返回文件内容");
  const reader = body.getReader();
  let received = 0;
  let lastSentAt = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastSentAt < 200) return;
    lastSentAt = now;
    options.onProgress?.({
      phase: "downloading",
      received,
      total,
      percent: total
        ? Math.min(100, Math.floor((received / total) * 100))
        : undefined,
    });
  };
  report(true);
  const handle = await fs.open(partialPath, "w");
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      if (options.signal.aborted) {
        await reader.cancel?.().catch(() => undefined);
        throw new DOMException("已取消下载", "AbortError");
      }
      await handle.write(value);
      received += value.byteLength;
      report();
    }
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.rm(partialPath, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    if (received === 0) throw new Error("下载安装包失败：文件内容为空");
    if (total && received !== total)
      throw new Error(
        `安装包下载不完整（应为 ${formatMb(total)}，实际 ${formatMb(received)}），请重试`,
      );
    await fs.rm(filePath, { force: true });
    await fs.rename(partialPath, filePath);
  } catch (error) {
    await fs.rm(partialPath, { force: true }).catch(() => undefined);
    throw error;
  }
  report(true);
  return { filePath, size: received };
}

export interface InstallUpdateOptions {
  url: string;
  platform: NodeJS.Platform;
  isPackaged: boolean;
  installDir: string;
  downloadDir: string;
  userAgent: string;
  fetchImpl: UpdateFetch;
  signal: AbortSignal;
  onProgress?: (progress: AppUpdateProgress) => void;
  openPath?: (filePath: string) => Promise<string>;
  launchInstaller?: (installerPath: string, installDir: string) => void;
}

export async function installAppUpdate(
  options: InstallUpdateOptions,
): Promise<AppUpdateInstallResult> {
  let parsed: URL;
  try {
    parsed = validateUpdateUrl(options.url);
    installerFileName(parsed);
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
  if (options.platform === "win32" && !options.isPackaged)
    return { ok: false, message: "当前为开发模式，无法自动安装更新" };
  if (options.platform !== "win32" && options.platform !== "darwin")
    return { ok: false, message: "当前系统暂不支持应用内自动安装更新" };
  try {
    const downloaded = await downloadUpdate({
      url: parsed,
      downloadDir: options.downloadDir,
      userAgent: options.userAgent,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    options.onProgress?.({
      phase: "verifying",
      received: downloaded.size,
      total: downloaded.size,
      percent: 100,
    });
    if (options.platform === "win32") {
      if (!options.launchInstaller) throw new Error("安装程序未初始化");
      options.launchInstaller(downloaded.filePath, options.installDir);
      return {
        ok: true,
        started: true,
        message: "安装包已下载完成，正在启动安装程序并重启应用",
      };
    }
    if (!options.openPath) throw new Error("无法打开下载好的安装包");
    const openError = await options.openPath(downloaded.filePath);
    if (openError) throw new Error("打开安装包失败：" + openError);
    return {
      ok: true,
      started: false,
      message: "安装包已下载并打开，请将 MultiPublish 拖入「应用程序」完成更新",
    };
  } catch (error) {
    if (
      options.signal.aborted ||
      (error instanceof Error && error.name === "AbortError")
    )
      return { ok: false, cancelled: true, message: "已取消下载更新" };
    return { ok: false, message: errorText(error) };
  }
}
