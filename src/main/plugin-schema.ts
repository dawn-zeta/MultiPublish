import type { ContentType } from "../shared/types";
import { builtinPlatformIds } from "../shared/platforms.ts";
import { parseKeywordOverride } from "../shared/keywords.ts";

export const PLUGIN_SCHEMA_VERSION = 2 as const;
export const PLUGIN_ENGINE_VERSION = "2.0.0";
export const PLUGIN_STEP_PHASES = [
  "upload",
  "edit",
  "options",
  "submit",
  "verify",
] as const;
export const PLUGIN_HTTP_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
] as const;

export type PluginStepPhase = (typeof PLUGIN_STEP_PHASES)[number];
export type PluginHttpMethod = (typeof PLUGIN_HTTP_METHODS)[number];
export type PluginUploadFile = "video" | "images" | "cover";
export type PluginUploadStrategy = "auto" | "input" | "drop";
export type PluginFillTarget = "input" | "textarea" | "contenteditable";
export type PluginScrollDirection = "up" | "down" | "top" | "bottom";
export type PluginLiteral = string | number | boolean | null;

export type PluginCondition =
  | { all: PluginCondition[] }
  | { any: PluginCondition[] }
  | { not: PluginCondition }
  | { truthy: string }
  | { eq: [string, PluginLiteral] }
  | { ne: [string, PluginLiteral] }
  | { exists: { selector?: string; text?: string; visible?: boolean } }
  | { text: { includes?: string; excludes?: string } }
  | { url: { matches: string } };

export type PluginExpectation =
  | { text: string }
  | { url: string }
  | {
      response: {
        urlPattern: string;
        method?: PluginHttpMethod;
        bodyIncludes?: string;
        bodyMatches?: string;
      };
    };

export type PluginExpect =
  | PluginExpectation
  | { all: PluginExpect[] }
  | { any: PluginExpect[] };

export interface PluginLoginConfigV2 {
  hosts?: string[];
  loggedOutPathPattern?: string;
  loginSelectors?: string[];
  loggedInSelectors?: string[];
  loginTextPatterns?: string[];
  nameSelectors?: string[];
}

export interface PluginCapabilitiesV2 {
  schedule: boolean;
  declareOriginal: boolean;
  cover: boolean;
  verifyOriginal: boolean;
}

export interface PluginGateV2 {
  id: string;
  detect: PluginCondition;
  message: string;
  maxWaitMs: number;
}

export interface PluginStepRetryV2 {
  times: number;
  intervalMs?: number;
}

interface PluginStepCommon {
  id?: string;
  phase?: PluginStepPhase;
  when?: PluginCondition;
  optional?: boolean;
  timeoutMs?: number;
  retry?: PluginStepRetryV2;
  saveAs?: string;
}

export type PluginStepV2 =
  | (PluginStepCommon & {
      action: "waitFor";
      selector?: string;
      text?: string;
      exact?: boolean;
    })
  | (PluginStepCommon & { action: "wait"; ms: number })
  | (PluginStepCommon & { action: "waitUrl"; pattern: string })
  | (PluginStepCommon & {
      action: "waitForResponse";
      urlPattern: string;
      method?: PluginHttpMethod;
      status?: number | number[];
      bodyIncludes?: string;
    })
  | (PluginStepCommon & { action: "goto"; url: string })
  | (PluginStepCommon & {
      action: "upload";
      file: PluginUploadFile;
      selector?: string;
      nearText?: string;
      accept?: "video" | "image";
      strategy?: PluginUploadStrategy;
    })
  | (PluginStepCommon & {
      action: "fill";
      selector?: string;
      placeholder?: string;
      label?: string;
      target?: PluginFillTarget;
      value: string;
      verify?: boolean;
    })
  | (PluginStepCommon & {
      action: "click";
      selector?: string;
      text?: string;
      exact?: boolean;
      within?: string;
      waitAfterMs?: number;
    })
  | (PluginStepCommon & {
      action: "check";
      selector?: string;
      text?: string;
    })
  | (PluginStepCommon & { action: "press"; key: string; selector?: string })
  | (PluginStepCommon & {
      action: "hover";
      selector?: string;
      text?: string;
      exact?: boolean;
      within?: string;
    })
  | (PluginStepCommon & {
      action: "scroll";
      selector?: string;
      text?: string;
      direction?: PluginScrollDirection;
      amount?: number;
    })
  | (PluginStepCommon & { action: "assertText"; text: string })
  | (PluginStepCommon & {
      action: "setDateTime";
      selector?: string;
      placeholder?: string;
      label?: string;
      value: string;
    })
  | (PluginStepCommon & { action: "evaluate"; script: string });

export interface PluginVerifyV2 {
  url: string;
  matchUrl?: string;
  steps?: PluginStepV2[];
  expect?: PluginExpect;
  inputSelector?: string;
  inputPlaceholder?: string;
  buttonSelector?: string;
  buttonText?: string;
  titleTrimLength?: number;
  intervalMs?: number;
  timeoutMs?: number;
}

export interface PluginTimeoutsV2 {
  pageLoad?: number;
  default?: number;
  upload?: number;
  verify?: number;
}

export interface PluginPublishV2 {
  gates: PluginGateV2[];
  steps: PluginStepV2[];
  verify?: PluginVerifyV2;
  timeouts: PluginTimeoutsV2;
}

export interface PluginManifestV2 {
  schemaVersion: 2;
  engine: string;
  id: string;
  version: string;
  name: string;
  color: string;
  homeUrl: string;
  publishUrl: string;
  author?: string;
  contentTypes: ContentType[];
  capabilities: PluginCapabilitiesV2;
  login: PluginLoginConfigV2;
  publish: PluginPublishV2;
  /** 仅内置平台清单允许：页面文案匹配关键词覆盖分组 */
  keywords?: Record<string, string[]>;
}

