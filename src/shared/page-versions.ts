import type { Platform } from "./types";

/** 官方页面版号提取标记：从页面 HTML 中按正则取出官方构建号 */
export interface PageVersionMarker {
  /** 版号在官方页面中的位置说明（展示给用户） */
  label: string;
  /** 正则源码，必须包含且仅使用捕获组 1 作为版号 */
  pattern: string;
  /** 对齐时的官方页面版号（基线），官方改版适配后更新此处 */
  expected: string;
}

/** 单个平台页面的版本对照信息 */
export interface PageVersionSpec {
  platform: Platform;
  platformName: string;
  /** 页面标识，同一平台内唯一 */
  page: string;
  pageName: string;
  url: string;
  /** 页面适配版本：程序针对该官方版号完成对齐的适配版本，随适配调整递增 */
  adapterVersion: string;
  /** 对齐时本程序的版本号 */
  alignedAppVersion: string;
  /** 对齐日期（YYYY-MM-DD，按官方页面抓取取证） */
  alignedAt: string;
  /** 该页面对应的自动化环节说明 */
  notes: string;
  markers: PageVersionMarker[];
}

export type PageVersionStatus =
  | "aligned"
  | "changed"
  | "unavailable"
  | "unknown";

export interface PageVersionMarkerResult {
  label: string;
  expected: string;
  /** 最近一次抓取到的官方版号；未找到时为空字符串 */
  observed: string;
}

export interface PageVersionObservation {
  key: string;
  status: PageVersionStatus;
  /** 抓取到的页面 <title>，用于判断返回的是不是预期页面 */
  pageTitle?: string;
  markers: PageVersionMarkerResult[];
  checkedAt: string;
  error?: string;
}

export interface PageVersionItem {
  key: string;
  spec: PageVersionSpec;
  observation?: PageVersionObservation;
}

export interface PageVersionReport {
  items: PageVersionItem[];
  /** 最近一次检查完成时间（ISO） */
  checkedAt?: string;
  /** 官方版号与基线不一致或无法识别的页面，需要提示改版 */
  changed: PageVersionItem[];
}

export const pageVersionKey = (platform: string, page: string) =>
  `${platform}:${page}`;

/**
 * 内置平台官方页面版本对照表（官方页面改版版号基线）。
 *
 * 维护方式：
 * 1. 官方页面改版后，查看“页面版本”页的检测结果（或手动抓取页面 HTML），
 *    用抓到的官方版号更新对应 markers[].expected，同时递增 adapterVersion、
 *    更新 alignedAt 与 alignedAppVersion（程序版本）。
 * 2. page-version-watch 会周期性抓取这些页面 HTML，对比 markers[].expected；
 *    不一致或找不到版号标记时判定“检测到改版”，在界面提示用户。
 * 3. 当前基线取证于 2026-12-23（App v0.1.69）。
 */
