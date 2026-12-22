import { contextBridge, ipcRenderer } from "electron";
import type {
  AccountInput,
  AccountSelections,
  BrowserBounds,
  ContentType,
  PublishDraft,
} from "../shared/types";
contextBridge.exposeInMainWorld("multiPublish", {
  getData: () => ipcRenderer.invoke("data:get"),
  getVersion: () => ipcRenderer.invoke("app:version"),
  getRecovery: () => ipcRenderer.invoke("data:recovery"),
  checkUpdate: () => ipcRenderer.invoke("app:checkUpdate"),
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