export type ParsePluginManifestV2Result =
  | { ok: true; plugin: PluginManifestV2 }
  | { ok: false; error: string; path: string };

export interface ParsePluginManifestV2Options {
  currentEngineVersion?: string;
  /** 内置平台 id 集合；内置平台允许 keywords 与空 publish.steps（沿用内置引擎） */
  builtinIds?: Set<string>;
}

class PluginSchemaError extends Error {
  path: string;

  constructor(path: string, detail: string) {
    super(path ? `${path} ${detail}` : detail);
    this.name = "PluginSchemaError";
    this.path = path;
  }
}

function fail(path: string, detail: string): never {
  throw new PluginSchemaError(path, detail);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  Number.isInteger(value) &&
  value > 0;

const isLiteral = (value: unknown): value is PluginLiteral =>
  value === null ||
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

const ID_PATTERN = /^[a-z][a-z0-9_-]{1,39}$/;
const COMPONENT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PATH_SEGMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const URL_PATTERN = /^https?:\/\//i;

const DRAFT_VARIABLES = new Set([
  "id",
  "type",
  "title",
  "description",
  "topics",
  "topicsText",
  "mediaPaths",
  "videoPath",
  "imagePaths",
  "coverPath",
  "accountIds",
  "declareOriginal",
  "scheduledAt",
  "scheduledDate",
  "scheduledTime",
]);

const TOP_LEVEL_KEYS = [
  "schemaVersion",
  "engine",
  "id",
  "version",
  "name",
  "color",
  "homeUrl",
  "publishUrl",
  "author",
  "contentTypes",
  "capabilities",
  "login",
  "publish",
] as const;
/** 仅内置平台 v2 清单可用的顶层字段 */
const BUILTIN_TOP_LEVEL_KEYS = ["keywords"] as const;
const CAPABILITY_KEYS = [
  "schedule",
  "declareOriginal",
  "cover",
  "verifyOriginal",
] as const;
const LOGIN_KEYS = [
  "hosts",
  "loggedOutPathPattern",
  "loginSelectors",
  "loggedInSelectors",
  "loginTextPatterns",
  "nameSelectors",
] as const;
const LOGIN_ARRAY_KEYS = [
  "hosts",
  "loginSelectors",
  "loggedInSelectors",
  "loginTextPatterns",
  "nameSelectors",
] as const;
const COMMON_STEP_KEYS = [
  "id",
  "action",
  "phase",
  "when",
  "optional",
  "timeoutMs",
  "retry",
  "saveAs",
] as const;
const PUBLISH_KEYS = ["steps", "verify", "timeouts", "gates"] as const;
const GATE_KEYS = ["id", "detect", "message", "maxWaitMs"] as const;
const TIMEOUT_KEYS = ["pageLoad", "default", "upload", "verify"] as const;
const VERIFY_KEYS = [
  "url",
  "matchUrl",
  "steps",
  "expect",
  "inputSelector",
  "inputPlaceholder",
  "buttonSelector",
  "buttonText",
  "titleTrimLength",
  "intervalMs",
  "timeoutMs",
] as const;
const WAIT_FOR_RESPONSE_KEYS = [
  "urlPattern",
  "method",
  "status",
  "bodyIncludes",
] as const;
const UPLOAD_KEYS = [
  "file",
  "selector",
  "nearText",
  "accept",
  "strategy",
] as const;
const FILL_KEYS = [
  "selector",
  "placeholder",
  "label",
  "target",
  "value",
  "verify",
] as const;
const CLICK_KEYS = [
  "selector",
  "text",
  "exact",
  "within",
  "waitAfterMs",
] as const;
const MAX_CONDITION_DEPTH = 8;

function assertKnownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  at: string,
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length) fail(at, `含有未知字段：${unknown.join("、")}`);
}

function assertValidRegExp(value: string, at: string): void {
  try {
    new RegExp(value);
  } catch {
    fail(at, "不是合法的正则表达式");
  }
}

function parseHttpUrl(value: unknown, at: string): string {
  if (!isNonEmptyString(value)) fail(at, "必须是非空字符串");
  if (!URL_PATTERN.test(value)) fail(at, "必须是以 http:// 或 https:// 开头的地址");
  try {
    new URL(value);
  } catch {
    fail(at, "不是合法的 URL");
  }
  return value;
}

function copyOptionalNonEmptyString(
  raw: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
  at: string,
): void {
  const value = raw[key];
  if (value === undefined) return;
  if (!isNonEmptyString(value)) fail(`${at}.${key}`, "必须是非空字符串");
  target[key] = value;
}

function copyOptionalBoolean(
  raw: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
  at: string,
): void {
  const value = raw[key];
  if (value === undefined) return;
  if (typeof value !== "boolean") fail(`${at}.${key}`, "必须是布尔值");
  target[key] = value;
}

function copyOptionalPositiveNumber(
  raw: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
  at: string,
): void {
  const value = raw[key];
  if (value === undefined) return;
  if (!isPositiveNumber(value)) fail(`${at}.${key}`, "必须是正数");
  target[key] = value;
}

function parseHttpMethod(value: unknown, at: string): PluginHttpMethod {
  if (!isNonEmptyString(value))
    fail(at, `只能是 ${PLUGIN_HTTP_METHODS.join(" / ")}`);
  const method = value.trim().toUpperCase();
  if (!PLUGIN_HTTP_METHODS.includes(method as PluginHttpMethod))
    fail(at, `只能是 ${PLUGIN_HTTP_METHODS.join(" / ")}`);
  return method as PluginHttpMethod;
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
}

