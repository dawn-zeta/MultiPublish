import type { ContentType, PublishDraft } from "../shared/types";
import { builtinPlatformIds } from "../shared/platforms.ts";
import { parseKeywordOverride } from "../shared/keywords.ts";
import {
  parsePluginManifestV2,
  type PluginManifestV2,
} from "./plugin-schema.ts";

/** 插件 id 规则：小写字母开头，只允许小写字母、数字、- 和 _ */
export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9_-]{1,39}$/;

export interface PluginLoginConfig {
  /** 已登录时应停留的域名（如 ["creator.example.com"]），留空则按 homeUrl 域名判断 */
  hosts?: string[];
  /** 未登录 URL 路径正则，默认 /^\/(login|passport|signin|auth)(\/|$)/i */
  loggedOutPathPattern?: string;
  /** 出现任一可见元素视为未登录（登录框 / 二维码） */
  loginSelectors?: string[];
  /** 配置后需出现任一可见元素才视为已登录 */
  loggedInSelectors?: string[];
  /** 页面文案命中任一正则即视为未登录 */
  loginTextPatterns?: string[];
  /** 读取账号名称的选择器 */
  nameSelectors?: string[];
}

export type PluginStep =
  | {
      action: "waitFor";
      selector?: string;
      text?: string;
      exact?: boolean;
      timeout?: number;
      optional?: boolean;
    }
  | { action: "wait"; ms: number }
  | { action: "waitUrl"; pattern: string; timeout?: number }
  | { action: "goto"; url: string }
  | {
      action: "upload";
      file: "video" | "images" | "cover";
      selector?: string;
      nearText?: string;
      accept?: "video" | "image";
      timeout?: number;
      optional?: boolean;
    }
  | {
      action: "fill";
      selector?: string;
      placeholder?: string;
      label?: string;
      target?: "input" | "textarea" | "contenteditable";
      text: string;
      verify?: boolean;
      timeout?: number;
      optional?: boolean;
    }
  | {
      action: "click";
      selector?: string;
      text?: string;
      exact?: boolean;
      within?: string;
      timeout?: number;
      optional?: boolean;
      waitAfter?: number;
    }
  | {
      action: "check";
      selector?: string;
      text?: string;
      timeout?: number;
      optional?: boolean;
    }
  | { action: "assertText"; text: string; timeout?: number }
  | { action: "evaluate"; script: string; optional?: boolean };

export interface PluginVerifyConfig {
  /** 作品管理页地址；留空则无法自动确认，发布后返回“待人工确认” */
  url?: string;
  inputSelector?: string;
  inputPlaceholder?: string;
  buttonSelector?: string;
  buttonText?: string;
  timeout?: number;
  interval?: number;
  /** 平台会截断标题时，验真只比对前 N 个字符 */
  titleTrimLength?: number;
}

export interface PluginTimeouts {
  pageLoad?: number;
  default?: number;
  upload?: number;
  verify?: number;
}

export interface PluginPublishRecipe {
  steps: PluginStep[];
  verify?: PluginVerifyConfig;
  timeouts?: PluginTimeouts;
}

export interface PlatformPluginConfig {
  id: string;
  name: string;
  color: string;
  homeUrl: string;
  publishUrl: string;
  version?: string;
  author?: string;
  contentTypes?: ContentType[];
  declareOriginal?: boolean;
  login?: PluginLoginConfig;
  publish: PluginPublishRecipe;
  /** 内置平台页面匹配关键词覆盖（键为固定分组，值替换整组默认词） */
  keywords?: Record<string, string[]>;
  /** 1（省略时默认）为旧版配方，2 为带执行阶段/条件/门禁/验真配方的 v2 清单 */
  schemaVersion?: 1 | 2;
  /** v2 插件声明的内核版本范围 */
  engine?: string;
  /** v2 原始清单，存在时由 v2 运行时执行 */
  manifestV2?: PluginManifestV2;
}

export type ParsePluginResult =
  | { ok: true; plugin: PlatformPluginConfig }
  | { ok: false; error: string };

