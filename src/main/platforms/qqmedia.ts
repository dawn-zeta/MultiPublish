import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";
import { getKeywords } from "../keywords.ts";

function evaluateLogin(ctx: LoginContext): LoginDecision {
  const loginWords = getKeywords("qqmedia", "qqLoginWords");
  return {
    loggedIn:
      ctx.host === "om.qq.com" &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText &&
      loginWords.some((word) => ctx.base.text.includes(word)),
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