type RangeComparator =
  | { op: "^" | "~" | ">=" | "<=" | ">" | "<" | "="; version: Semver }
  | { op: "any" };

const SEMVER_VERSION_PATTERN =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const RANGE_TOKEN_PATTERN = /^(\^|~|>=|<=|>|<|=)?v?(\d+)\.(\d+)\.(\d+)$/;

function parseSemver(value: string): Semver | undefined {
  const match = SEMVER_VERSION_PATTERN.exec(value.trim());
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function parseEngineRange(range: string): RangeComparator[][] | undefined {
  if (!isNonEmptyString(range)) return undefined;
  const clauses: RangeComparator[][] = [];
  for (const rawClause of range.split("||")) {
    const clause = rawClause.trim();
    if (!clause) return undefined;
    const comparators: RangeComparator[] = [];
    for (const token of clause.split(/\s+/)) {
      if (token === "*" || token === "x" || token === "X") {
        comparators.push({ op: "any" });
        continue;
      }
      const match = RANGE_TOKEN_PATTERN.exec(token);
      if (!match) return undefined;
      comparators.push({
        op: (match[1] ?? "=") as Exclude<RangeComparator["op"], "any">,
        version: {
          major: Number(match[2]),
          minor: Number(match[3]),
          patch: Number(match[4]),
        },
      });
    }
    clauses.push(comparators);
  }
  return clauses.length ? clauses : undefined;
}

function compareSemver(left: Semver, right: Semver): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function comparatorSatisfied(
  comparator: RangeComparator,
  version: Semver,
): boolean {
  if (comparator.op === "any") return true;
  const comparison = compareSemver(version, comparator.version);
  switch (comparator.op) {
    case "=":
      return comparison === 0;
    case ">=":
      return comparison >= 0;
    case ">":
      return comparison > 0;
    case "<=":
      return comparison <= 0;
    case "<":
      return comparison < 0;
    case "~":
      return (
        comparison >= 0 &&
        version.major === comparator.version.major &&
        version.minor === comparator.version.minor
      );
    case "^": {
      if (comparison < 0) return false;
      if (comparator.version.major > 0)
        return version.major === comparator.version.major;
      if (comparator.version.minor > 0) {
        return (
          version.major === 0 && version.minor === comparator.version.minor
        );
      }
      return (
        version.major === 0 &&
        version.minor === 0 &&
        version.patch === comparator.version.patch
      );
    }
  }
}

export function isValidEngineRange(range: string): boolean {
  return parseEngineRange(range) !== undefined;
}

export function satisfiesEngineRange(
  requirement: string,
  version: string = PLUGIN_ENGINE_VERSION,
): boolean {
  const clauses = parseEngineRange(requirement);
  const parsedVersion = parseSemver(version);
  if (!clauses || !parsedVersion) return false;
  return clauses.some((comparators) =>
    comparators.every((comparator) =>
      comparatorSatisfied(comparator, parsedVersion),
    ),
  );
}

function contextPathError(path: string): string | undefined {
  if (!isNonEmptyString(path))
    return "必须引用 draft.* 或 vars.* 变量，例如 draft.coverPath";
  const segments = path.split(".");
  if (segments[0] === "draft") {
    return segments.length === 2 && DRAFT_VARIABLES.has(segments[1])
      ? undefined
      : `不支持的上下文变量：${path}`;
  }
  if (segments[0] === "vars") {
    return segments.length >= 2 &&
      segments.slice(1).every((segment) => PATH_SEGMENT_PATTERN.test(segment))
      ? undefined
      : "vars 变量路径格式不正确";
  }
  return "必须引用 draft.* 或 vars.* 变量，例如 draft.coverPath";
}

function parseCondition(
  raw: unknown,
  at: string,
  depth = 0,
): PluginCondition {
  if (depth > MAX_CONDITION_DEPTH)
    fail(at, `条件嵌套过深（最多 ${MAX_CONDITION_DEPTH} 层）`);
  if (!isRecord(raw)) fail(at, "必须是条件对象");
  const keys = Object.keys(raw);
  if (keys.length !== 1) {
    fail(
      at,
      "条件对象必须且只能包含一个操作符（all/any/not/truthy/eq/ne/exists/text/url）",
    );
  }
  const operator = keys[0];
  const value = raw[operator];
  switch (operator) {
    case "all":
    case "any": {
      if (!Array.isArray(value) || value.length === 0)
        fail(`${at}.${operator}`, "必须是非空条件数组");
      const items = value.map((item, index) =>
        parseCondition(item, `${at}.${operator}[${index}]`, depth + 1),
      );
      return operator === "all" ? { all: items } : { any: items };
    }
    case "not":
      return { not: parseCondition(value, `${at}.not`, depth + 1) };
    case "truthy": {
      if (!isNonEmptyString(value)) {
        fail(
          `${at}.truthy`,
          "必须引用 draft.* 或 vars.* 变量，例如 draft.coverPath",
        );
      }
      const error = contextPathError(value);
      if (error) fail(`${at}.truthy`, error);
      return { truthy: value };
    }
    case "eq":
    case "ne": {
      if (!Array.isArray(value) || value.length !== 2) {
        fail(`${at}.${operator}`, "必须是 [变量路径, 字面量] 两元数组");
      }
      if (!isNonEmptyString(value[0])) {
        fail(
          `${at}.${operator}[0]`,
          "必须引用 draft.* 或 vars.* 变量，例如 draft.type",
        );
      }
      const pathError = contextPathError(value[0]);
      if (pathError) fail(`${at}.${operator}[0]`, pathError);
      if (!isLiteral(value[1])) {
        fail(`${at}.${operator}[1]`, "必须是字符串、有限数字、布尔值或 null");
      }
      const pair: [string, PluginLiteral] = [value[0], value[1]];
      return operator === "eq" ? { eq: pair } : { ne: pair };
    }
    case "exists": {
      if (!isRecord(value)) fail(`${at}.exists`, "必须是对象");
      assertKnownKeys(value, ["selector", "text", "visible"], `${at}.exists`);
      if (value.selector === undefined && value.text === undefined) {
        fail(`${at}.exists`, "需要 selector 或 text");
      }
      const exists: { selector?: string; text?: string; visible?: boolean } = {};
      copyOptionalNonEmptyString(value, exists, "selector", `${at}.exists`);
      copyOptionalNonEmptyString(value, exists, "text", `${at}.exists`);
      copyOptionalBoolean(value, exists, "visible", `${at}.exists`);
      return { exists };
    }
    case "text": {
      if (!isRecord(value)) fail(`${at}.text`, "必须是对象");
      assertKnownKeys(value, ["includes", "excludes"], `${at}.text`);
      if (value.includes === undefined && value.excludes === undefined) {
        fail(`${at}.text`, "需要 includes 或 excludes 之一");
      }
      const text: { includes?: string; excludes?: string } = {};
      copyOptionalNonEmptyString(value, text, "includes", `${at}.text`);
      copyOptionalNonEmptyString(value, text, "excludes", `${at}.text`);
      return { text };
    }
    case "url": {
      if (!isRecord(value)) fail(`${at}.url`, "必须是对象");
      assertKnownKeys(value, ["matches"], `${at}.url`);
      if (!isNonEmptyString(value.matches))
        fail(`${at}.url.matches`, "必须是非空字符串");
      assertValidRegExp(value.matches, `${at}.url.matches`);
      return { url: { matches: value.matches } };
    }
    default:
      fail(
        at,
        `不支持的条件操作符：${operator}（支持 all/any/not/truthy/eq/ne/exists/text/url）`,
      );
  }
}

function parseExpect(raw: unknown, at: string, depth = 0): PluginExpect {
  if (depth > MAX_CONDITION_DEPTH)
    fail(at, `验真期望嵌套过深（最多 ${MAX_CONDITION_DEPTH} 层）`);
  if (!isRecord(raw)) fail(at, "必须是对象");
  const keys = Object.keys(raw);
  if (keys.length !== 1) {
    fail(at, "必须且只能包含一个字段（text / url / response / all / any）");
  }
  const key = keys[0];
  const value = raw[key];
  if (key === "all" || key === "any") {
    if (!Array.isArray(value) || value.length === 0)
      fail(`${at}.${key}`, "必须是非空数组");
    const items = value.map((item, index) =>
      parseExpect(item, `${at}.${key}[${index}]`, depth + 1),
    );
    return key === "all" ? { all: items } : { any: items };
  }
  switch (key) {
    case "text":
      if (!isNonEmptyString(value)) fail(`${at}.text`, "必须是非空字符串");
      return { text: value };
    case "url":
      if (!isNonEmptyString(value)) fail(`${at}.url`, "必须是非空字符串");
      assertValidRegExp(value, `${at}.url`);
      return { url: value };
    case "response": {
      if (!isRecord(value)) fail(`${at}.response`, "必须是对象");
      assertKnownKeys(
        value,
        ["urlPattern", "method", "bodyIncludes", "bodyMatches"],
        `${at}.response`,
      );
      if (!isNonEmptyString(value.urlPattern))
        fail(`${at}.response.urlPattern`, "必须是非空字符串");
      assertValidRegExp(value.urlPattern, `${at}.response.urlPattern`);
      const response: {
        urlPattern: string;
        method?: PluginHttpMethod;
        bodyIncludes?: string;
        bodyMatches?: string;
      } = { urlPattern: value.urlPattern };
      if (value.method !== undefined)
        response.method = parseHttpMethod(
          value.method,
          `${at}.response.method`,
        );
      if (value.bodyIncludes === undefined && value.bodyMatches === undefined) {
        fail(`${at}.response`, "需要 bodyIncludes 或 bodyMatches 之一");
      }
      copyOptionalNonEmptyString(value, response, "bodyIncludes", `${at}.response`);
      if (value.bodyMatches !== undefined) {
        if (!isNonEmptyString(value.bodyMatches))
          fail(`${at}.response.bodyMatches`, "必须是非空字符串");
        assertValidRegExp(value.bodyMatches, `${at}.response.bodyMatches`);
        response.bodyMatches = value.bodyMatches;
      }
      return { response };
    }
    default:
      fail(at, `不支持的验真期望字段：${key}（支持 text / url / response / all / any）`);
  }
}

function parseStepCommon(
  raw: Record<string, unknown>,
  at: string,
  context: "publish" | "verify",
): PluginStepCommon {
  const common: PluginStepCommon = {};
  if (raw.id !== undefined) {
    if (!isNonEmptyString(raw.id) || !COMPONENT_ID_PATTERN.test(raw.id))
      fail(
        `${at}.id`,
        "必须是小写字母开头的 1~40 位小写字母、数字、- 或 _",
      );
    common.id = raw.id;
  }
  if (raw.phase !== undefined) {
    if (context === "verify") fail(`${at}.phase`, "verify 步骤不支持 phase");
    if (!PLUGIN_STEP_PHASES.includes(raw.phase as PluginStepPhase)) {
      fail(
        `${at}.phase`,
        `只能是 ${PLUGIN_STEP_PHASES.join(" / ")}`,
      );
    }
    common.phase = raw.phase as PluginStepPhase;
  }
  if (raw.when !== undefined)
    common.when = parseCondition(raw.when, `${at}.when`);
  if (raw.optional !== undefined) {
    if (typeof raw.optional !== "boolean")
      fail(`${at}.optional`, "必须是布尔值");
    common.optional = raw.optional;
  }
  if (raw.timeoutMs !== undefined) {
    if (!isPositiveNumber(raw.timeoutMs))
      fail(`${at}.timeoutMs`, "必须是正数");
    common.timeoutMs = raw.timeoutMs;
  }
  if (raw.saveAs !== undefined) {
    if (!isNonEmptyString(raw.saveAs) || !VAR_NAME_PATTERN.test(raw.saveAs))
      fail(`${at}.saveAs`, "必须是字母或下划线开头的变量名");
    common.saveAs = raw.saveAs;
  }
  if (raw.retry !== undefined) {
    if (common.phase === "submit")
      fail(`${at}.retry`, "submit 阶段步骤不允许自动重试");
    if (!isRecord(raw.retry)) fail(`${at}.retry`, "必须是对象");
    assertKnownKeys(raw.retry, ["times", "intervalMs"], `${at}.retry`);
    if (
      typeof raw.retry.times !== "number" ||
      !Number.isInteger(raw.retry.times) ||
      raw.retry.times < 1 ||
      raw.retry.times > 5
    ) {
      fail(`${at}.retry.times`, "必须是 1~5 的整数");
    }
    const retry: PluginStepRetryV2 = { times: raw.retry.times };
    if (raw.retry.intervalMs !== undefined) {
      if (!isPositiveNumber(raw.retry.intervalMs))
        fail(`${at}.retry.intervalMs`, "必须是正数");
      retry.intervalMs = raw.retry.intervalMs;
    }
    common.retry = retry;
  }
  return common;
}

function parseStep(
  raw: unknown,
  at: string,
  context: "publish" | "verify",
): PluginStepV2 {
  if (!isRecord(raw)) fail(at, "必须是对象");
  if (raw.action === undefined) fail(at, "缺少 action 字段");
  if (!isNonEmptyString(raw.action)) fail(`${at}.action`, "必须是非空字符串");
  const action = raw.action;
  const common = parseStepCommon(raw, at, context);
  const allow = (extra: readonly string[]) =>
    assertKnownKeys(raw, [...COMMON_STEP_KEYS, ...extra], at);
  const step: Record<string, unknown> = { action, ...common };
  const copyString = (key: string) =>
    copyOptionalNonEmptyString(raw, step, key, at);
  const copyBoolean = (key: string) => copyOptionalBoolean(raw, step, key, at);
  const copyPositive = (key: string) =>
    copyOptionalPositiveNumber(raw, step, key, at);

  switch (action) {
    case "waitFor":
      allow(["selector", "text", "exact"]);
      if (raw.selector === undefined && raw.text === undefined)
        fail(`${at}(waitFor)`, "需要 selector 或 text");
      copyString("selector");
      copyString("text");
      copyBoolean("exact");
      return step as unknown as PluginStepV2;
    case "wait":
      allow(["ms"]);
      if (
        typeof raw.ms !== "number" ||
        !Number.isFinite(raw.ms) ||
        raw.ms < 0
      ) {
        fail(`${at}(wait)`, "需要非负数字 ms");
      }
      step.ms = raw.ms;
      return step as unknown as PluginStepV2;
    case "waitUrl":
      allow(["pattern"]);
      if (!isNonEmptyString(raw.pattern))
        fail(`${at}(waitUrl)`, "需要正则字符串 pattern");
      assertValidRegExp(raw.pattern, `${at}.pattern`);
      step.pattern = raw.pattern;
      return step as unknown as PluginStepV2;
    case "waitForResponse":
      allow(WAIT_FOR_RESPONSE_KEYS);
      if (!isNonEmptyString(raw.urlPattern))
        fail(`${at}(waitForResponse)`, "需要正则字符串 urlPattern");
      assertValidRegExp(raw.urlPattern, `${at}.urlPattern`);
      step.urlPattern = raw.urlPattern;
      if (raw.method !== undefined)
        step.method = parseHttpMethod(raw.method, `${at}.method`);
      if (raw.status !== undefined) {
        const statuses = Array.isArray(raw.status) ? raw.status : [raw.status];
        if (
          statuses.length === 0 ||
          statuses.some(
            (status) =>
              typeof status !== "number" ||
              !Number.isInteger(status) ||
              status < 100 ||
              status > 599,
          )
        ) {
          fail(`${at}.status`, "必须是 100~599 的整数或非空整数数组");
        }
        step.status = Array.isArray(raw.status) ? [...statuses] : statuses[0];
      }
      copyString("bodyIncludes");
      return step as unknown as PluginStepV2;
    case "goto":
      allow(["url"]);
      step.url = parseHttpUrl(raw.url, `${at}.url`);
      return step as unknown as PluginStepV2;
    case "upload":
      allow(UPLOAD_KEYS);
      if (!["video", "images", "cover"].includes(String(raw.file)))
        fail(`${at}(upload)`, "file 只能是 video / images / cover");
      step.file = raw.file;
      copyString("selector");
      copyString("nearText");
      if (
        raw.accept !== undefined &&
        raw.accept !== "video" &&
        raw.accept !== "image"
      ) {
        fail(`${at}.accept`, "只能是 video 或 image");
      }
      if (raw.accept !== undefined) step.accept = raw.accept;
      if (
        raw.strategy !== undefined &&
        !["auto", "input", "drop"].includes(String(raw.strategy))
      ) {
        fail(`${at}.strategy`, "只能是 auto / input / drop");
      }
      if (raw.strategy !== undefined) step.strategy = raw.strategy;
      return step as unknown as PluginStepV2;
    case "fill":
      allow(FILL_KEYS);
      if (
        raw.selector === undefined &&
        raw.placeholder === undefined &&
        raw.label === undefined
      ) {
        fail(`${at}(fill)`, "需要 selector、placeholder 或 label 之一");
      }
      copyString("selector");
      copyString("placeholder");
      copyString("label");
      if (
        raw.target !== undefined &&
        !["input", "textarea", "contenteditable"].includes(String(raw.target))
      ) {
        fail(`${at}.target`, "只能是 input / textarea / contenteditable");
      }
      if (raw.target !== undefined) step.target = raw.target;
      if (typeof raw.value !== "string")
        fail(`${at}(fill)`, "需要字符串 value");
      step.value = raw.value;
      copyBoolean("verify");
      return step as unknown as PluginStepV2;
    case "click":
      allow(CLICK_KEYS);
      if (raw.selector === undefined && raw.text === undefined)
        fail(`${at}(click)`, "需要 selector 或 text");
      copyString("selector");
      copyString("text");
      copyBoolean("exact");
      copyString("within");
      copyPositive("waitAfterMs");
      return step as unknown as PluginStepV2;
    case "check":
      allow(["selector", "text"]);
      if (raw.selector === undefined && raw.text === undefined)
        fail(`${at}(check)`, "需要 selector 或 text");
      copyString("selector");
      copyString("text");
      return step as unknown as PluginStepV2;
    case "press":
      allow(["key", "selector"]);
      if (!isNonEmptyString(raw.key))
        fail(`${at}(press)`, "需要非空字符串 key");
      step.key = raw.key;
      copyString("selector");
      return step as unknown as PluginStepV2;
    case "hover":
      allow(CLICK_KEYS.filter((key) => key !== "waitAfterMs"));
      if (raw.selector === undefined && raw.text === undefined)
        fail(`${at}(hover)`, "需要 selector 或 text");
      copyString("selector");
      copyString("text");
      copyBoolean("exact");
      copyString("within");
      return step as unknown as PluginStepV2;
    case "scroll": {
      allow(["selector", "text", "direction", "amount"]);
      if (
        raw.selector === undefined &&
        raw.text === undefined &&
        raw.direction === undefined
      ) {
        fail(`${at}(scroll)`, "需要 selector、text 或 direction 之一");
      }
      copyString("selector");
      copyString("text");
      if (
        raw.direction !== undefined &&
        !["up", "down", "top", "bottom"].includes(String(raw.direction))
      ) {
        fail(`${at}.direction`, "只能是 up / down / top / bottom");
      }
      if (raw.direction !== undefined) step.direction = raw.direction;
      copyPositive("amount");
      return step as unknown as PluginStepV2;
    }
    case "assertText":
      allow(["text"]);
      if (!isNonEmptyString(raw.text)) fail(`${at}(assertText)`, "需要 text");
      step.text = raw.text;
      return step as unknown as PluginStepV2;
    case "setDateTime":
      allow(["selector", "placeholder", "label", "value"]);
      if (
        raw.selector === undefined &&
        raw.placeholder === undefined &&
        raw.label === undefined
      ) {
        fail(`${at}(setDateTime)`, "需要 selector、placeholder 或 label 之一");
      }
      copyString("selector");
      copyString("placeholder");
      copyString("label");
      if (!isNonEmptyString(raw.value))
        fail(`${at}(setDateTime)`, "需要非空字符串 value");
      step.value = raw.value;
      return step as unknown as PluginStepV2;
    case "evaluate":
      allow(["script"]);
      if (!isNonEmptyString(raw.script))
        fail(`${at}(evaluate)`, "需要非空字符串 script");
      step.script = raw.script;
      return step as unknown as PluginStepV2;
    default:
      fail(at, `使用了不支持的 action：${action}`);
  }
}

function parseStepList(
  raw: unknown,
  at: string,
  context: "publish" | "verify",
  allowEmpty = false,
): PluginStepV2[] {
  if (!Array.isArray(raw)) fail(at, "必须是数组");
  if (raw.length === 0) {
    if (!allowEmpty) fail(at, "必须是非空数组");
    return [];
  }
  const steps: PluginStepV2[] = [];
  const ids = new Set<string>();
  let hasSubmit = false;
  raw.forEach((item, index) => {
    const itemAt = `${at}[${index}]`;
    const step = parseStep(item, itemAt, context);
    if (step.id !== undefined) {
      if (ids.has(step.id)) fail(`${itemAt}.id`, `重复：${step.id}`);
      ids.add(step.id);
    }
    if (context === "publish" && step.phase === "submit") {
      if (step.optional === true)
        fail(`${itemAt}.optional`, "submit 阶段步骤不能设为 optional");
      hasSubmit = true;
    }
    steps.push(step);
  });
  if (context === "publish" && !hasSubmit)
    fail(at, "至少需要一个 phase 为 submit 的步骤");
  return steps;
}

function parseGate(raw: unknown, at: string): PluginGateV2 {
  if (!isRecord(raw)) fail(at, "必须是对象");
  assertKnownKeys(raw, GATE_KEYS, at);
  if (!isNonEmptyString(raw.id) || !COMPONENT_ID_PATTERN.test(raw.id)) {
    fail(
      `${at}.id`,
      "必须是小写字母开头的 1~40 位小写字母、数字、- 或 _",
    );
  }
  const detect = parseCondition(raw.detect, `${at}.detect`);
  if (!isNonEmptyString(raw.message))
    fail(`${at}.message`, "必须是非空字符串");
  if (raw.message.length > 500)
    fail(`${at}.message`, "长度不能超过 500");
  if (!isPositiveInteger(raw.maxWaitMs))
    fail(`${at}.maxWaitMs`, "必须是正整数（毫秒）");
  return {
    id: raw.id,
    detect,
    message: raw.message,
    maxWaitMs: raw.maxWaitMs,
  };
}

function parseVerify(raw: unknown, at: string): PluginVerifyV2 {
  if (!isRecord(raw)) fail(at, "必须是对象");
  assertKnownKeys(raw, VERIFY_KEYS, at);
  const verify: Record<string, unknown> = {
    url: parseHttpUrl(raw.url, `${at}.url`),
  };
  if (raw.matchUrl !== undefined) {
    if (!isNonEmptyString(raw.matchUrl))
      fail(`${at}.matchUrl`, "必须是非空字符串");
    assertValidRegExp(raw.matchUrl, `${at}.matchUrl`);
    verify.matchUrl = raw.matchUrl;
  }
  if (raw.steps !== undefined)
    verify.steps = parseStepList(raw.steps, `${at}.steps`, "verify");
  if (raw.expect !== undefined)
    verify.expect = parseExpect(raw.expect, `${at}.expect`);
  copyOptionalNonEmptyString(raw, verify, "inputSelector", at);
  copyOptionalNonEmptyString(raw, verify, "inputPlaceholder", at);
  copyOptionalNonEmptyString(raw, verify, "buttonSelector", at);
  copyOptionalNonEmptyString(raw, verify, "buttonText", at);
  if (raw.titleTrimLength !== undefined) {
    if (!isPositiveInteger(raw.titleTrimLength))
      fail(`${at}.titleTrimLength`, "必须是正整数");
    verify.titleTrimLength = raw.titleTrimLength;
  }
  copyOptionalPositiveNumber(raw, verify, "intervalMs", at);
  copyOptionalPositiveNumber(raw, verify, "timeoutMs", at);
  return verify as unknown as PluginVerifyV2;
}

function parseTimeouts(raw: unknown, at: string): PluginTimeoutsV2 {
  if (raw === undefined) return {};
  if (!isRecord(raw)) fail(at, "必须是对象");
  assertKnownKeys(raw, TIMEOUT_KEYS, at);
  const timeouts: PluginTimeoutsV2 = {};
  for (const key of TIMEOUT_KEYS) {
    if (raw[key] === undefined) continue;
    if (!isPositiveNumber(raw[key])) fail(`${at}.${key}`, "必须是正数");
    timeouts[key] = raw[key];
  }
  return timeouts;
}

function parsePublish(raw: unknown, allowEmptySteps = false): PluginPublishV2 {
  const at = "publish";
  if (!isRecord(raw)) fail(at, "必须是对象");
  assertKnownKeys(raw, PUBLISH_KEYS, at);
  if (raw.steps === undefined)
    fail(
      `${at}.steps`,
      allowEmptySteps
        ? "缺少该字段，必须是数组（留空数组表示沿用内置发布引擎）"
        : "缺少该字段，必须是非空数组",
    );
  const steps = parseStepList(
    raw.steps,
    `${at}.steps`,
    "publish",
    allowEmptySteps,
  );
  const gates: PluginGateV2[] = [];
  if (raw.gates !== undefined) {
    if (!Array.isArray(raw.gates)) fail(`${at}.gates`, "必须是数组");
    const gateIds = new Set<string>();
    raw.gates.forEach((item, index) => {
      const gateAt = `${at}.gates[${index}]`;
      const gate = parseGate(item, gateAt);
      if (gateIds.has(gate.id))
        fail(`${gateAt}.id`, `重复：${gate.id}`);
      gateIds.add(gate.id);
      gates.push(gate);
    });
  }
  const timeouts = parseTimeouts(raw.timeouts, `${at}.timeouts`);
  const publish: PluginPublishV2 = { gates, steps, timeouts };
  if (raw.verify !== undefined)
    publish.verify = parseVerify(raw.verify, `${at}.verify`);
  return publish;
}

function parseCapabilities(raw: unknown): PluginCapabilitiesV2 {
  const capabilities: PluginCapabilitiesV2 = {
    schedule: false,
    declareOriginal: false,
    cover: false,
    verifyOriginal: false,
  };
  if (raw === undefined) return capabilities;
  if (!isRecord(raw)) fail("capabilities", "必须是对象");
  assertKnownKeys(raw, CAPABILITY_KEYS, "capabilities");
  for (const key of CAPABILITY_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "boolean")
      fail(`capabilities.${key}`, "必须是布尔值");
    capabilities[key] = value;
  }
  return capabilities;
}