export type ParsePluginTextResult =
  | { ok: true; plugin: PlatformPluginConfig; cleaned: string }
  | { ok: false; error: string; cleaned: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const isString = (value: unknown): value is string =>
  typeof value === "string";
const isOptionalString = (value: unknown): boolean =>
  value === undefined || isString(value);
const isOptionalBoolean = (value: unknown): boolean =>
  value === undefined || typeof value === "boolean";
const isOptionalPositiveNumber = (value: unknown): boolean =>
  value === undefined ||
  (typeof value === "number" && Number.isFinite(value) && value > 0);

const stringArrayError = (
  value: unknown,
  field: string,
): string | undefined => {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => !isString(item)))
    return `${field} 必须是字符串数组`;
  return undefined;
};

const httpUrlError = (value: string, field: string): string | undefined => {
  if (!/^https?:\/\//i.test(value)) return `${field} 必须是以 http:// 或 https:// 开头的地址`;
  try {
    new URL(value);
  } catch {
    return `${field} 不是合法的 URL`;
  }
  return undefined;
};

const checkActionFields = (
  step: Record<string, unknown>,
  index: number,
): string | undefined => {
  const at = `steps[${index}]`;
  const action = step.action;
  const unknown = (allowed: string[]) => {
    const extra = Object.keys(step).filter(
      (key) => key !== "action" && !allowed.includes(key),
    );
    return extra.length ? `${at} 含有未知字段：${extra.join("、")}` : undefined;
  };
  switch (action) {
    case "waitFor":
      return (
        unknown(["selector", "text", "exact", "timeout", "optional"]) ||
        (step.selector === undefined && step.text === undefined
          ? `${at}(waitFor) 需要 selector 或 text`
          : undefined) ||
        (isOptionalBoolean(step.exact) ? undefined : `${at}.exact 必须是布尔值`) ||
        (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`) ||
        (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`)
      );
    case "wait":
      return typeof step.ms === "number" &&
        Number.isFinite(step.ms) &&
        step.ms >= 0
        ? unknown(["ms"])
        : `${at}(wait) 需要非负数字 ms`;
    case "waitUrl":
      return !isString(step.pattern) || !step.pattern
        ? `${at}(waitUrl) 需要正则字符串 pattern`
        : unknown(["pattern", "timeout"]) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`);
    case "goto":
      return !isString(step.url) || !step.url
        ? `${at}(goto) 需要 url`
        : httpUrlError(step.url, `${at}.url`) || unknown(["url"]);
    case "upload":
      return step.file !== "video" &&
        step.file !== "images" &&
        step.file !== "cover"
        ? `${at}(upload) 的 file 只能是 video / images / cover`
        : unknown(["file", "selector", "nearText", "accept", "timeout", "optional"]) ||
            (step.accept !== undefined &&
            step.accept !== "video" &&
            step.accept !== "image"
              ? `${at}.accept 只能是 video 或 image`
              : undefined) ||
            (isOptionalString(step.selector) ? undefined : `${at}.selector 必须是字符串`) ||
            (isOptionalString(step.nearText) ? undefined : `${at}.nearText 必须是字符串`) ||
            (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`);
    case "fill":
      return !isString(step.text)
        ? `${at}(fill) 需要字符串 text`
        : unknown([
            "selector",
            "placeholder",
            "label",
            "target",
            "text",
            "verify",
            "timeout",
            "optional",
          ]) ||
            (step.target !== undefined &&
            !["input", "textarea", "contenteditable"].includes(String(step.target))
              ? `${at}.target 只能是 input / textarea / contenteditable`
              : undefined) ||
            (step.selector === undefined &&
            step.placeholder === undefined &&
            step.label === undefined
              ? `${at}(fill) 需要 selector、placeholder 或 label 之一`
              : undefined) ||
            (isOptionalString(step.selector) ? undefined : `${at}.selector 必须是字符串`) ||
            (isOptionalString(step.placeholder) ? undefined : `${at}.placeholder 必须是字符串`) ||
            (isOptionalString(step.label) ? undefined : `${at}.label 必须是字符串`) ||
            (isOptionalBoolean(step.verify) ? undefined : `${at}.verify 必须是布尔值`) ||
            (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`);
    case "click":
      return step.selector === undefined && step.text === undefined
        ? `${at}(click) 需要 selector 或 text`
        : unknown([
            "selector",
            "text",
            "exact",
            "within",
            "timeout",
            "optional",
            "waitAfter",
          ]) ||
            (isOptionalString(step.selector) ? undefined : `${at}.selector 必须是字符串`) ||
            (isOptionalString(step.text) ? undefined : `${at}.text 必须是字符串`) ||
            (isOptionalString(step.within) ? undefined : `${at}.within 必须是字符串`) ||
            (isOptionalBoolean(step.exact) ? undefined : `${at}.exact 必须是布尔值`) ||
            (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`) ||
            (isOptionalPositiveNumber(step.waitAfter) ? undefined : `${at}.waitAfter 必须是正数`);
    case "check":
      return step.selector === undefined && step.text === undefined
        ? `${at}(check) 需要 selector 或 text`
        : unknown(["selector", "text", "timeout", "optional"]) ||
            (isOptionalString(step.selector) ? undefined : `${at}.selector 必须是字符串`) ||
            (isOptionalString(step.text) ? undefined : `${at}.text 必须是字符串`) ||
            (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`);
    case "assertText":
      return !isString(step.text) || !step.text
        ? `${at}(assertText) 需要 text`
        : unknown(["text", "timeout"]) ||
            (isOptionalPositiveNumber(step.timeout) ? undefined : `${at}.timeout 必须是正数`);
    case "evaluate":
      return !isString(step.script) || !step.script
        ? `${at}(evaluate) 需要 script`
        : unknown(["script", "optional"]) ||
            (isOptionalBoolean(step.optional) ? undefined : `${at}.optional 必须是布尔值`);
    default:
      return `${at} 使用了不支持的 action：${String(action)}`;
  }
};

const parseLogin = (value: unknown): PluginLoginConfig | string => {
  if (value === undefined) return {};
  if (!isRecord(value)) return "login 必须是对象";
  const error = (field: string) => stringArrayError(value[field], `login.${field}`);
  const arrayError =
    error("hosts") ||
    error("loginSelectors") ||
    error("loggedInSelectors") ||
    error("loginTextPatterns") ||
    error("nameSelectors");
  if (arrayError) return arrayError;
  if (value.loggedOutPathPattern !== undefined) {
    if (!isString(value.loggedOutPathPattern))
      return "login.loggedOutPathPattern 必须是字符串";
    try {
      new RegExp(value.loggedOutPathPattern);
    } catch {
      return "login.loggedOutPathPattern 不是合法的正则表达式";
    }
  }
  return {
    hosts: value.hosts as string[] | undefined,
    loggedOutPathPattern: value.loggedOutPathPattern as string | undefined,
    loginSelectors: value.loginSelectors as string[] | undefined,
    loggedInSelectors: value.loggedInSelectors as string[] | undefined,
    loginTextPatterns: value.loginTextPatterns as string[] | undefined,
    nameSelectors: value.nameSelectors as string[] | undefined,
  };
};

const parseVerify = (value: unknown): PluginVerifyConfig | string => {
  if (value === undefined) return {};
  if (!isRecord(value)) return "publish.verify 必须是对象";
  if (value.url !== undefined) {
    if (!isString(value.url) || !value.url) return "publish.verify.url 必须是字符串";
    const error = httpUrlError(value.url, "publish.verify.url");
    if (error) return error;
  }
  for (const field of [
    "inputSelector",
    "inputPlaceholder",
    "buttonSelector",
    "buttonText",
  ]) {
    if (value[field] !== undefined && !isString(value[field]))
      return `publish.verify.${field} 必须是字符串`;
  }
  if (!isOptionalPositiveNumber(value.timeout))
    return "publish.verify.timeout 必须是正数";
  if (!isOptionalPositiveNumber(value.interval))
    return "publish.verify.interval 必须是正数";
  if (
    value.titleTrimLength !== undefined &&
    !(
      typeof value.titleTrimLength === "number" &&
      Number.isInteger(value.titleTrimLength) &&
      value.titleTrimLength > 0
    )
  )
    return "publish.verify.titleTrimLength 必须是正整数";
  return {
    url: value.url as string | undefined,
    inputSelector: value.inputSelector as string | undefined,
    inputPlaceholder: value.inputPlaceholder as string | undefined,
    buttonSelector: value.buttonSelector as string | undefined,
    buttonText: value.buttonText as string | undefined,
    timeout: value.timeout as number | undefined,
    interval: value.interval as number | undefined,
    titleTrimLength: value.titleTrimLength as number | undefined,
  };
};

const parseKeywords = (
  value: unknown,
  isBuiltin: boolean,
  platformId: string,
): Record<string, string[]> | string | undefined =>
  parseKeywordOverride(value, isBuiltin, platformId);

const parseTimeouts = (value: unknown): PluginTimeouts | string => {
  if (value === undefined) return {};
  if (!isRecord(value)) return "publish.timeouts 必须是对象";
  for (const field of ["pageLoad", "default", "upload", "verify"])
    if (!isOptionalPositiveNumber(value[field]))
      return `publish.timeouts.${field} 必须是正数`;
  return {
    pageLoad: value.pageLoad as number | undefined,
    default: value.default as number | undefined,
    upload: value.upload as number | undefined,
    verify: value.verify as number | undefined,
  };
};

export function hasCustomLoginConfig(login: PluginLoginConfig | undefined): boolean {
  if (!login) return false;
  return Boolean(
    login.hosts?.length ||
      login.loggedOutPathPattern ||
      login.loginSelectors?.length ||
      login.loggedInSelectors?.length ||
      login.loginTextPatterns?.length ||
      login.nameSelectors?.length,
  );
}

export function parsePluginConfig(
  raw: unknown,
  builtinIds: Set<string> = builtinPlatformIds,
): ParsePluginResult {
  if (!isRecord(raw)) return { ok: false, error: "插件配置必须是 JSON 对象" };
  if (!isString(raw.id) || !PLUGIN_ID_PATTERN.test(raw.id))
    return {
      ok: false,
      error: "id 必须是小写字母开头的 2~40 位小写字母、数字、- 或 _",
    };
  const isBuiltin = builtinIds.has(raw.id);
  if (!isString(raw.name) || !raw.name.trim() || raw.name.length > 30)
    return { ok: false, error: "name 必须是 1~30 个字符的显示名称" };
  if (!isString(raw.color) || !/^#[0-9a-fA-F]{6}$/.test(raw.color))
    return { ok: false, error: "color 必须是 #RRGGBB 格式的颜色" };
  for (const field of ["homeUrl", "publishUrl"] as const) {
    if (!isString(raw[field]) || !raw[field])
      return { ok: false, error: `${field} 必须是 URL 字符串` };
    const error = httpUrlError(raw[field], field);
    if (error) return { ok: false, error };
  }
  if (!isOptionalString(raw.version)) return { ok: false, error: "version 必须是字符串" };
  if (!isOptionalString(raw.author)) return { ok: false, error: "author 必须是字符串" };
  if (!isOptionalBoolean(raw.declareOriginal))
    return { ok: false, error: "declareOriginal 必须是布尔值" };
  let contentTypes: ContentType[] = ["video"];
  if (raw.contentTypes !== undefined) {
    if (
      !Array.isArray(raw.contentTypes) ||
      raw.contentTypes.some((item) => item !== "video" && item !== "image_text")
    )
      return { ok: false, error: "contentTypes 只能包含 video 和/或 image_text" };
    contentTypes = raw.contentTypes as ContentType[];
  }
  const keywords = parseKeywords(raw.keywords, isBuiltin, raw.id);
  if (typeof keywords === "string") return { ok: false, error: keywords };
  const login = parseLogin(raw.login);
  if (typeof login === "string") return { ok: false, error: login };
  let publishRaw: unknown = raw.publish;
  if (publishRaw === undefined && isBuiltin) publishRaw = {};
  if (!isRecord(publishRaw))
    return { ok: false, error: "缺少 publish 配置对象" };
  let stepsRaw: unknown = publishRaw.steps;
  if (stepsRaw === undefined && isBuiltin) stepsRaw = [];
  if (!Array.isArray(stepsRaw))
    return {
      ok: false,
      error: isBuiltin ? "publish.steps 必须是数组" : "publish.steps 必须是非空数组",
    };
  if (!stepsRaw.length && !isBuiltin)
    return { ok: false, error: "publish.steps 必须是非空数组" };
  for (let index = 0; index < stepsRaw.length; index++) {
    const step = stepsRaw[index];
    if (!isRecord(step))
      return { ok: false, error: `steps[${index}] 必须是对象` };
    const error = checkActionFields(step, index);
    if (error) return { ok: false, error };
  }
  const verify = parseVerify(publishRaw.verify);
  if (typeof verify === "string") return { ok: false, error: verify };
  const timeouts = parseTimeouts(publishRaw.timeouts);
  if (typeof timeouts === "string") return { ok: false, error: timeouts };
  return {
    ok: true,
    plugin: {
      id: raw.id,
      name: raw.name.trim(),
      color: raw.color,
      homeUrl: raw.homeUrl as string,
      publishUrl: raw.publishUrl as string,
      version: raw.version as string | undefined,
      author: raw.author as string | undefined,
      contentTypes,
      declareOriginal: raw.declareOriginal === true || undefined,
      login,
      publish: {
        steps: stepsRaw as PluginStep[],
        verify,
        timeouts,
      },
      keywords,
    },
  };
}

/** 把校验通过的 v2 清单适配为注册表/登录判定可直接使用的统一配置 */
export function pluginConfigFromManifestV2(
  manifest: PluginManifestV2,
): PlatformPluginConfig {
  const verify = manifest.publish.verify;
  return {
    id: manifest.id,
    name: manifest.name,
    color: manifest.color,
    homeUrl: manifest.homeUrl,
    publishUrl: manifest.publishUrl,
    version: manifest.version,
    author: manifest.author,
    contentTypes: [...manifest.contentTypes],
    declareOriginal: manifest.capabilities.declareOriginal || undefined,
    login: { ...manifest.login },
    publish: {
      steps: [],
      verify: verify
        ? {
            url: verify.url,
            inputSelector: verify.inputSelector,
            inputPlaceholder: verify.inputPlaceholder,
            buttonSelector: verify.buttonSelector,
            buttonText: verify.buttonText,
            timeout: verify.timeoutMs,
            interval: verify.intervalMs,
            titleTrimLength: verify.titleTrimLength,
          }
        : undefined,
      timeouts: { ...manifest.publish.timeouts },
    },
    schemaVersion: 2,
    engine: manifest.engine,
    manifestV2: manifest,
    keywords: manifest.keywords
      ? Object.fromEntries(
          Object.entries(manifest.keywords).map(([key, words]) => [
            key,
            [...words],
          ]),
        )
      : undefined,
  };
}

/**
 * 解析插件 JSON 文本：schemaVersion 为 2 时按严格 v2 清单校验，否则按 v1 配置校验。
 * 内置平台允许使用 v2 格式（可空 publish.steps 与 keywords，空 steps 沿用内置发布引擎）。
 */
export function parsePluginText(
  text: string,
  builtinIds: Set<string> = builtinPlatformIds,
): ParsePluginTextResult {
  const cleaned = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!cleaned) return { ok: false, error: "JSON 内容为空", cleaned };
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch (error) {
    return {
      ok: false,
      error: "JSON 解析失败：" + (error instanceof Error ? error.message : String(error)),
      cleaned,
    };
  }
  if (isRecord(raw)) {
    if (raw.schemaVersion === 2) {
      const parsed = parsePluginManifestV2(raw, { builtinIds });
      if (!parsed.ok) return { ok: false, error: parsed.error, cleaned };
      return {
        ok: true,
        plugin: pluginConfigFromManifestV2(parsed.plugin),
        cleaned,
      };
    }
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
      return {
        ok: false,
        error: `不支持的 schemaVersion：${JSON.stringify(raw.schemaVersion)}（仅支持 2，v1 插件请省略该字段）`,
        cleaned,
      };
    }
  }
  const parsed = parsePluginConfig(raw, builtinIds);
  if (!parsed.ok) return { ok: false, error: parsed.error, cleaned };
  return { ok: true, plugin: parsed.plugin, cleaned };
}

/** 把模板中的 {{title}}、{{description}}、{{topics}} 替换为草稿内容 */
export function renderTemplate(template: string, draft: PublishDraft): string {
  const topics = draft.topics
    .map((topic) => topic.trim())
    .filter(Boolean)
    .map((topic) => (topic.startsWith("#") ? topic : "#" + topic))
    .join(" ");
  return template.replace(
    /\{\{\s*(title|description|topics)\s*\}\}/g,
    (_match, key: string) => {
      if (key === "title") return draft.title || "";
      if (key === "description") return draft.description || "";
      return topics;
    },
  );
}
