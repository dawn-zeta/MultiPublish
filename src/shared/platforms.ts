import type { Platform } from "./types";

export interface PlatformDefinition {
  id: Platform;
  name: string;
  color: string;
  homeUrl: string;
  publishUrl: string;
  /** 发布选项里出现“声明原创”时是否对该平台生效 */
  declareOriginal?: boolean;
  /** 来自用户插件目录的自定义平台 */
  custom?: boolean;
}

/** 内置平台：自动化逻辑由 BrowserManager 中的深度适配代码实现 */
export const builtinPlatforms: PlatformDefinition[] = [
  {
    id: "douyin",
    name: "抖音",
    color: "#111827",
    homeUrl: "https://creator.douyin.com/",
    publishUrl: "https://creator.douyin.com/creator-micro/content/upload",
    declareOriginal: true,
  },
  {
    id: "kuaishou",
    name: "快手",
    color: "#ff5a1f",
    homeUrl: "https://cp.kuaishou.com/",
    publishUrl: "https://cp.kuaishou.com/article/publish/video",
  },
  {
    id: "xiaohongshu",
    name: "小红书",
    color: "#ff2442",
    homeUrl: "https://creator.xiaohongshu.com/",
    publishUrl:
      "https://creator.xiaohongshu.com/publish/publish?from=homepage&target=video",
    declareOriginal: true,
  },
  {
    id: "toutiao",
    name: "头条号",
    color: "#f04438",
    homeUrl: "https://mp.toutiao.com/",
    publishUrl: "https://mp.toutiao.com/profile_v4/xigua/upload-video",
  },
  {
    id: "weixin",
    name: "视频号",
    color: "#07c160",
    homeUrl: "https://channels.weixin.qq.com/",
    publishUrl: "https://channels.weixin.qq.com/platform/post/create",
    declareOriginal: true,
  },
  {
    id: "bilibili",
    name: "哔哩哔哩",
    color: "#00aeec",
    homeUrl: "https://member.bilibili.com/",
    publishUrl: "https://member.bilibili.com/platform/upload/video/frame",
  },
  {
    id: "qqmedia",
    name: "企鹅号",
    color: "#ffb000",
    homeUrl: "https://om.qq.com/",
    publishUrl: "https://om.qq.com/",
  },
];

export const platformMap = Object.fromEntries(
  builtinPlatforms.map((item) => [item.id, item]),
) as Record<string, PlatformDefinition>;

export const builtinPlatformIds = new Set(
  builtinPlatforms.map((item) => item.id as string),
);
