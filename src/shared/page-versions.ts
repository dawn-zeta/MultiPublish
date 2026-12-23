import type { Platform } from "./types";

/** 页面关键元素定义：与自动化真实用到的定位方式保持一致 */
export interface PageVersionControl {
  /** 元素说明（界面展示，对应自动化环节） */
  label: string;
  /** CSS 选择器：命中任意一个即认为该元素存在 */
  selectors?: string[];
  /** 输入框 placeholder 命中词：命中任意一个即认为该元素存在 */
  placeholderWords?: string[];
  /** 关键词分组名：整组用作输入框 placeholder 命中词 */
  placeholderGroups?: string[];
  /** 页面可见文案命中词：命中任意一个即认为该元素存在 */
  textWords?: string[];
  /** 关键词分组名：整组用作页面可见文案命中词 */
  textGroups?: string[];
  /** true（默认）：该元素缺失即判定页面改版；false：仅记录，不参与判定 */
  required?: boolean;
}

/** 官方页面版号提取标记：从页面 HTML 中按正则取出官方构建号（仅作参考信息） */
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
  /** 页面适配版本：程序针对该页面结构完成对齐的适配版本，随适配调整递增 */
  adapterVersion: string;
  /** 对齐时本程序的版本号 */
  alignedAppVersion: string;
  /** 对齐日期（YYYY-MM-DD，按官方页面抓取取证） */
  alignedAt: string;
  /** 该页面对应的自动化环节说明 */
  notes: string;
  /**
   * 验真依据：自动化真实依赖的页面元素。
   * 只有这里的元素缺失/定位不到时才判定改版；官方仅换构建号不算改版。
   */
  controls: PageVersionControl[];
  /** 官方版号标记：仅作参考信息展示，不参与改版判定 */
  markers: PageVersionMarker[];
}

export type PageVersionStatus =
  | "aligned"
  | "suspect"
  | "changed"
  | "unavailable"
  | "unknown";

export interface PageVersionMarkerResult {
  label: string;
  expected: string;
  /** 最近一次抓取到的官方版号；未找到时为空字符串 */
  observed: string;
}

export interface PageVersionControlResult {
  label: string;
  required: boolean;
  found: boolean;
  /** 命中元素的简要信息（标签/类名/文案），便于人工核对 */
  evidence?: string;
}

export interface PageVersionObservation {
  key: string;
  status: PageVersionStatus;
  /** 抓取到的页面 <title>，用于判断返回的是不是预期页面 */
  pageTitle?: string;
  /** 关键元素验真结果；未做元素验真（如未登录）时为空 */
  controls: PageVersionControlResult[];
  /** 关键元素是否与基线一致 */
  controlsAligned?: boolean;
  /** 连续检测到关键元素缺失的次数：达到 2 次才升级为改版 */
  missStreak?: number;
  /** 缺失的元素名（改版提示用） */
  missingControls?: string[];
  markers: PageVersionMarkerResult[];
  /** 官方版号相对基线是否变化：只提示，不算改版 */
  buildChanged?: boolean;
  /** 元素验真来源：dom=已登录会话渲染页面，html=匿名抓取（仅版号信息） */
  source?: "dom" | "html";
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
  /** 关键元素连续两次定位不到，判定官方页面改版 */
  changed: PageVersionItem[];
  /** 首次检测到关键元素缺失，等待下一次确认 */
  suspect: PageVersionItem[];
}

export const pageVersionKey = (platform: string, page: string) =>
  `${platform}:${page}`;

/**
 * 内置平台页面验真表（关键元素基线）。
 *
 * 维护方式：
 * 1. 验真依据是 controls：自动化在该页面真正用到的上传入口、标题输入框、
 *    提交按钮等元素。官方只发新版号、灰度换 chunk 时不算改版。
 * 2. 检查时用平台已登录账号的会话（persist:account-*）离屏打开页面，
 *    等真实渲染完成后逐个元素定位；关键词分组走 getKeywords，
 *    插件覆盖词表后验真口径与发布链路保持一致。
 * 3. 官方真的改了页面结构导致元素定位不到时，连续 2 次检测失败才提示改版，
 *    随后更新 controls（必要时递增 adapterVersion、更新 alignedAt）。
 * 4. markers 里的构建号只做参考信息（官方是否发新版），不触发改版告警。
 */
