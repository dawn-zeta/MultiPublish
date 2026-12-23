import { builtinPlatforms } from "../shared/platforms.ts";
import { getDefaultKeywords } from "../shared/keywords.ts";
import {
  PLUGIN_ENGINE_VERSION,
  type PluginCapabilitiesV2,
  type PluginManifestV2,
  type PluginPublishV2,
  type PluginVerifyV2,
} from "./plugin-schema.ts";

/** 内置平台 v2 基础清单的初始版本号（远程插件 Release 可发布更高版本） */
export const BUILTIN_PLUGIN_VERSION = "2.0.0";

interface BuiltinProfile {
  capabilities: PluginCapabilitiesV2;
  verify?: PluginVerifyV2;
}

const VERIFY_TIMEOUT_MS = 180000;
const VERIFY_INTERVAL_MS = 5000;

const BUILTIN_PROFILES: Record<string, BuiltinProfile> = {
  douyin: {
    capabilities: {
      schedule: true,
      declareOriginal: true,
      cover: true,
      verifyOriginal: true,
    },
    verify: {
      url: "https://creator.douyin.com/creator-micro/content/manage",
      titleTrimLength: 30,
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  kuaishou: {
    capabilities: {
      schedule: true,
      declareOriginal: false,
      cover: false,
      verifyOriginal: false,
    },
    verify: {
      url: "https://cp.kuaishou.com/article/manage/video",
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  xiaohongshu: {
    capabilities: {
      schedule: true,
      declareOriginal: true,
      cover: false,
      verifyOriginal: true,
    },
    verify: {
      url: "https://creator.xiaohongshu.com/new/note-manager",
      titleTrimLength: 20,
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  toutiao: {
    capabilities: {
      schedule: true,
      declareOriginal: false,
      cover: true,
      verifyOriginal: false,
    },
    verify: {
      url: "https://mp.toutiao.com/profile_v4/manage/content/all",
      titleTrimLength: 30,
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  weixin: {
    capabilities: {
      schedule: false,
      declareOriginal: true,
      cover: false,
      verifyOriginal: false,
    },
    verify: {
      url: "https://channels.weixin.qq.com/platform/post/list",
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  bilibili: {
    capabilities: {
      schedule: true,
      declareOriginal: false,
      cover: true,
      verifyOriginal: false,
    },
    verify: {
      url: "https://member.bilibili.com/platform/upload-manager/article",
      timeoutMs: VERIFY_TIMEOUT_MS,
      intervalMs: VERIFY_INTERVAL_MS,
    },
  },
  qqmedia: {
    capabilities: {
      schedule: false,
      declareOriginal: false,
      cover: false,
      verifyOriginal: false,
    },
  },
};

/**
 * 内置 7 个平台的 v2 基础清单：元数据、能力声明、验真地址与默认关键词。
 * publish.steps 为空数组，表示沿用程序内内置发布引擎，直到该平台的 v2
 * 清单写入步骤（本地编辑或插件 Release 在线更新）后改由 v2 运行时接管。
 */
export const BUILTIN_PLUGIN_PRESETS: PluginManifestV2[] = builtinPlatforms.map(
  (platform) => {
    const profile = BUILTIN_PROFILES[platform.id] ?? {
      capabilities: {
        schedule: false,
        declareOriginal: false,
        cover: false,
        verifyOriginal: false,
      },
    };
    const publish: PluginPublishV2 = {
      gates: [],
      steps: [],
      timeouts: {
        pageLoad: 60000,
        default: 15000,
        upload: 600000,
        verify: 180000,
      },
    };
    if (profile.verify) publish.verify = { ...profile.verify };
    return {
      schemaVersion: 2,
      engine: "^" + PLUGIN_ENGINE_VERSION,
      id: platform.id,
      version: BUILTIN_PLUGIN_VERSION,
      name: platform.name,
      color: platform.color,
      homeUrl: platform.homeUrl,
      publishUrl: platform.publishUrl,
      author: "MultiPublish",
      contentTypes: ["video"],
      capabilities: { ...profile.capabilities },
      login: {},
      publish,
      keywords: getDefaultKeywords(platform.id),
    };
  },
);

export function getBuiltinPluginPreset(
  id: string,
): PluginManifestV2 | undefined {
  return BUILTIN_PLUGIN_PRESETS.find((preset) => preset.id === id);
}
