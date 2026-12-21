import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";

function evaluateLogin(ctx: LoginContext): LoginDecision {
  return {
    loggedIn:
      ctx.host === "om.qq.com" &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText &&
      /内容管理|发布|数据/.test(ctx.base.text),
  };
}

export function createQqmediaPlugin(
  _rt: PlatformRuntime,
): BuiltinPlatformPlugin {
  return {
    meta: platformMap.qqmedia,
    capabilities: {
      schedule: false,
      declareOriginal: false,
      editorCheck: "generic",
    },
    evaluateLogin,
  };
}