export const PAGE_VERSION_SPECS: PageVersionSpec[] = [
  {
    platform: "douyin",
    platformName: "抖音",
    page: "publish",
    pageName: "视频发布页",
    url: "https://creator.douyin.com/creator-micro/content/upload",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes:
      "上传视频、填写标题与简介、声明原创、封面上传、定时发布与提交发布",
    markers: [
      {
        label: "window.BUILD_VERSION 全局构建号",
        pattern: `BUILD_VERSION\\s*=\\s*["']([^"']+)["']`,
        expected: "1.0.0.5166",
      },
    ],
  },
  {
    platform: "douyin",
    platformName: "抖音",
    page: "manage",
    pageName: "作品管理页（发布结果验真）",
    url: "https://creator.douyin.com/creator-micro/content/manage",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对作品管理列表，并回查原创声明状态",
    markers: [
      {
        label: "window.BUILD_VERSION 全局构建号",
        pattern: `BUILD_VERSION\\s*=\\s*["']([^"']+)["']`,
        expected: "1.0.0.5166",
      },
    ],
  },
  {
    platform: "kuaishou",
    platformName: "快手",
    page: "publish",
    pageName: "视频发布页",
    url: "https://cp.kuaishou.com/article/publish/video",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "上传视频、填写描述、封面设置、定时发布与发布",
    markers: [
      {
        label: '<meta name="buildId"> 官方构建号',
        pattern: `<meta[^>]*name=["']buildId["'][^>]*content=["']([^"']+)["']`,
        expected: "112584381",
      },
    ],
  },
  {
    platform: "kuaishou",
    platformName: "快手",
    page: "manage",
    pageName: "作品管理页（发布结果验真）",
    url: "https://cp.kuaishou.com/article/manage/video",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对作品管理列表",
    markers: [
      {
        label: '<meta name="buildId"> 官方构建号',
        pattern: `<meta[^>]*name=["']buildId["'][^>]*content=["']([^"']+)["']`,
        expected: "112584381",
      },
    ],
  },
  {
    platform: "xiaohongshu",
    platformName: "小红书",
    page: "publish",
    pageName: "视频发布页（国内站）",
    url: "https://creator.xiaohongshu.com/publish/publish?from=homepage&target=video",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "上传视频/图文、标题与正文、话题、原创声明、定时发布与发布",
    markers: [
      {
        label: "入口脚本 bundler-runtime.<hash>.js 构建哈希",
        pattern: `bundler-runtime\\.([0-9a-f]{8})\\.js`,
        expected: "55ce7d1b",
      },
    ],
  },
  {
    platform: "xiaohongshu",
    platformName: "小红书",
    page: "manage",
    pageName: "作品管理页（国内站，发布结果验真）",
    url: "https://creator.xiaohongshu.com/new/note-manager",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对笔记管理列表，并回查原创声明状态",
    markers: [
      {
        label: "入口脚本 bundler-runtime.<hash>.js 构建哈希",
        pattern: `bundler-runtime\\.([0-9a-f]{8})\\.js`,
        expected: "55ce7d1b",
      },
    ],
  },
  {
    platform: "xiaohongshu",
    platformName: "小红书",
    page: "publish-overseas",
    pageName: "视频发布页（海外站 rednote）",
    url: "https://creator.rednote.com/publish/publish?from=homepage&target=video",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "海外站与国内站分开部署，发布页版号单独对齐",
    markers: [
      {
        label: "入口脚本 bundler-runtime.<hash>.js 构建哈希",
        pattern: `bundler-runtime\\.([0-9a-f]{8})\\.js`,
        expected: "2c9106b4",
      },
    ],
  },
  {
    platform: "xiaohongshu",
    platformName: "小红书",
    page: "manage-overseas",
    pageName: "作品管理页（海外站 rednote，发布结果验真）",
    url: "https://creator.rednote.com/new/note-manager",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "海外站发布后按标题核对笔记管理列表",
    markers: [
      {
        label: "入口脚本 bundler-runtime.<hash>.js 构建哈希",
        pattern: `bundler-runtime\\.([0-9a-f]{8})\\.js`,
        expected: "2c9106b4",
      },
    ],
  },
  {
    platform: "toutiao",
    platformName: "头条号",
    page: "publish",
    pageName: "视频发布页",
    url: "https://mp.toutiao.com/profile_v4/xigua/upload-video",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "上传视频、标题、封面注入、定时发布与发布",
    markers: [
      {
        label: "garfishModuleInfo 中 app:@mp/xigua 的 buildVersion",
        pattern: `"app:@mp/xigua":\\s*\\{[^{}]*?"buildVersion"\\s*:\\s*"([^"]+)"`,
        expected: "1.0.0.4007",
      },
    ],
  },
  {
    platform: "toutiao",
    platformName: "头条号",
    page: "manage",
    pageName: "作品管理页（发布结果验真）",
    url: "https://mp.toutiao.com/profile_v4/manage/content/all",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对作品管理列表",
    markers: [
      {
        label: "garfishModuleInfo 中 app:@mp/manage 的 buildVersion",
        pattern: `"app:@mp/manage":\\s*\\{[^{}]*?"buildVersion"\\s*:\\s*"([^"]+)"`,
        expected: "1.0.0.575",
      },
    ],
  },
  {
    platform: "weixin",
    platformName: "视频号",
    page: "publish",
    pageName: "视频发布页",
    url: "https://channels.weixin.qq.com/platform/post/create",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "上传视频、填写描述、话题、原创声明、封面与发表",
    markers: [
      {
        label: "视频号助手入口脚本 chunk-common.<hash>.js 构建哈希",
        pattern: `chunk-common\\.([0-9a-f]{8})\\.js`,
        expected: "42df990e",
      },
    ],
  },
  {
    platform: "weixin",
    platformName: "视频号",
    page: "manage",
    pageName: "作品管理页（发布结果验真）",
    url: "https://channels.weixin.qq.com/platform/post/list",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后通过列表接口回查作品标题",
    markers: [
      {
        label: "视频号助手入口脚本 chunk-common.<hash>.js 构建哈希",
        pattern: `chunk-common\\.([0-9a-f]{8})\\.js`,
        expected: "42df990e",
      },
    ],
  },
  {
    platform: "bilibili",
    platformName: "哔哩哔哩",
    page: "publish",
    pageName: "视频发布页（新版投稿页）",
    url: "https://member.bilibili.com/york/videoup?new",
    adapterVersion: "1.1.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes:
      "新版投稿页（york/videoup）：上传视频、标题与简介、创作声明（含 AI 生成内容）、封面制作弹窗（添加封面→上传封面→完成）、立即投稿",
    markers: [
      {
        label: "新版投稿页入口脚本 videoup/static/js/index.<hash>.js 构建哈希",
        pattern: `creator-monorepo/videoup/static/js/index\\.([0-9a-f]{8})\\.js`,
        expected: "41265807",
      },
    ],
  },
  {
    platform: "bilibili",
    platformName: "哔哩哔哩",
    page: "manage",
    pageName: "稿件管理页（发布结果验真）",
    url: "https://member.bilibili.com/platform/upload-manager/article",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对稿件管理列表",
    markers: [
      {
        label: "创作中心入口脚本 creativecenter-v3.*.<hash>.js 构建哈希",
        pattern: `creativecenter-v3\\.[A-Za-z0-9_.-]+\\.([0-9a-f]{8})\\.js`,
        expected: "52ac013e",
      },
    ],
  },
  {
    platform: "qqmedia",
    platformName: "企鹅号",
    page: "publish",
    pageName: "发布入口页（首页/登录页）",
    url: "https://om.qq.com/",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.69",
    alignedAt: "2026-12-23",
    notes:
      "通用发布引擎入口；未登录时自动跳转登录页，当前版号取自公开入口页基础脚本",
    markers: [
      {
        label: "基础入口脚本 base_main_<hash>.js 构建哈希",
        pattern: `base_main_([0-9a-f]{8})\\.js`,
        expected: "5de0f2e3",
      },
    ],
  },
];

/** 生成一条改版提示文案（界面与通知共用） */
export function describePageVersionChange(item: PageVersionItem): string {
  const name = `${item.spec.platformName}「${item.spec.pageName}」`;
  const observation = item.observation;
  if (!observation) return `${name}：尚未检测`;
  const diffs = observation.markers.filter(
    (marker) => marker.observed !== marker.expected,
  );
  const parts = diffs.map((marker) => {
    if (!marker.observed)
      return `${marker.label} 未找到（基线 ${marker.expected}）`;
    return `${marker.label} 基线 ${marker.expected} → 最新 ${marker.observed}`;
  });
  return `${name}：${parts.join("；") || "官方版号与基线不一致"}`;
}