export const PAGE_VERSION_SPECS: PageVersionSpec[] = [
  {
    platform: "douyin",
    platformName: "抖音",
    page: "publish",
    pageName: "视频发布页",
    url: "https://creator.douyin.com/creator-micro/content/upload",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "上传视频、填写标题与简介、声明原创、封面上传、定时发布与提交发布；" +
      "未选文件时页面只有上传入口，标题/简介/提交按钮要选中视频后才渲染，故只作参考项",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadButtonDouyin"],
      },
      {
        label: "标题输入框",
        placeholderGroups: ["titleHints", "douyinTitleHints"],
        required: false,
      },
      {
        label: "简介/正文编辑器",
        selectors: ["[contenteditable=true]", "textarea"],
        required: false,
      },
      {
        label: "发布提交按钮",
        textGroups: ["publishButtons", "scheduleSubmitButtons"],
        required: false,
      },
      {
        label: "定时发布选项",
        textGroups: ["scheduleLabels", "scheduleTimePlaceholders"],
        required: false,
      },
      {
        label: "原创声明入口",
        textGroups: ["originalCheckboxWords", "originalBodyWords"],
        required: false,
      },
      {
        label: "封面设置入口",
        textGroups: ["coverEntryWords", "coverChooseActions"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "发布后按标题核对作品管理列表，并回查原创声明状态；" +
      "抖音管理页没有“已发布”标签（用审核状态筛选），列表为空时也没有编辑入口，两者只作参考项",
    controls: [
      {
        label: "作品标题回读输入框",
        placeholderGroups: ["douyinTitleHints"],
      },
      { label: "已发布标签", textGroups: ["verifyPublishedTabs"], required: false },
      {
        label: "作品编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "上传视频、填写描述、封面设置、定时发布与发布",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadButtonDefault"],
      },
      {
        label: "描述/标题输入区",
        selectors: ["[contenteditable=true]", "textarea", "input[type=text]"],
        textGroups: ["titleHints", "descriptionHints"],
      },
      {
        label: "发布提交按钮",
        textGroups: ["publishButtons", "scheduleSubmitButtons"],
      },
      {
        label: "发布设置区域",
        textGroups: ["editorReadyWords"],
        required: false,
      },
      {
        label: "定时发布选项",
        textGroups: ["scheduleLabels", "scheduleTimePlaceholders"],
        required: false,
      },
      {
        label: "封面设置入口",
        textGroups: ["coverEntryWords"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对作品管理列表",
    controls: [
      { label: "已发布标签", textGroups: ["verifyPublishedTabs"] },
      {
        label: "作品编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "上传视频/图文、标题与正文、话题、原创声明、定时发布与发布；" +
      "标题/正文/提交按钮在选中文件后才渲染，只作参考项",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input.upload-input", "input[type=file]"],
        textGroups: ["uploadButtonDefault"],
      },
      {
        label: "标题输入框",
        placeholderGroups: ["xhsTitlePlaceholders", "titleHints"],
        required: false,
      },
      {
        label: "正文编辑器",
        selectors: ["[contenteditable=true]", "textarea"],
        required: false,
      },
      {
        label: "发布提交按钮",
        textGroups: ["xhsScheduleSubmitButtons", "publishButtons"],
        required: false,
      },
      {
        label: "定时发布开关",
        selectors: [".post-time-wrapper .d-switch-simulator"],
        required: false,
      },
      {
        label: "定时时间输入框",
        selectors: [".post-time-wrapper .date-picker-container input"],
        required: false,
      },
      { label: "原创声明入口", textGroups: ["originalWord"], required: false },
      { label: "话题输入入口", textGroups: ["tagHints"], required: false },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对笔记管理列表，并回查原创声明状态",
    controls: [
      { label: "笔记管理入口", textGroups: ["verifyNotesEntries"] },
      {
        label: "笔记编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
      {
        label: "原创标签",
        textGroups: ["originalWord"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "海外站与国内站分开部署，发布页关键元素单独验真；未选文件时只有上传入口，其余为参考项",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input.upload-input", "input[type=file]"],
        textGroups: ["uploadButtonDefault"],
      },
      {
        label: "标题输入框",
        textGroups: ["xhsTitlePlaceholders"],
        required: false,
      },
      {
        label: "正文编辑器",
        selectors: ["[contenteditable=true]", "textarea"],
        required: false,
      },
      {
        label: "发布提交按钮",
        textGroups: ["xhsScheduleSubmitButtons"],
        required: false,
      },
      {
        label: "定时发布开关",
        selectors: [".post-time-wrapper .d-switch-simulator"],
        required: false,
      },
      {
        label: "原创声明入口",
        textGroups: ["originalWord"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "海外站发布后按标题核对笔记管理列表",
    controls: [
      { label: "笔记管理入口", textGroups: ["verifyNotesEntries"] },
      {
        label: "笔记编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "上传视频、标题、封面注入、定时发布与发布；未选文件时只有上传入口，其余为参考项",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadButtonDefault"],
      },
      { label: "标题输入框", textGroups: ["titleHints"], required: false },
      {
        label: "发布提交按钮",
        textGroups: ["publishButtons", "scheduleSubmitButtons"],
        required: false,
      },
      {
        label: "发布设置区域",
        textGroups: ["editorSettingsWords"],
        required: false,
      },
      {
        label: "封面设置区域",
        textGroups: ["overviewCoverWords", "coverDropWords"],
        required: false,
      },
      {
        label: "定时发布开关",
        textGroups: ["scheduleLabels", "scheduleTimePlaceholders"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对作品管理列表",
    controls: [
      { label: "作品列表页签", textGroups: ["verifyPublishedTabs"] },
      {
        label: "作品编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "上传视频、填写描述、话题、原创声明、封面与发表；未选文件时只有上传入口，其余为参考项",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadButtonDefault"],
      },
      {
        label: "视频描述编辑区",
        textGroups: ["editorReadyWords"],
        required: false,
      },
      {
        label: "描述输入控件",
        selectors: ["[contenteditable=true]", "textarea", "input"],
        required: false,
      },
      {
        label: "发表提交按钮",
        textGroups: ["weixinPublishButtons", "publishButtons"],
        required: false,
      },
      {
        label: "原创声明入口",
        textGroups: ["originalCheckboxWords"],
        required: false,
      },
      { label: "话题输入入口", textGroups: ["tagHints"], required: false },
      { label: "封面设置入口", textGroups: ["coverEntryWords"], required: false },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "发布后通过列表接口回查作品标题",
    controls: [
      { label: "内容管理入口", textGroups: ["workspaceTextWords"] },
      {
        label: "作品编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "新版投稿页（york/videoup）：上传视频、标题与简介、创作声明（含 AI 生成内容）、封面制作弹窗（添加封面→上传封面→完成）、立即投稿",
    controls: [
      {
        label: "视频上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadLandingWords", "uploadAppearedWords"],
      },
      {
        label: "稿件标题输入框",
        textGroups: ["titleHints"],
        required: false,
      },
      {
        label: "立即投稿按钮",
        textGroups: ["publishReadyButtons", "submitButtons"],
        required: false,
      },
      {
        label: "简介输入框",
        placeholderGroups: ["descriptionHints"],
        required: false,
      },
      {
        label: "创作声明入口",
        placeholderGroups: [
          "declarationPlaceholders",
          "declarationFieldHints",
          "declarationInputPlaceholders",
        ],
        required: false,
      },
      {
        label: "封面制作入口",
        textGroups: ["coverEntryButtons", "coverEditorTitleWords"],
        required: false,
      },
      {
        label: "定时发布开关",
        selectors: [".time-container .switch-container"],
        textGroups: ["scheduleOnWords"],
        required: false,
      },
    ],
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
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes: "发布后按标题核对稿件管理列表",
    controls: [
      { label: "稿件管理入口", textGroups: ["verifyPublishedTabs"] },
      {
        label: "稿件编辑入口",
        textGroups: ["verifyEditEntries"],
        required: false,
      },
    ],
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
    pageName: "发布入口页（登录后首页）",
    url: "https://om.qq.com/",
    adapterVersion: "1.0.0",
    alignedAppVersion: "0.1.70",
    alignedAt: "2026-12-23",
    notes:
      "通用发布引擎入口；未登录时自动跳转登录页，验真使用账号会话打开后再判定元素",
    controls: [
      { label: "工作台入口", textGroups: ["qqLoginWords"] },
      {
        label: "内容上传入口",
        selectors: ["input[type=file]"],
        textGroups: ["uploadButtonDefault"],
        required: false,
      },
      {
        label: "标题输入框",
        placeholderGroups: ["titleHints"],
        required: false,
      },
    ],
    markers: [
      {
        label: "基础入口脚本 base_main_<hash>.js 构建哈希",
        pattern: `base_main_([0-9a-f]{8})\\.js`,
        expected: "5de0f2e3",
      },
    ],
  },
];

/** 改版提示文案（界面与通知共用）：只在元素验真判定改版/待确认时使用 */
export function describePageVersionChange(item: PageVersionItem): string {
  const name = `${item.spec.platformName}「${item.spec.pageName}」`;
  const observation = item.observation;
  if (!observation) return `${name}：尚未检测`;
  if (observation.status === "unavailable")
    return `${name}：本次跳过元素验真${observation.error ? `（${observation.error}）` : ""}`;
  const missing = observation.missingControls?.length
    ? observation.missingControls
    : observation.controls
        .filter((control) => control.required && !control.found)
        .map((control) => control.label);
  if (!missing.length) return `${name}：关键元素与基线一致`;
  if (observation.status === "changed")
    return `${name}：页面元素变化，以下控件定位不到：${missing.join("、")}`;
  return `${name}：以下控件本次未命中，待下次确认：${missing.join("、")}`;
}

/** 版号参考文案：官方仅发新版号时使用，不表述为改版 */
export function describePageVersionBuild(item: PageVersionItem): string {
  const observation = item.observation;
  if (!observation) return "尚未检测官方页面版号";
  const diffs = observation.markers.filter(
    (marker) => marker.observed && marker.observed !== marker.expected,
  );
  if (diffs.length)
    return diffs
      .map((marker) => `${marker.label} ${marker.expected} → ${marker.observed}`)
      .join("；");
  const missing = observation.markers.filter((marker) => !marker.observed);
  if (missing.length)
    return missing.map((marker) => `${marker.label} 未取到`).join("；");
  return "官方页面版号与基线一致";
}
