import { contextBridge, ipcRenderer } from "electron";
import type {
  AccountInput,
  AccountSelections,
  AppUpdateInstallResult,
  AppUpdateProgress,
  BrowserBounds,
  ContentType,
  PluginSourceInfo,
  PluginSourceInput,
  PluginUpdateCheckResult,
  PluginUpdateRunResult,
  PublishDraft,
} from "../shared/types";
import type { PageVersionReport } from "../shared/page-versions";
contextBridge.exposeInMainWorld("multiPublish", {
  getData: () => ipcRenderer.invoke("data:get"),
  getVersion: () => ipcRenderer.invoke("app:version"),
  getRecovery: () => ipcRenderer.invoke("data:recovery"),
  getPageVersions: () => ipcRenderer.invoke("pageVersions:get"),
  checkPageVersions: () => ipcRenderer.invoke("pageVersions:check"),
  onPageVersionsUpdated: (callback: (report: PageVersionReport) => void) => {
    const listener = (_event: unknown, report: PageVersionReport) =>
      callback(report);
    ipcRenderer.on("page-versions:updated", listener);
    return () => ipcRenderer.removeListener("page-versions:updated", listener);
  },
  checkUpdate: () => ipcRenderer.invoke("app:checkUpdate"),
  installUpdate: (url: string): Promise<AppUpdateInstallResult> =>
    ipcRenderer.invoke("app:installUpdate", url),
  cancelUpdate: (): Promise<void> => ipcRenderer.invoke("app:cancelUpdate"),
  onUpdateProgress: (callback: (progress: AppUpdateProgress) => void) => {
    const listener = (_event: unknown, progress: AppUpdateProgress) =>
      callback(progress);
    ipcRenderer.on("app:updateProgress", listener);
    return () => ipcRenderer.removeListener("app:updateProgress", listener);
  },
  openUpdateUrl: (url: string) => ipcRenderer.invoke("app:openUpdateUrl", url),
  getPlugins: () => ipcRenderer.invoke("plugins:list"),
  reloadPlugins: () => ipcRenderer.invoke("plugins:reload"),
  openPluginDir: () => ipcRenderer.invoke("plugins:open-dir"),
  importPluginFile: () => ipcRenderer.invoke("plugins:import-file"),
  importPluginText: (text: string, fileNameHint?: string) =>
    ipcRenderer.invoke("plugins:import-text", text, fileNameHint),
  readPluginText: (fileName: string) =>
    ipcRenderer.invoke("plugins:read-text", fileName),
  updatePlugin: (fileName: string, text: string) =>
    ipcRenderer.invoke("plugins:update", fileName, text),
  exportPlugin: (fileName: string) =>
    ipcRenderer.invoke("plugins:export", fileName),
  removePlugin: (fileName: string) =>
    ipcRenderer.invoke("plugins:remove", fileName),
  readBuiltinPluginText: (id: string) =>
    ipcRenderer.invoke("plugins:read-builtin-text", id),
  saveBuiltinPlugin: (id: string, text: string) =>
    ipcRenderer.invoke("plugins:save-builtin", id, text),
  resetBuiltinPlugin: (id: string) =>
    ipcRenderer.invoke("plugins:reset-builtin", id),
  exportBuiltinPlugin: (id: string) =>
    ipcRenderer.invoke("plugins:export-builtin", id),
  checkPluginUpdates: (sourceId?: string): Promise<PluginUpdateCheckResult> =>
    ipcRenderer.invoke("plugins:check-updates", sourceId),
  updateRemotePlugins: (
    ids?: string[],
    sourceId?: string,
  ): Promise<PluginUpdateRunResult> =>
    ipcRenderer.invoke("plugins:update-remote", ids, sourceId),
  importPluginsFromSource: (
    sourceId?: string,
    ids?: string[],
  ): Promise<PluginUpdateRunResult> =>
    ipcRenderer.invoke("plugins:import-from-source", sourceId, ids),
  listPluginSources: (): Promise<PluginSourceInfo[]> =>
    ipcRenderer.invoke("plugins:sources-list"),
  addPluginSource: (input: PluginSourceInput): Promise<PluginSourceInfo> =>
    ipcRenderer.invoke("plugins:sources-add", input),
  removePluginSource: (id: string): Promise<void> =>
    ipcRenderer.invoke("plugins:sources-remove", id),
  pickPluginSourceDir: (): Promise<string | null> =>
    ipcRenderer.invoke("plugins:sources-pick-dir"),
  addAccount: (x: AccountInput) => ipcRenderer.invoke("account:add", x),
  removeAccount: (id: string) => ipcRenderer.invoke("account:remove", id),
  setAccountSelection: (type: ContentType, accountIds: string[]) =>
    ipcRenderer.invoke("account:selection", type, accountIds),
  showBrowser: (id: string, target?: "home" | "publish") =>
    ipcRenderer.invoke("browser:show", id, target),
  hideBrowser: () => ipcRenderer.invoke("browser:hide"),
  closeBrowser: (id: string) => ipcRenderer.invoke("browser:close", id),
  setBrowserBounds: (b: BrowserBounds) =>
    ipcRenderer.invoke("browser:bounds", b),
  browserNavigate: (a: "back" | "forward" | "reload" | "home", id: string) =>
    ipcRenderer.invoke("browser:navigate", a, id),
  pickFiles: (k: "video" | "images" | "cover") =>
    ipcRenderer.invoke("file:pick", k),
  extractCover: (videoPath: string) =>
    ipcRenderer.invoke("video:cover", videoPath).then((result) => {
      if (!result?.ok) throw new Error(result?.error || "封面提取失败");
      return { path: result.path, dataUrl: result.dataUrl };
    }),
  createPublish: (d: Omit<PublishDraft, "id" | "createdAt">) =>
    ipcRenderer.invoke("publish:create", d),
  autoPublish: (draftId: string) => ipcRenderer.invoke("publish:auto", draftId),
  openTask: (id: string) => ipcRenderer.invoke("task:open", id),
  retryTask: (id: string) => ipcRenderer.invoke("task:retry", id),
  completeTask: (id: string) => ipcRenderer.invoke("task:complete", id),
  failTask: (id: string, reason: string) =>
    ipcRenderer.invoke("task:fail", id, reason),
  onDataChanged: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("data:changed", listener);
    return () => ipcRenderer.removeListener("data:changed", listener);
  },
});
