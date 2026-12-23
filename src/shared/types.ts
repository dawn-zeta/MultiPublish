export type BuiltinPlatform =
  | "douyin"
  | "kuaishou"
  | "xiaohongshu"
  | "toutiao"
  | "weixin"
  | "bilibili"
  | "qqmedia";
/** 平台 ID：内置平台为固定枚举值，自定义插件平台为插件清单中的任意合法 id */
export type Platform = BuiltinPlatform | (string & {});
export type LoginStatus = "checking" | "logged_in" | "logged_out";
export interface Account {
  id: string;
  platform: Platform;
  name: string;
  remark?: string;
  createdAt: string;
  lastOpenedAt?: string;
  loginStatus: LoginStatus;
}
export type ContentType = "video" | "image_text";
export type AccountSelections = Partial<Record<ContentType, string[]>>;
export type DouyinSyncTarget = "toutiao" | "fanqie" | "dongchedi";
export type TaskStatus =
  | "pending"
  | "opening"
  | "uploading"
  | "publishing"
  | "manual_required"
  | "success"
  | "failed";
export interface PublishDraft {
  id: string;
  type: ContentType;
  title: string;
  description: string;
  topics: string[];
  mediaPaths: string[];
  coverPath?: string;
  accountIds: string[];
  /** 抖音/小红书/视频号发布时勾选“声明原创” */
  declareOriginal?: boolean;
  /** 抖音发布时同步发送到的平台（需已在抖音绑定对应账号） */
  douyinSyncTargets?: DouyinSyncTarget[];
  /** 定时发布时间（ISO 8601）。设置后走平台原生定时发布，不立即发布。 */
  scheduledAt?: string;
  createdAt: string;
}
export interface PublishTask {
  id: string;
  draftId: string;
  accountId: string;
  platform: Platform;
  title: string;
  status: TaskStatus;
  message: string;
  createdAt: string;
  updatedAt: string;
}
export interface AppData {
  accounts: Account[];
  drafts: PublishDraft[];
  tasks: PublishTask[];
  accountSelections: AccountSelections;
}
export interface AccountInput {
  platform: Platform;
}
export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface UpdateCheckSuccess {
  ok: true;
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl?: string;
  downloadSize?: number;
  notes: string;
  publishedAt?: string;
  checkedAt: string;
}
export interface UpdateCheckFailure {
  ok: false;
  currentVersion: string;
  error: string;
  checkedAt: string;
}
export type UpdateCheckResult = UpdateCheckSuccess | UpdateCheckFailure;

export type AppUpdatePhase = "downloading" | "verifying" | "installing";
export interface AppUpdateProgress {
  phase: AppUpdatePhase;
  received?: number;
  total?: number;
  percent?: number;
  message?: string;
}
export interface AppUpdateInstallResult {
  ok: boolean;
  message: string;
  started?: boolean;
  cancelled?: boolean;
}

export type PluginSourceType = "github" | "git" | "local";

export interface PluginSourceInfo {
  id: string;
  name: string;
  type: PluginSourceType;
  /** GitHub 为 owner/repo，Git 为仓库地址，本地为绝对目录 */
  location: string;
  builtin?: boolean;
  addedAt?: string;
}

export interface PluginSourceInput {
  name?: string;
  type: PluginSourceType;
  location: string;
}

export type PluginUpdateSkipReason =
  | "engine"
  | "modified"
  | "untracked"
  | "missing-file"
  | "other-source";

export interface PluginUpdateCheckItem {
  id: string;
  name: string;
  status: "update" | "up-to-date" | "skipped" | "available";
  skipReason?: PluginUpdateSkipReason;
  skipMessage?: string;
  installedFile?: string;
  installedVersion?: string;
  latestVersion: string;
  engine: string;
  notes?: string;
}

export interface PluginUpdateCheckResult {
  ok: boolean;
  sourceId?: string;
  sourceName?: string;
  tag?: string;
  releaseUrl?: string;
  publishedAt?: string;
  checkedAt: string;
  currentEngineVersion: string;
  items: PluginUpdateCheckItem[];
  updates: number;
  message: string;
  error?: string;
  /** 插件仓库尚未创建或尚未发布正式插件版本，属于可预期状态而非检查失败 */
  unavailable?: boolean;
}

export interface PluginUpdateItemResult {
  id: string;
  ok: boolean;
  status: "updated" | "imported" | "failed" | "skipped";
  message: string;
  fromVersion?: string;
  toVersion?: string;
}

export interface PluginUpdateRunResult {
  ok: boolean;
  sourceId?: string;
  tag?: string;
  checkedAt: string;
  message: string;
  items: PluginUpdateItemResult[];
  unavailable?: boolean;
  imported?: number;
}
