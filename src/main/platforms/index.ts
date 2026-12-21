import type { PlatformDefinition } from "../../shared/platforms.ts";
import type { BuiltinPlatformPlugin } from "./types.ts";
import { platformRuntime } from "./runtime.ts";
import { createDouyinPlugin } from "./douyin.ts";
import { createKuaishouPlugin } from "./kuaishou.ts";
import { createXiaohongshuPlugin } from "./xiaohongshu.ts";
import { createToutiaoPlugin } from "./toutiao.ts";
import { createWeixinPlugin } from "./weixin.ts";
import { createBilibiliPlugin } from "./bilibili.ts";
import { createQqmediaPlugin } from "./qqmedia.ts";

export const builtinPluginList: BuiltinPlatformPlugin[] = [
  createDouyinPlugin(platformRuntime),
  createKuaishouPlugin(platformRuntime),
  createXiaohongshuPlugin(platformRuntime),
  createToutiaoPlugin(platformRuntime),
  createWeixinPlugin(platformRuntime),
  createBilibiliPlugin(platformRuntime),
  createQqmediaPlugin(platformRuntime),
];

const builtinPluginMap = new Map<string, BuiltinPlatformPlugin>(
  builtinPluginList.map((plugin) => [plugin.meta.id, plugin]),
);

export function getBuiltinPlugin(
  id: string,
): BuiltinPlatformPlugin | undefined {
  return builtinPluginMap.get(id);
}

export function listBuiltinPlugins(): BuiltinPlatformPlugin[] {
  return builtinPluginList;
}

export function listBuiltinPlatformDefinitions(): PlatformDefinition[] {
  return builtinPluginList.map((plugin) => plugin.meta);
}

export { platformRuntime } from "./runtime.ts";
export { writeBrowserLog } from "./runtime.ts";
export { xhsOriginFromUrl, XHS_PUBLISH_PATH } from "./xiaohongshu.ts";
export {
  extractWeixinPostListTitles,
  redactWeixinDiagnostic,
  weixinPostListRecorder,
} from "./weixin.ts";
export type * from "./types.ts";