function parseLogin(raw: unknown, at: string): PluginLoginConfigV2 {
  if (raw === undefined) return {};
  if (!isRecord(raw)) fail(at, "必须是对象");
  assertKnownKeys(raw, LOGIN_KEYS, at);
  const login: Record<string, unknown> = {};
  for (const key of LOGIN_ARRAY_KEYS) {
    const value = raw[key];
    if (value === undefined) continue;
    if (!Array.isArray(value))
      fail(`${at}.${key}`, "必须是字符串数组");
    value.forEach((item, index) => {
      if (!isNonEmptyString(item))
        fail(`${at}.${key}[${index}]`, "必须是非空字符串");
      if (key === "loginTextPatterns")
        assertValidRegExp(item, `${at}.${key}[${index}]`);
    });
    login[key] = [...value];
  }
  if (raw.loggedOutPathPattern !== undefined) {
    if (!isNonEmptyString(raw.loggedOutPathPattern)) {
      fail(`${at}.loggedOutPathPattern`, "必须是非空字符串");
    }
    assertValidRegExp(raw.loggedOutPathPattern, `${at}.loggedOutPathPattern`);
    login.loggedOutPathPattern = raw.loggedOutPathPattern;
  }
  return login as PluginLoginConfigV2;
}

function parseContentTypes(raw: unknown): ContentType[] {
  if (raw === undefined) return ["video"];
  if (!Array.isArray(raw)) fail("contentTypes", "必须是数组");
  if (raw.length === 0) fail("contentTypes", "至少包含一种内容类型");
  const types: ContentType[] = [];
  raw.forEach((item, index) => {
    if (item !== "video" && item !== "image_text")
      fail(`contentTypes[${index}]`, "只能是 video 或 image_text");
    if (!types.includes(item)) types.push(item);
  });
  return types;
}

