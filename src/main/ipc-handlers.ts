import { app, dialog, ipcMain, net, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  AccountInput,
  AppUpdateProgress,
  BrowserBounds,
  ContentType,
  PublishDraft,
} from "../shared/types";
import type { AppService } from "./app-service.ts";
import { APP_VERSION } from "./app-version.ts";
import {
  installAppUpdate,
  launchWindowsInstaller,
  type UpdateFetch,
} from "./app-updater.ts";
import {
  ensurePluginDir,
  findPluginByFile,
  getPluginDir,
  type PluginActionResult,
} from "./plugin-registry.ts";

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface IpcContext {
  getWindow(): Electron.BrowserWindow | null;
}

export function registerIpc(service: AppService, context: IpcContext): void {
  const win = () => context.getWindow();
  let updateAbort: AbortController | undefined;

  ipcMain.handle("data:get", () => service.getData());
  ipcMain.handle("app:version", () => service.getVersion());
  ipcMain.handle("app:checkUpdate", () => service.checkAppUpdate());
  ipcMain.handle("app:installUpdate", async (_e, rawUrl: string) => {
    if (updateAbort) return { ok: false, message: "更新正在下载或安装中，请稍候" };
    const controller = new AbortController();
    updateAbort = controller;
    const sendProgress = (progress: AppUpdateProgress) => {
      const target = win();
      if (target && !target.isDestroyed())
        target.webContents.send("app:updateProgress", progress);
    };
    try {
      const result = await installAppUpdate({
        url: String(rawUrl ?? ""),
        platform: process.platform,
        isPackaged: app.isPackaged,
        installDir: path.dirname(app.getPath("exe")),
        downloadDir: path.join(app.getPath("temp"), "multipublish-updates"),
        userAgent: "MultiPublish/" + APP_VERSION,
        fetchImpl: net.fetch as unknown as UpdateFetch,
        signal: controller.signal,
        onProgress: sendProgress,
        openPath: (filePath) => shell.openPath(filePath),
        launchInstaller: launchWindowsInstaller,
      });
      if (result.ok && result.started) {
        sendProgress({
          phase: "installing",
          message: result.message,
          percent: 100,
        });
        setTimeout(() => app.quit(), 800);
      }
      return result;
    } finally {
      if (updateAbort === controller) updateAbort = undefined;
    }
  });
  ipcMain.handle("app:cancelUpdate", () => {
    updateAbort?.abort();
  });
  ipcMain.handle("app:openUpdateUrl", async (_e, rawUrl: string) => {
    let parsed: URL;
    try {
      parsed = new URL(String(rawUrl));
    } catch {
      throw new Error("更新地址无效");
    }
    if (
      parsed.protocol !== "https:" ||
      !(parsed.hostname === "github.com" || parsed.hostname.endsWith(".github.com"))
    )
      throw new Error("只允许打开 GitHub 的发布页地址");
    await shell.openExternal(parsed.toString());
  });
  ipcMain.handle("data:recovery", () => service.getRecovery());
  ipcMain.handle("pageVersions:get", () => service.getPageVersions());
  ipcMain.handle("pageVersions:check", () => service.checkPageVersions());
  ipcMain.handle("plugins:check-updates", (_e, sourceId?: unknown) =>
    service.checkPluginUpdates(sourceId),
  );
  ipcMain.handle(
    "plugins:update-remote",
    (_e, ids?: unknown, sourceId?: unknown) =>
      service.updateRemotePlugins(ids, sourceId),
  );
  ipcMain.handle(
    "plugins:import-from-source",
    (_e, sourceId?: unknown, ids?: unknown) =>
      service.importPluginsFromSource(sourceId, ids),
  );
  ipcMain.handle("plugins:sources-list", () => service.listPluginSources());
  ipcMain.handle("plugins:sources-add", (_e, input: unknown) =>
    service.addPluginSource(input),
  );
  ipcMain.handle("plugins:sources-remove", (_e, id: unknown) =>
    service.removePluginSource(id),
  );
  ipcMain.handle("plugins:sources-pick-dir", async (): Promise<string | null> => {
    const parent = win();
    if (!parent) return null;
    const result = await dialog.showOpenDialog(parent, {
      title: "选择本地插件库目录",
      properties: ["openDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle("plugins:list", () => service.getPluginsSnapshot());
  ipcMain.handle("plugins:reload", () => service.reloadPlugins());
  ipcMain.handle("plugins:open-dir", async () => {
    const dir = await ensurePluginDir();
    const error = await shell.openPath(dir);
    if (error) throw new Error("打开插件目录失败：" + error);
  });
  ipcMain.handle("plugins:import-file", async (): Promise<PluginActionResult> => {
    const parent = win();
    if (!parent) return { ok: false, message: "导入失败：窗口不可用" };
    const result = await dialog.showOpenDialog(parent, {
      title: "导入插件配置",
      properties: ["openFile"],
      filters: [{ name: "插件配置 (JSON)", extensions: ["json"] }],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath)
      return { ok: false, cancelled: true, message: "已取消导入" };
    let text: string;
    try {
      text = await fs.readFile(filePath, "utf8");
    } catch (error) {
      return { ok: false, message: "读取文件失败：" + errorMessage(error) };
    }
    return service.importPluginText(text, path.basename(filePath));
  });
  ipcMain.handle(
    "plugins:import-text",
    (_e, text: string, fileNameHint?: string) =>
      service.importPluginText(
        String(text ?? ""),
        typeof fileNameHint === "string" ? fileNameHint : undefined,
      ),
  );
  ipcMain.handle("plugins:read-text", async (_e, fileName: string) => {
    const text = await service.readPluginText(String(fileName ?? ""));
    return text === undefined ? null : text;
  });
  ipcMain.handle("plugins:update", (_e, fileName: string, text: string) =>
    service.updatePlugin(String(fileName ?? ""), String(text ?? "")),
  );
  ipcMain.handle("plugins:remove", (_e, fileName: string) =>
    service.removePlugin(String(fileName ?? "")),
  );
  ipcMain.handle(
    "plugins:export",
    async (_e, fileName: string): Promise<PluginActionResult> => {
      const name = String(fileName ?? "");
      const text = await service.readPluginText(name);
      if (text === undefined)
        return { ok: false, message: "导出失败：读取插件文件失败" };
      const parent = win();
      if (!parent) return { ok: false, message: "导出失败：窗口不可用" };
      let defaultDir: string;
      try {
        defaultDir = app.getPath("documents");
      } catch {
        defaultDir = getPluginDir();
      }
      const result = await dialog.showSaveDialog(parent, {
        title: "导出插件配置",
        defaultPath: path.join(defaultDir, name),
        filters: [{ name: "插件配置 (JSON)", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath)
        return { ok: false, cancelled: true, message: "已取消导出" };
      try {
        await fs.writeFile(result.filePath, text, "utf8");
      } catch (error) {
        return {
          ok: false,
          message: "导出失败：无法写入所选位置：" + errorMessage(error),
        };
      }
      const info = findPluginByFile(name);
      return {
        ok: true,
        message: `已导出插件「${info?.name ?? name}」：${path.basename(result.filePath)}`,
      };
    },
  );
  ipcMain.handle(
    "plugins:read-builtin-text",
    async (_e, id: string): Promise<string | null> => {
      const text = await service.readBuiltinPluginText(String(id ?? ""));
      return text === undefined ? null : text;
    },
  );
  ipcMain.handle(
    "plugins:save-builtin",
    (_e, id: string, text: string): Promise<PluginActionResult> =>
      service.saveBuiltinPluginText(String(id ?? ""), String(text ?? "")),
  );
  ipcMain.handle(
    "plugins:reset-builtin",
    (_e, id: string): Promise<PluginActionResult> =>
      service.resetBuiltinPlugin(String(id ?? "")),
  );
  ipcMain.handle(
    "plugins:export-builtin",
    async (_e, id: string): Promise<PluginActionResult> => {
      const builtinId = String(id ?? "");
      const text = await service.readBuiltinPluginText(builtinId);
      if (text === undefined)
        return { ok: false, message: "导出失败：未知的内置平台" };
      const snapshot = service.getPluginsSnapshot();
      const info = snapshot.builtins.find((item) => item.id === builtinId);
      if (!info) return { ok: false, message: "导出失败：未知的内置平台" };
      const parent = win();
      if (!parent) return { ok: false, message: "导出失败：窗口不可用" };
      let defaultDir: string;
      try {
        defaultDir = app.getPath("documents");
      } catch {
        defaultDir = getPluginDir();
      }
      const result = await dialog.showSaveDialog(parent, {
        title: "导出内置平台配置",
        defaultPath: path.join(defaultDir, `${builtinId}.json`),
        filters: [{ name: "插件配置 (JSON)", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath)
        return { ok: false, cancelled: true, message: "已取消导出" };
      try {
        await fs.writeFile(result.filePath, text, "utf8");
      } catch (error) {
        return {
          ok: false,
          message: "导出失败：无法写入所选位置：" + errorMessage(error),
        };
      }
      return {
        ok: true,
        message: `已导出内置平台「${info.name}」：${path.basename(result.filePath)}`,
      };
    },
  );
  ipcMain.handle("browser:close", (_e, id: string) =>
    service.closeBrowser(String(id ?? "")),
  );
  ipcMain.handle("account:add", (_e, input: AccountInput) =>
    service.addAccount(input),
  );
  ipcMain.handle("account:remove", (_e, id: string) =>
    service.removeAccount(String(id ?? "")),
  );
  ipcMain.handle(
    "browser:show",
    async (_e, id: string, target: "home" | "publish" = "home") => {
      await service.showBrowser(String(id ?? ""), target);
    },
  );
  ipcMain.handle("browser:hide", () => service.hideBrowser());
  ipcMain.handle("browser:bounds", (_e, bounds: BrowserBounds) =>
    service.setBrowserBounds(bounds),
  );
  ipcMain.handle(
    "browser:navigate",
    (_e, action: "back" | "forward" | "reload" | "home", id: string) =>
      service.browserNavigate(action, String(id ?? "")),
  );
  ipcMain.handle("video:cover", async (_e, videoPath: string) => {
    try {
      return { ok: true, ...(await service.extractVideoCover(videoPath)) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle(
    "file:pick",
    async (_e, kind: "video" | "images" | "cover") => {
      const parent = win();
      if (!parent) return [];
      const r = await dialog.showOpenDialog(parent, {
        properties:
          kind === "images" ? ["openFile", "multiSelections"] : ["openFile"],
        filters:
          kind === "video"
            ? [{ name: "视频", extensions: ["mp4", "mov", "mkv", "webm"] }]
            : [{ name: "图片", extensions: ["jpg", "jpeg", "png", "webp"] }],
      });
      return r.canceled ? [] : r.filePaths;
    },
  );
  ipcMain.handle(
    "publish:create",
    async (_e, draft: Omit<PublishDraft, "id" | "createdAt">) =>
      service.createDraft(draft),
  );
  ipcMain.handle("publish:auto", async (_e, draftId: string) =>
    service.autoPublish(String(draftId ?? "")),
  );
  ipcMain.handle("task:retry", async (_e, id: string) =>
    service.retryTask(String(id ?? "")),
  );
  ipcMain.handle("task:open", async (_e, id: string) =>
    service.openTask(String(id ?? "")),
  );
  ipcMain.handle("task:complete", (_e, id: string) =>
    service.completeTask(String(id ?? "")),
  );
  ipcMain.handle("task:fail", (_e, id: string, reason: string) =>
    service.failTask(String(id ?? ""), String(reason ?? "")),
  );
  ipcMain.handle(
    "account:selection",
    (_e, type: ContentType, accountIds: string[]) =>
      service.updateAccountSelection(type, accountIds),
  );
}
