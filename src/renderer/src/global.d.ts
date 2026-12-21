import type {
  AccountInput,
  AppData,
  BrowserBounds,
  ContentType,
  PublishDraft,
  UpdateCheckResult,
} from "../../shared/types";
import type { PlatformDefinition } from "../../shared/platforms";
declare global {
  interface PluginErrorInfo {
    file: string;
    error: string;
  }
  interface PluginSnapshot {
    dir: string;
    platforms: PlatformDefinition[];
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
      getPlugins(): Promise<PluginSnapshot>;
      reloadPlugins(): Promise<PluginSnapshot>;
      openPluginDir(): Promise<void>;
      checkUpdate(): Promise<UpdateCheckResult>;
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