function parseEngine(raw: unknown, currentVersion: string): string {
  if (!isNonEmptyString(raw))
    fail("engine", "必须是非空字符串，例如 ^2.0.0");
  const range = raw.trim();
  if (!isValidEngineRange(range))
    fail("engine", "必须是合法的版本范围（例如 ^2.0.0 或 >=2.0.0 <3.0.0）");
  if (!satisfiesEngineRange(range, currentVersion))
    fail("engine", `不兼容：插件要求 ${range}，当前内核 ${currentVersion}`);
  return range;
}

export function parsePluginManifestV2(
  raw: unknown,
  options: ParsePluginManifestV2Options = {},
): ParsePluginManifestV2Result {
  try {
    if (!isRecord(raw)) fail("", "插件清单必须是 JSON 对象");
    if (raw.schemaVersion !== PLUGIN_SCHEMA_VERSION) {
      if (raw.schemaVersion === undefined)
        fail("schemaVersion", "缺少该字段，v2 插件必须声明 schemaVersion: 2");
      fail(
        "schemaVersion",
        `仅支持 ${PLUGIN_SCHEMA_VERSION}，收到 ${JSON.stringify(raw.schemaVersion)}`,
      );
    }
    const builtinIds = options.builtinIds ?? builtinPlatformIds;
    const isBuiltin = typeof raw.id === "string" && builtinIds.has(raw.id);
    const unknown = Object.keys(raw).filter((key) => {
      if ((TOP_LEVEL_KEYS as readonly string[]).includes(key)) return false;
      if (
        isBuiltin &&
        (BUILTIN_TOP_LEVEL_KEYS as readonly string[]).includes(key)
      )
        return false;
      return true;
    });
    if (unknown.length)
      fail("", `插件清单含有未知字段：${unknown.join("、")}`);

    if (!isNonEmptyString(raw.id) || !ID_PATTERN.test(raw.id)) {
      fail(
        "id",
        "必须是小写字母开头的 2~40 位小写字母、数字、- 或 _",
      );
    }
    if (!isNonEmptyString(raw.version) || !VERSION_PATTERN.test(raw.version)) {
      fail(
        "version",
        "必须是 1~64 位字母、数字或 . _ + - 组成的版本号",
      );
    }
    if (
      !isNonEmptyString(raw.name) ||
      raw.name.trim().length > 30
    ) {
      fail("name", "必须是 1~30 个字符的显示名称");
    }
    if (!isNonEmptyString(raw.color) || !COLOR_PATTERN.test(raw.color)) {
      fail("color", "必须是 #RRGGBB 格式的颜色");
    }
    const homeUrl = parseHttpUrl(raw.homeUrl, "homeUrl");
    const publishUrl = parseHttpUrl(raw.publishUrl, "publishUrl");
    let author: string | undefined;
    if (raw.author !== undefined) {
      if (!isNonEmptyString(raw.author) || raw.author.trim().length > 60)
        fail("author", "必须是 1~60 个字符的作者名称");
      author = raw.author.trim();
    }
    const contentTypes = parseContentTypes(raw.contentTypes);
    const engine = parseEngine(
      raw.engine,
      options.currentEngineVersion ?? PLUGIN_ENGINE_VERSION,
    );
    const capabilities = parseCapabilities(raw.capabilities);
    const login = parseLogin(raw.login, "login");
    const publish = parsePublish(raw.publish, isBuiltin);
    let keywords: Record<string, string[]> | undefined;
    if (isBuiltin && raw.keywords !== undefined) {
      const parsedKeywords = parseKeywordOverride(
        raw.keywords,
        true,
        raw.id,
      );
      if (typeof parsedKeywords === "string") fail("", parsedKeywords);
      keywords = parsedKeywords;
    }

    const plugin: PluginManifestV2 = {
      schemaVersion: PLUGIN_SCHEMA_VERSION,
      engine,
      id: raw.id,
      version: raw.version,
      name: raw.name.trim(),
      color: raw.color,
      homeUrl,
      publishUrl,
      contentTypes,
      capabilities,
      login,
      publish,
    };
    if (author !== undefined) plugin.author = author;
    if (keywords !== undefined) plugin.keywords = keywords;
    return { ok: true, plugin };
  } catch (error) {
    if (error instanceof PluginSchemaError) {
      return { ok: false, error: error.message, path: error.path };
    }
    throw error;
  }
}
