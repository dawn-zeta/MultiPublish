import type { WebContents } from "electron";
import type { PlatformDefinition } from "../../shared/platforms.ts";
import type { PublishReadyWaitOptions } from "../publish-upload-watchdog.ts";

export interface PlatformRuntime {
  sleep(ms: number): Promise<void>;
  log(message: string): Promise<void> | void;
}

export interface LoginBaseState {
  name: string;
  visibleLogin: boolean;
  loginText: boolean;
  text: string;
}

export interface LoginContext {
  wc: WebContents;
  url: string;
  host: string;
  pathname: string;
  base: LoginBaseState;
}

export interface LoginDecision {
  loggedIn: boolean;
  name?: string;
}

export interface ScheduleResult {
  ok: boolean;
  note: string;
}

export interface PlatformFileInput {
  nodeId: number;
  accept: string;
}

export interface PlatformFileHost {
  getFileInputs(wc: WebContents): Promise<PlatformFileInput[]>;
  setFileInput(wc: WebContents, nodeId: number, files: string[]): Promise<void>;
}

export interface PlatformUploadHost extends PlatformFileHost {
  clickButtonByText(
    wc: WebContents,
    texts: string[],
    preferBottom?: boolean,
    trustedOnly?: boolean,
  ): Promise<boolean>;
}

export interface DeclarationResult {
  needed?: boolean;
  fixed?: boolean;
  found?: boolean;
  value?: string;
}

export interface PlatformCapabilities {
  /** 是否支持平台原生定时发布 */
  schedule: boolean;
  /** 发布选项里“声明原创”是否对该平台生效 */
  declareOriginal: boolean;
  /**
   * 编辑页就绪检测方式：
   * - exclusive：仅使用插件自带的 editorReady，不再走通用兜底
   * - additive：先跑插件 editorReady，再叠加通用兜底
   * - generic：仅走通用兜底
   */
  editorCheck: "exclusive" | "additive" | "generic";
  /** 作品管理页验真目标地址（可按当前 URL 动态计算，如小红书国内外站点） */
  verifyManagerUrl?: (currentUrl: string) => string;
  /** 平台截断标题时，验真只比对前 N 个字符 */
  verifyTitleTrimLength?: number;
  /** 标题必须出现在作品管理页时才认验真，用于避免停留在投稿页误判 */
  verifyManageUrlPattern?: RegExp;
  /** 视频号这类需要从列表接口证据验真的平台 */
  verifyPostList?: boolean;
  /** 验真命中后是否只读回查原创声明状态 */
  verifyOriginalDeclaration?: boolean;
  /** 头条封面注入兜底 */
  injectCover?: (
    wc: WebContents,
    coverPath: string,
    excludeNodeId: number,
    host: PlatformFileHost,
  ) => Promise<boolean>;
  /** 头条封面拖拽/DataTransfer 注入 */
  dropCover?: (wc: WebContents, coverPath: string) => Promise<boolean>;
}

export interface BuiltinPlatformPlugin {
  meta: PlatformDefinition;
  capabilities: PlatformCapabilities;
  evaluateLogin(ctx: LoginContext): LoginDecision | Promise<LoginDecision>;
  editorReady?: (
    wc: WebContents,
    ctx: { uploadFailure?: string },
  ) => Promise<boolean>;
  waitForPublishReady?: (
    wc: WebContents,
    timeout: number,
    options?: PublishReadyWaitOptions,
  ) => Promise<boolean>;
  setSchedule?: (
    wc: WebContents,
    scheduledAt: string,
  ) => Promise<ScheduleResult>;
  cleanupUploadPage?: (
    wc: WebContents,
    mode: "restored" | "zombie",
  ) => Promise<{ clicked?: number } | undefined>;
  uploadVideo?: (
    wc: WebContents,
    file: string,
    host: PlatformUploadHost,
  ) => Promise<number>;
  selectDeclaration?: (
    wc: WebContents,
    force?: boolean,
  ) => Promise<DeclarationResult>;
}
