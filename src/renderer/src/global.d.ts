import type {
  AccountInput,
  AppData,
  AppUpdateInstallResult,
  AppUpdateProgress,
  BrowserBounds,
  ContentType,
  PluginSourceInfo,
  PluginSourceInput,
  PluginUpdateCheckResult,
  PluginUpdateRunResult,
  PublishDraft,
  UpdateCheckResult,
} from "../../shared/types";
import type { PlatformDefinition } from "../../shared/platforms";
import type { PageVersionReport } from "../../shared/page-versions";
declare global {
  interface PluginErrorInfo {
    file: string;
    error: string;
  }
  interface PluginInfo {
    file: string;
    id: string;
    name: string;
    version?: string;
    author?: string;
    schemaVersion: 1 | 2;
    engine?: string;
  }
  interface BuiltinPluginInfo {
    id: string;
    name: string;
    color: string;
    overridden: boolean;
    file?: string;
    version?: string;
    author?: string;
    schemaVersion?: 1 | 2;
    engine?: string;
  }
  interface PluginActionResult {
    ok: boolean;
    message: string;
    cancelled?: boolean;
  }
  interface PluginSnapshot {
    dir: string;
    platforms: PlatformDefinition[];
    plugins: PluginInfo[];
    builtins: BuiltinPluginInfo[];
    errors: PluginErrorInfo[];
  }
  interface Window {
    multiPublish: {
      getData(): Promise<AppData>;
      getVersion(): Promise<string>;
      getRecovery(): Promise<{
        recovered: boolean;
        source: "primary" | "backup" | "temporary" | "empty";
        warning?: string;
      }>;
      getPageVersions(): Promise<PageVersionReport>;
      checkPageVersions(): Promise<PageVersionReport>;
      onPageVersionsUpdated(
        callback: (report: PageVersionReport) => void,
      ): () => void;
      getPlugins(): Promise<PluginSnapshot>;
      reloadPlugins(): Promise<PluginSnapshot>;
      openPluginDir(): Promise<void>;
      importPluginFile(): Promise<PluginActionResult>;
      importPluginText(
        text: string,
        fileNameHint?: string,
      ): Promise<PluginActionResult>;
      readPluginText(fileName: string): Promise<string | null>;
      updatePlugin(
        fileName: string,
        text: string,
      ): Promise<PluginActionResult>;
      exportPlugin(fileName: string): Promise<PluginActionResult>;
      removePlugin(fileName: string): Promise<PluginActionResult>;
      readBuiltinPluginText(id: string): Promise<string | null>;
      saveBuiltinPlugin(id: string, text: string): Promise<PluginActionResult>;
      resetBuiltinPlugin(id: string): Promise<PluginActionResult>;
      exportBuiltinPlugin(id: string): Promise<PluginActionResult>;
      checkPluginUpdates(
        sourceId?: string,
      ): Promise<PluginUpdateCheckResult>;
      updateRemotePlugins(
        ids?: string[],
        sourceId?: string,
      ): Promise<PluginUpdateRunResult>;
      importPluginsFromSource(
        sourceId?: string,
        ids?: string[],
      ): Promise<PluginUpdateRunResult>;
      listPluginSources(): Promise<PluginSourceInfo[]>;
      addPluginSource(input: PluginSourceInput): Promise<PluginSourceInfo>;
      removePluginSource(id: string): Promise<void>;
      pickPluginSourceDir(): Promise<string | null>;
      checkUpdate(): Promise<UpdateCheckResult>;
      installUpdate(url: string): Promise<AppUpdateInstallResult>;
      cancelUpdate(): Promise<void>;
      onUpdateProgress(
        callback: (progress: AppUpdateProgress) => void,
      ): () => void;
      openUpdateUrl(url: string): Promise<void>;
      addAccount(x: AccountInput): Promise<AppData>;
      removeAccount(id: string): Promise<AppData>;
      setAccountSelection(
        type: ContentType,
        accountIds: string[],
      ): Promise<AppData>;
      showBrowser(id: string, target?: "home" | "publish"): Promise<void>;
      hideBrowser(): Promise<void>;
      closeBrowser(id: string): Promise<void>;
      setBrowserBounds(b: BrowserBounds): Promise<void>;
      browserNavigate(
        a: "back" | "forward" | "reload" | "home",
        id: string,
      ): Promise<void>;
      pickFiles(k: "video" | "images" | "cover"): Promise<string[]>;
      extractCover(
        videoPath: string,
      ): Promise<{ path: string; dataUrl: string } | undefined>;
      createPublish(
        d: Omit<PublishDraft, "id" | "createdAt">,
      ): Promise<AppData>;
      autoPublish(draftId: string): Promise<AppData>;
      openTask(id: string): Promise<AppData>;
      retryTask(id: string): Promise<AppData>;
      completeTask(id: string): Promise<AppData>;
      failTask(id: string, reason: string): Promise<AppData>;
      onDataChanged(callback: () => void): () => void;
    };
  }
}
export {};
