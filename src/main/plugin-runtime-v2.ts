import type { WebContents } from "electron";
import type { PublishDraft, TaskStatus } from "../shared/types";
import type { PlatformPluginConfig } from "./plugin-config";
import type {
  PluginCondition,
  PluginExpect,
  PluginGateV2,
  PluginLiteral,
  PluginManifestV2,
  PluginStepV2,
  PluginVerifyV2,
} from "./plugin-schema.ts";
import {
  allFrames,
  cdpCommand,
  clickCheckbox,
  clickTarget,
  DOM_HELPERS,
  fillFieldInFrames,
  findElementState,
  locateClickPoint,
  normalizeText,
  pollUntil,
  readFrameTexts,
  resolveUploadFiles,
  uploadFiles,
  type PluginLog,
  type PluginProgress,
} from "./plugin-engine.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface PluginRuntimeHooks {
  revealWindow?: (title: string) => void;
  restoreWindow?: () => void;
}

export type PluginV2Result =
  | { status: "success"; message: string }
  | { status: "manual_required"; message: string };

export type TemplateContext = {
  draft: Record<string, unknown>;
  vars: Record<string, unknown>;
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatTopics(topics: string[]): string {
  return (topics ?? [])
    .map((topic) => String(topic ?? "").trim())
    .filter(Boolean)
    .map((topic) => (topic.startsWith("#") ? topic : "#" + topic))
    .join(" ");
}

function scheduledParts(iso?: string): { date: string; time: string } {
  if (!iso) return { date: "", time: "" };
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return { date: "", time: "" };
  return {
    date: `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`,
    time: `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`,
  };
}

function buildDraftContext(draft: PublishDraft): Record<string, unknown> {
  const mediaPaths = (draft.mediaPaths ?? []).filter(Boolean);
  const scheduled = scheduledParts(draft.scheduledAt);
  return {
    id: draft.id ?? "",
    type: draft.type ?? "",
    title: draft.title ?? "",
    description: draft.description ?? "",
    topics: [...(draft.topics ?? [])],
    topicsText: formatTopics(draft.topics ?? []),
    mediaPaths: [...mediaPaths],
    videoPath: mediaPaths[0] ?? "",
    imagePaths: draft.type === "image_text" ? [...mediaPaths] : [],
    coverPath: draft.coverPath ?? "",
    accountIds: [...(draft.accountIds ?? [])],
    declareOriginal: draft.declareOriginal === true,
    scheduledAt: draft.scheduledAt ?? "",
    scheduledDate: scheduled.date,
    scheduledTime: scheduled.time,
  };
}

export function buildTemplateContext(
  draft: PublishDraft,
  vars: Record<string, unknown> = {},
): TemplateContext {
  return { draft: buildDraftContext(draft), vars: { ...vars } };
}

export function resolveContextPath(
  context: TemplateContext,
  path: string,
): unknown {
  const segments = path.split(".");
  if (!segments.length) return undefined;
  const root = segments[0] === "draft" ? context.draft : segments[0] === "vars" ? context.vars : undefined;
  if (!root) return undefined;
  let current: unknown = root;
  for (const segment of segments.slice(1)) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (Array.isArray(value))
    return value.map((item) => stringifyTemplateValue(item)).join(", ");
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function renderTemplateV2(
  template: string,
  context: TemplateContext,
): string {
  return String(template ?? "").replace(
    /\{\{\s*([^{}]+?)\s*\}\}/g,
    (match, rawPath: string) => {
      const ref = rawPath.trim();
      if (ref.startsWith("draft.") || ref.startsWith("vars.")) {
        return stringifyTemplateValue(resolveContextPath(context, ref));
      }
      if (ref === "title" || ref === "description")
        return stringifyTemplateValue(context.draft[ref]);
      if (ref === "topics")
        return stringifyTemplateValue(context.draft.topicsText);
      return match;
    },
  );
}

function isTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function contextEquals(value: unknown, literal: PluginLiteral): boolean {
  if (literal === null) return value === null || value === undefined;
  if (typeof literal === "string") {
    if (value === null || value === undefined) return literal === "";
    return String(value) === literal;
  }
  return value === literal;
}

export interface ConditionEnv {
  context: TemplateContext;
  url: string;
  getText: () => Promise<string>;
  exists: (options: {
    selector?: string;
    text?: string;
    visible?: boolean;
  }) => Promise<boolean>;
}

export async function evaluateCondition(
  condition: PluginCondition,
  env: ConditionEnv,
): Promise<boolean> {
  if ("all" in condition) {
    for (const item of condition.all) {
      if (!(await evaluateCondition(item, env))) return false;
    }
    return true;
  }
  if ("any" in condition) {
    for (const item of condition.any) {
      if (await evaluateCondition(item, env)) return true;
    }
    return false;
  }
  if ("not" in condition) return !(await evaluateCondition(condition.not, env));
  if ("truthy" in condition)
    return isTruthy(resolveContextPath(env.context, condition.truthy));
  if ("eq" in condition) {
    const [path, literal] = condition.eq;
    return contextEquals(resolveContextPath(env.context, path), literal);
  }
  if ("ne" in condition) {
    const [path, literal] = condition.ne;
    return !contextEquals(resolveContextPath(env.context, path), literal);
  }
  if ("exists" in condition) return env.exists(condition.exists);
  if ("text" in condition) {
    const text = await env.getText();
    if (condition.text.includes && !text.includes(condition.text.includes))
      return false;
    if (condition.text.excludes && text.includes(condition.text.excludes))
      return false;
    return true;
  }
  if ("url" in condition) {
    try {
      return new RegExp(condition.url.matches).test(env.url);
    } catch {
      return false;
    }
  }
  return false;
}

export interface ResponseMatchCriteria {
  urlPattern: string;
  method?: string;
  status?: number | number[];
  bodyIncludes?: string;
  bodyMatches?: string;
}

export interface TrackedResponse {
  requestId: string;
  url: string;
  method: string;
  status: number;
  body: string;
  bodyLoaded: boolean;
  completed: boolean;
  failed: boolean;
}

export function responseMatches(
  record: TrackedResponse,
  criteria: ResponseMatchCriteria,
): boolean {
  let pattern: RegExp;
  try {
    pattern = new RegExp(criteria.urlPattern);
  } catch {
    return false;
  }
  if (!pattern.test(record.url)) return false;
  if (
    criteria.method &&
    record.method.toUpperCase() !== criteria.method.toUpperCase()
  )
    return false;
  if (criteria.status !== undefined) {
    const list = Array.isArray(criteria.status)
      ? criteria.status
      : [criteria.status];
    if (!list.includes(record.status)) return false;
  }
  if (criteria.bodyIncludes || criteria.bodyMatches) {
    if (!record.bodyLoaded) return false;
    if (criteria.bodyIncludes && !record.body.includes(criteria.bodyIncludes))
      return false;
    if (criteria.bodyMatches) {
      try {
        if (!new RegExp(criteria.bodyMatches).test(record.body)) return false;
      } catch {
        return false;
      }
    }
  }
  return true;
}

class NetworkTracker {
  readonly responses: TrackedResponse[] = [];
  error?: string;
  private started = false;
  private handler?: (
    event: unknown,
    method: string,
    params: Record<string, unknown>,
  ) => void;
  private readonly byRequestId = new Map<string, TrackedResponse>();
  private readonly pending = new Map<
    string,
    { url: string; method: string }
  >();

  private readonly wc: WebContents;

  constructor(wc: WebContents) {
    this.wc = wc;
  }

  async start(): Promise<void> {
    try {
      if (!this.wc.debugger.isAttached()) this.wc.debugger.attach("1.3");
      this.handler = (_event, method, params) => {
        void this.handle(method, params);
      };
      this.wc.debugger.on("message", this.handler as never);
      await cdpCommand(this.wc, "Network.enable");
      this.started = true;
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      this.stop();
    }
  }

  stop(): void {
    if (this.handler) {
      try {
        this.wc.debugger.removeListener("message", this.handler as never);
      } catch {
        // 窗口销毁后移除监听可能失败，忽略
      }
      this.handler = undefined;
    }
    if (this.started) {
      this.started = false;
      void cdpCommand(this.wc, "Network.disable", {}, 1500).catch(
        () => undefined,
      );
    }
  }

  ensureAvailable(): void {
    if (!this.started)
      throw new Error("网络响应监听不可用：" + (this.error ?? "未知原因"));
  }

  private async handle(
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (!params || typeof params !== "object") return;
    const requestId = String(params.requestId ?? "");
    if (!requestId) return;
    if (method === "Network.requestWillBeSent") {
      const request = (params.request ?? {}) as Record<string, unknown>;
      this.pending.set(requestId, {
        url: String(request.url ?? ""),
        method: String(request.method ?? "GET").toUpperCase(),
      });
      return;
    }
    if (method === "Network.responseReceived") {
      const response = (params.response ?? {}) as Record<string, unknown>;
      const pending = this.pending.get(requestId);
      const record: TrackedResponse = {
        requestId,
        url: String(response.url ?? pending?.url ?? ""),
        method: pending?.method ?? "GET",
        status: Number(response.status ?? 0),
        body: "",
        bodyLoaded: false,
        completed: false,
        failed: false,
      };
      this.byRequestId.set(requestId, record);
      this.responses.push(record);
      return;
    }
    if (method === "Network.loadingFinished") {
      const record = this.byRequestId.get(requestId);
      if (!record) return;
      record.completed = true;
      if (!record.failed) await this.fetchBody(record);
      return;
    }
    if (method === "Network.loadingFailed") {
      const record = this.byRequestId.get(requestId);
      if (!record) return;
      record.completed = true;
      record.failed = true;
      record.bodyLoaded = true;
    }
  }

  private async fetchBody(record: TrackedResponse): Promise<void> {
    try {
      const result = await cdpCommand(
        this.wc,
        "Network.getResponseBody",
        { requestId: record.requestId },
        5000,
      );
      if (result && typeof result.body === "string") {
        record.body = result.base64Encoded
          ? Buffer.from(result.body, "base64").toString("utf8")
          : result.body;
      }
    } catch {
      // 204/重定向/响应体被回收时可能取不到正文
    } finally {
      record.bodyLoaded = true;
    }
  }

  find(
    criteria: ResponseMatchCriteria,
    used: Set<TrackedResponse>,
  ): TrackedResponse | undefined {
    if (!this.started) return undefined;
    for (const record of this.responses) {
      if (used.has(record)) continue;
      if (responseMatches(record, criteria)) return record;
    }
    return undefined;
  }

  async waitBody(record: TrackedResponse, timeoutMs: number): Promise<void> {
    const start = Date.now();
    while (!record.bodyLoaded && Date.now() - start < timeoutMs) await sleep(100);
  }
}

class PluginV2Runtime {
  readonly vars: Record<string, unknown> = {};
  readonly draftContext: Record<string, unknown>;
  readonly network: NetworkTracker;
  readonly usedResponses = new Set<TrackedResponse>();
  revealed = false;
  private lastPhaseKey = "";
  private lastPhaseStatus: TaskStatus = "publishing";
  private lastPhaseMessage: string;

  readonly wc: WebContents;
  readonly plugin: PlatformPluginConfig;
  readonly manifest: PluginManifestV2;
  readonly draft: PublishDraft;
  readonly progress: PluginProgress;
  readonly log: PluginLog;
  readonly hooks: PluginRuntimeHooks;

  constructor(
    wc: WebContents,
    plugin: PlatformPluginConfig,
    manifest: PluginManifestV2,
    draft: PublishDraft,
    progress: PluginProgress,
    log: PluginLog,
    hooks: PluginRuntimeHooks,
  ) {
    this.wc = wc;
    this.plugin = plugin;
    this.manifest = manifest;
    this.draft = draft;
    this.progress = progress;
    this.log = log;
    this.hooks = hooks;
    this.draftContext = buildDraftContext(draft);
    this.lastPhaseMessage = `正在执行${plugin.name}发布步骤…`;
    this.network = new NetworkTracker(wc);
  }

  templateContext(): TemplateContext {
    return { draft: this.draftContext, vars: this.vars };
  }

  render(template: string): string {
    return renderTemplateV2(template, this.templateContext());
  }

  conditionEnv(): ConditionEnv {
    return {
      context: this.templateContext(),
      url: this.wc.getURL(),
      getText: () => readFrameTexts(this.wc),
      exists: (options) => findElementState(this.wc, options),
    };
  }

  async evaluate(condition: PluginCondition): Promise<boolean> {
    return evaluateCondition(condition, this.conditionEnv());
  }

  async reportPhase(
    key: string,
    status: TaskStatus,
    message: string,
  ): Promise<void> {
    this.lastPhaseKey = key;
    this.lastPhaseStatus = status;
    this.lastPhaseMessage = message;
    await this.progress(status, message);
  }

  async enterPhase(step: PluginStepV2): Promise<void> {
    const phase =
      step.phase ?? (step.action === "upload" ? "upload" : "default");
    switch (phase) {
      case "upload":
        await this.reportPhase(
          "upload",
          "uploading",
          `正在上传文件到${this.plugin.name}…`,
        );
        break;
      case "edit":
        await this.reportPhase(
          "edit",
          "publishing",
          `正在填写${this.plugin.name}发布信息…`,
        );
        break;
      case "options":
        await this.reportPhase(
          "options",
          "publishing",
          `正在设置${this.plugin.name}发布选项…`,
        );
        break;
      case "submit":
        await this.reportPhase(
          "submit",
          "publishing",
          `正在提交发布到${this.plugin.name}…`,
        );
        break;
      case "verify":
        await this.reportPhase(
          "verify",
          "publishing",
          `正在确认${this.plugin.name}发布结果…`,
        );
        break;
      default:
        await this.reportPhase(
          "default",
          "publishing",
          `正在执行${this.plugin.name}发布步骤…`,
        );
    }
  }

  async checkGates(): Promise<void> {
    const gates = this.manifest.publish.gates;
    if (!gates.length) return;
    for (const gate of gates) {
      let hit = false;
      try {
        hit = await this.evaluate(gate.detect);
      } catch {
        hit = false;
      }
      if (!hit) continue;
      await this.handleGate(gate);
      return;
    }
  }

  private async handleGate(gate: PluginGateV2): Promise<void> {
    await this.log(`plugin-v2-gate-hit ${this.plugin.id} ${gate.id}`);
    this.revealed = true;
    this.hooks.revealWindow?.(
      `需要人工处理：${gate.message}`.slice(0, 100),
    );
    await this.progress("manual_required", gate.message);
    const start = Date.now();
    let resolved = false;
    while (Date.now() - start < gate.maxWaitMs) {
      await sleep(1000);
      const still = await this.evaluate(gate.detect).catch(() => true);
      if (!still) {
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      const still = await this.evaluate(gate.detect).catch(() => true);
      if (still) throw new Error(`需要人工处理：${gate.message}`);
    }
    await this.log(`plugin-v2-gate-resumed ${this.plugin.id} ${gate.id}`);
    this.hooks.restoreWindow?.();
    this.revealed = false;
    await this.reportPhase(
      this.lastPhaseKey || "default",
      this.lastPhaseStatus,
      this.lastPhaseMessage,
    );
  }

  async waitWithGates<T>(
    timeout: number,
    interval: number,
    check: () => Promise<T | undefined>,
  ): Promise<T | undefined> {
    return pollUntil(timeout, interval, async () => {
      await this.checkGates();
      return check();
    });
  }

  async sleepWithGates(ms: number): Promise<void> {
    const start = Date.now();
    await this.checkGates();
    while (Date.now() - start < ms) {
      const chunk = Math.min(500, ms - (Date.now() - start));
      if (chunk > 0) await sleep(chunk);
      await this.checkGates();
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function formatDateTimeForInput(
  value: string,
  inputType: string,
): string {
  const type = (inputType || "").toLowerCase();
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  const timeMatch = /(?:^|[T ])(\d{1,2}):(\d{2})/.exec(raw);
  const fallbackDate = (() => {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return undefined;
    return {
      date: `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`,
      time: `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}`,
    };
  })();
  if (type === "date") {
    if (dateMatch) return `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
    return fallbackDate?.date ?? raw;
  }
  if (type === "time") {
    if (timeMatch)
      return `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}`;
    return fallbackDate?.time ?? raw;
  }
  if (type === "datetime-local") {
    const dm =
      /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})/.exec(raw);
    if (dm) return `${dm[1]}T${dm[2].padStart(2, "0")}:${dm[3]}`;
    if (dateMatch) return `${dateMatch[0]}T00:00`;
    if (fallbackDate) return `${fallbackDate.date}T${fallbackDate.time}`;
    return raw;
  }
  if (type === "month") {
    const match = /^(\d{4})-(\d{2})/.exec(raw);
    return match ? `${match[1]}-${match[2]}` : raw;
  }
  return raw;
}

async function detectDateTimeField(
  runtime: PluginV2Runtime,
  options: { selector?: string; placeholder?: string; label?: string },
): Promise<{ found: boolean; type?: string }> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    placeholder: options.placeholder ?? "",
    label: options.label ?? "",
  });
  const script = `((cfg)=>{${DOM_HELPERS}const isField=(e)=>e&&(e.tagName==='INPUT'||e.tagName==='TEXTAREA')&&mpVisible(e)&&!(e.tagName==='INPUT'&&/file|hidden|checkbox|radio|submit|button/i.test(e.type||''));let el=null;if(cfg.selector){el=mpQuery(document,cfg.selector).find(isField)||null}else if(cfg.placeholder){let re=null;try{re=new RegExp(cfg.placeholder,'i')}catch(_){re=null}const hint=(e)=>(e.getAttribute('placeholder')||e.getAttribute('data-placeholder')||e.getAttribute('aria-label')||'');el=mpAll(document).filter(isField).find(e=>{const h=hint(e);return re?re.test(h):h.includes(cfg.placeholder)})||null}else if(cfg.label){const label=(cfg.label||'').trim();const nodes=mpAll(document).filter(e=>mpVisible(e)&&mpText(e).includes(label)&&e.tagName!=='BODY'&&e.tagName!=='HTML');nodes.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});const anchor=nodes[0];if(anchor){let scope=anchor;for(let i=0;i<5&&scope&&!el;i++){const candidate=mpAll(scope).find(isField);if(candidate){el=candidate;break}scope=scope.parentElement}if(!el){let prev=anchor.previousElementSibling;while(prev&&!el){el=mpAll(prev).find(isField)||null;prev=prev.previousElementSibling}}}}if(!el)return{found:false};return{found:true,type:(el.type||'').toLowerCase()}})(${payload})`;
  for (const frame of allFrames(runtime.wc)) {
    if (frame.isDestroyed?.()) continue;
    const result = (await frame
      .executeJavaScript(script)
      .catch(() => undefined)) as { found?: boolean; type?: string } | undefined;
    if (result?.found)
      return { found: true, type: String(result.type ?? "").toLowerCase() };
  }
  return { found: false };
}

async function setDateTimeValue(
  runtime: PluginV2Runtime,
  step: Extract<PluginStepV2, { action: "setDateTime" }>,
  value: string,
  timeout: number,
): Promise<string> {
  const matched = await runtime.waitWithGates(timeout, 500, async () => {
    const detected = await detectDateTimeField(runtime, {
      selector: step.selector,
      placeholder: step.placeholder,
      label: step.label,
    });
    if (!detected.found) return undefined;
    const formatted = formatDateTimeForInput(value, detected.type ?? "");
    const filled = await fillFieldInFrames(
      runtime.wc,
      {
        selector: step.selector,
        placeholder: step.placeholder,
        label: step.label,
      },
      formatted,
    );
    if (!filled.found) return undefined;
    return { actual: filled.actual, formatted };
  });
  if (!matched) {
    throw new Error(
      `未找到时间输入框（selector=${step.selector ?? ""}${step.placeholder ? " placeholder=" + step.placeholder : ""}${step.label ? " label=" + step.label : ""}）`,
    );
  }
  if (value.trim() && !matched.actual.trim()) {
    throw new Error(
      `日期时间未生效：期望「${matched.formatted}」，实际为空`,
    );
  }
  await sleep(300);
  return matched.actual;
}

export function resolveKeyDefinition(name: string): {
  key: string;
  code: string;
  vk: number;
  text?: string;
} {
  const trimmed = name.trim();
  const lookup: Record<string, { key: string; code: string; vk: number; text?: string }> = {
    enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
    return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
    tab: { key: "Tab", code: "Tab", vk: 9 },
    escape: { key: "Escape", code: "Escape", vk: 27 },
    esc: { key: "Escape", code: "Escape", vk: 27 },
    backspace: { key: "Backspace", code: "Backspace", vk: 8 },
    delete: { key: "Delete", code: "Delete", vk: 46 },
    del: { key: "Delete", code: "Delete", vk: 46 },
    insert: { key: "Insert", code: "Insert", vk: 45 },
    home: { key: "Home", code: "Home", vk: 36 },
    end: { key: "End", code: "End", vk: 35 },
    pageup: { key: "PageUp", code: "PageUp", vk: 33 },
    pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
    arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
    arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
    arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
    arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
    up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
    down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
    left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
    right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
    space: { key: " ", code: "Space", vk: 32, text: " " },
  };
  const found = lookup[trimmed.toLowerCase()];
  if (found) return found;
  if (trimmed.length === 1) {
    const upper = trimmed.toUpperCase();
    const code = /^[A-Za-z]$/.test(trimmed)
      ? `Key${upper}`
      : /^\d$/.test(trimmed)
        ? `Digit${trimmed}`
        : "";
    const vk = trimmed === "+" ? 187 : upper.charCodeAt(0);
    return { key: trimmed, code, vk, text: trimmed };
  }
  throw new Error(`不支持的按键：${name}`);
}

function parseKeyCombo(input: string): {
  keyDef: { key: string; code: string; vk: number; text?: string };
  modifiers: number;
  shift: boolean;
  shortcutModifier: boolean;
} {
  const raw = input.trim();
  const parts = raw === "+" ? ["+"] : raw.split("+").map((part) => part.trim()).filter(Boolean);
  const keyName = parts.pop() || raw;
  let modifiers = 0;
  let shift = false;
  let shortcutModifier = false;
  for (const part of parts) {
    switch (part.toLowerCase()) {
      case "alt":
      case "option":
        modifiers |= 1;
        break;
      case "ctrl":
      case "control":
        modifiers |= 2;
        shortcutModifier = true;
        break;
      case "meta":
      case "cmd":
      case "command":
        modifiers |= 4;
        shortcutModifier = true;
        break;
      case "shift":
        modifiers |= 8;
        shift = true;
        break;
      default:
        throw new Error(`不支持的修饰键：${part}`);
    }
  }
  const base = resolveKeyDefinition(keyName);
  const keyDef = { ...base };
  if (shift && keyDef.text && keyDef.text.length === 1 && /[a-z]/i.test(keyDef.text)) {
    keyDef.text = keyDef.text.toUpperCase();
    keyDef.key = keyDef.key.toUpperCase();
  }
  return { keyDef, modifiers, shift, shortcutModifier };
}

async function pressKey(
  runtime: PluginV2Runtime,
  step: Extract<PluginStepV2, { action: "press" }>,
): Promise<boolean> {
  if (step.selector) {
    const script = `((selector)=>{${DOM_HELPERS}const el=mpQuery(document,selector).find(mpVisible);if(!el)return false;el.scrollIntoView({block:'center'});try{el.focus()}catch(_){return false}return true})(${JSON.stringify(step.selector)})`;
    let focused = false;
    for (const frame of allFrames(runtime.wc)) {
      if (frame.isDestroyed?.()) continue;
      focused = Boolean(await frame.executeJavaScript(script).catch(() => false));
      if (focused) break;
    }
    if (!focused) throw new Error(`按键前未找到元素：${step.selector}`);
  }
  const { keyDef, modifiers, shortcutModifier } = parseKeyCombo(step.key);
  const text =
    keyDef.text !== undefined && !shortcutModifier ? keyDef.text : undefined;
  const base = {
    modifiers,
    key: keyDef.key,
    code: keyDef.code,
    windowsVirtualKeyCode: keyDef.vk,
    nativeVirtualKeyCode: keyDef.vk,
  };
  await cdpCommand(runtime.wc, "Input.dispatchKeyEvent", {
    type: "keyDown",
    ...base,
    ...(text !== undefined ? { text, unmodifiedText: text } : {}),
  });
  await sleep(40);
  await cdpCommand(runtime.wc, "Input.dispatchKeyEvent", {
    type: "keyUp",
    ...base,
  });
  await sleep(200);
  return true;
}

async function hoverTarget(
  runtime: PluginV2Runtime,
  step: Extract<PluginStepV2, { action: "hover" }>,
  timeout: number,
): Promise<string> {
  const point = await runtime.waitWithGates(timeout, 500, async () =>
    (await locateClickPoint(runtime.wc, step)) ?? undefined,
  );
  if (!point)
    throw new Error(`未找到悬停元素：${step.selector ?? step.text ?? ""}`);
  await cdpCommand(runtime.wc, "Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: point.x,
    y: point.y,
  });
  await sleep(300);
  return point.label;
}

async function scrollTarget(
  runtime: PluginV2Runtime,
  step: Extract<PluginStepV2, { action: "scroll" }>,
): Promise<boolean> {
  const payload = JSON.stringify({
    selector: step.selector ?? "",
    text: step.text ?? "",
    direction: step.direction ?? "",
    amount: step.amount ?? 600,
  });
  const script = `((cfg)=>{${DOM_HELPERS}const dir=cfg.direction||'';const amount=cfg.amount||600;const scrollable=(el)=>{let n=el;while(n&&n!==document.body&&n!==document.documentElement){const s=getComputedStyle(n);if(/(auto|scroll)/.test(s.overflowY)&&n.scrollHeight>n.clientHeight)return n;n=n.parentElement}return null};const scrollScope=(scope)=>{if(dir==='top'){if(scope)scope.scrollTo(0,0);else window.scrollTo(0,0);return true}if(dir==='bottom'){if(scope)scope.scrollTo(0,scope.scrollHeight);else window.scrollTo(0,document.documentElement.scrollHeight);return true}if(dir==='up'){if(scope)scope.scrollBy(0,-amount);else window.scrollBy(0,-amount);return true}if(scope)scope.scrollBy(0,amount);else window.scrollBy(0,amount);return true};if(!cfg.selector&&!cfg.text)return scrollScope(null);let target=null;if(cfg.selector){target=mpQuery(document,cfg.selector).find(mpVisible)||null}else{const needle=cfg.text.trim();const nodes=mpAll(document).filter(e=>e!==document.body&&e!==document.documentElement&&mpVisible(e)&&mpText(e).includes(needle));nodes.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});target=nodes[0]||null}if(!target)return false;if(!dir){target.scrollIntoView({block:'center'});return true}const container=scrollable(target);if(container)return scrollScope(container);return scrollScope(null)})(${payload})`;
  for (const frame of allFrames(runtime.wc)) {
    if (frame.isDestroyed?.()) continue;
    const done = Boolean(
      await frame.executeJavaScript(script).catch(() => false),
    );
    if (done) break;
  }
  await sleep(300);
  return true;
}

async function dropFiles(
  runtime: PluginV2Runtime,
  options: { selector?: string; nearText?: string },
  files: string[],
  timeout: number,
): Promise<boolean> {
  let point: { x: number; y: number } | undefined;
  if (options.selector || options.nearText) {
    point = await runtime.waitWithGates(timeout, 500, async () => {
      const found = await locateClickPoint(runtime.wc, {
        selector: options.selector,
        text: options.nearText,
      });
      return found ? { x: found.x, y: found.y } : undefined;
    });
    if (!point) {
      await runtime.log(
        `plugin-v2-drop-target-not-found selector=${options.selector ?? ""} nearText=${options.nearText ?? ""}`,
      );
      return false;
    }
  } else {
    const center = (await runtime.wc
      .executeJavaScript(
        "({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) })",
      )
      .catch(() => undefined)) as { x: number; y: number } | undefined;
    point = center ?? { x: 400, y: 300 };
  }
  const data = {
    items: [],
    files,
    dragOperationsMask: 1,
  };
  try {
    await cdpCommand(runtime.wc, "Input.dispatchDragEvent", {
      type: "dragEnter",
      x: point.x,
      y: point.y,
      data,
    });
    await sleep(100);
    await cdpCommand(runtime.wc, "Input.dispatchDragEvent", {
      type: "dragOver",
      x: point.x,
      y: point.y,
      data,
    });
    await sleep(200);
    await cdpCommand(runtime.wc, "Input.dispatchDragEvent", {
      type: "drop",
      x: point.x,
      y: point.y,
      data,
    });
    await runtime.log(`plugin-v2-drop-ok files=${files.length}`);
    return true;
  } catch (error) {
    await runtime.log("plugin-v2-drop-error " + errorMessage(error));
    return false;
  }
}

async function executeV2Step(
  step: PluginStepV2,
  runtime: PluginV2Runtime,
): Promise<unknown> {
  const timeouts = runtime.manifest.publish.timeouts;
  const defaultTimeout = timeouts.default ?? 15000;
  const uploadTimeout = timeouts.upload ?? 60000;
  switch (step.action) {
    case "waitFor": {
      const timeout = step.timeoutMs ?? defaultTimeout;
      const found = await runtime.waitWithGates(timeout, 500, async () =>
        (await findElementState(runtime.wc, {
          selector: step.selector,
          text: step.text,
          exact: step.exact,
        }))
          ? true
          : undefined,
      );
      if (!found)
        throw new Error(
          `等待页面元素超时：${step.selector ?? step.text ?? ""}`,
        );
      return true;
    }
    case "wait": {
      await runtime.sleepWithGates(step.ms);
      return true;
    }
    case "waitUrl": {
      const timeout = step.timeoutMs ?? defaultTimeout;
      const pattern = new RegExp(step.pattern);
      const matched = await runtime.waitWithGates(timeout, 500, async () =>
        pattern.test(runtime.wc.getURL()) ? runtime.wc.getURL() : undefined,
      );
      if (!matched)
        throw new Error(
          `等待页面跳转超时（${step.pattern}），当前地址：${runtime.wc.getURL()}`,
        );
      return matched;
    }
    case "waitForResponse": {
      runtime.network.ensureAvailable();
      const timeout = step.timeoutMs ?? defaultTimeout;
      const record = await runtime.waitWithGates(timeout, 250, async () =>
        runtime.network.find(
          {
            urlPattern: step.urlPattern,
            method: step.method,
            status: step.status,
            bodyIncludes: step.bodyIncludes,
          },
          runtime.usedResponses,
        ),
      );
      if (!record)
        throw new Error(
          `等待网络响应超时（urlPattern=${step.urlPattern}${step.method ? " method=" + step.method : ""}）`,
        );
      runtime.usedResponses.add(record);
      if (step.saveAs) await runtime.network.waitBody(record, 1500);
      return record.body;
    }
    case "goto": {
      const url = runtime.render(step.url);
      await runtime.wc.loadURL(url).catch((error) => {
        if (!/ERR_ABORTED/.test(String(error))) throw error;
      });
      await runtime.sleepWithGates(800);
      return url;
    }
    case "upload": {
      const resolved = await resolveUploadFiles(runtime.draft, step.file);
      if (resolved.error || !resolved.files)
        throw new Error(resolved.error || "没有可上传的文件");
      const timeout = step.timeoutMs ?? uploadTimeout;
      const accept =
        step.accept ??
        (step.file === "cover" || step.file === "images" ? "image" : "video");
      const strategy = step.strategy ?? "auto";
      let uploaded = false;
      if (strategy === "input" || strategy === "auto") {
        uploaded = await uploadFiles(
          runtime.wc,
          {
            selector: step.selector,
            nearText: step.nearText,
            accept,
          },
          resolved.files,
          timeout,
          runtime.log,
          async () => {
            await runtime.checkGates();
          },
        );
      }
      if (!uploaded && (strategy === "drop" || strategy === "auto")) {
        uploaded = await dropFiles(
          runtime,
          { selector: step.selector, nearText: step.nearText },
          resolved.files,
          timeout,
        );
      }
      if (!uploaded) {
        throw new Error(
          `未找到文件上传控件（strategy=${strategy} selector=${step.selector ?? ""}${step.nearText ? " nearText=" + step.nearText : ""}）`,
        );
      }
      await runtime.sleepWithGates(1000);
      return true;
    }
    case "fill": {
      const value = runtime.render(step.value);
      const timeout = step.timeoutMs ?? defaultTimeout;
      const matched = await runtime.waitWithGates(timeout, 600, async () => {
        const result = await fillFieldInFrames(
          runtime.wc,
          {
            selector: step.selector,
            placeholder: step.placeholder,
            label: step.label,
            target: step.target,
          },
          value,
        );
        return result.found ? result : undefined;
      });
      if (!matched)
        throw new Error(
          `未找到输入框（selector=${step.selector ?? ""}${step.placeholder ? " placeholder=" + step.placeholder : ""}${step.label ? " label=" + step.label : ""}）`,
        );
      if (step.verify !== false) {
        const clean = (text: string) =>
          text.replace(/[\u200b\ufeff]/g, "").trim();
        if (clean(matched.actual) !== clean(value))
          throw new Error(
            `输入未生效：期望「${value}」，实际「${matched.actual.slice(0, 60)}」`,
          );
      }
      return matched.actual;
    }
    case "click": {
      const timeout = step.timeoutMs ?? defaultTimeout;
      const clicked = await runtime.waitWithGates(timeout, 500, async () => {
        const result = await clickTarget(runtime.wc, {
          selector: step.selector,
          text: step.text,
          exact: step.exact,
          within: step.within,
        });
        return result.clicked ? result : undefined;
      });
      if (!clicked)
        throw new Error(
          `未找到可点击元素：${step.selector ?? step.text ?? ""}`,
        );
      await runtime.log(
        `plugin-v2-click ${runtime.plugin.id} label=${String(clicked.label ?? "").slice(0, 40)}`,
      );
      await runtime.sleepWithGates(step.waitAfterMs ?? 800);
      return clicked.label ?? true;
    }
    case "check": {
      const timeout = step.timeoutMs ?? defaultTimeout;
      const checked = await runtime.waitWithGates(timeout, 500, async () =>
        (await clickCheckbox(runtime.wc, {
          selector: step.selector,
          text: step.text,
        }))
          ? true
          : undefined,
      );
      if (!checked)
        throw new Error(
          `未找到勾选项：${step.selector ?? step.text ?? ""}`,
        );
      return true;
    }
    case "press": {
      return pressKey(runtime, step);
    }
    case "hover": {
      const timeout = step.timeoutMs ?? defaultTimeout;
      return hoverTarget(runtime, step, timeout);
    }
    case "scroll": {
      return scrollTarget(runtime, step);
    }
    case "assertText": {
      const text = runtime.render(step.text);
      const timeout = step.timeoutMs ?? defaultTimeout;
      const found = await runtime.waitWithGates(timeout, 600, async () => {
        const body = await readFrameTexts(runtime.wc);
        return body.includes(text) ? true : undefined;
      });
      if (!found)
        throw new Error(
          `页面未出现预期内容：「${text}」，当前地址：${runtime.wc.getURL()}`,
        );
      return true;
    }
    case "setDateTime": {
      const value = runtime.render(step.value);
      const timeout = step.timeoutMs ?? defaultTimeout;
      return setDateTimeValue(runtime, step, value, timeout);
    }
    case "evaluate": {
      const script = runtime.render(step.script);
      return runtime.wc.executeJavaScript(script);
    }
    default: {
      const unknownStep: never = step;
      throw new Error("未知插件步骤：" + JSON.stringify(unknownStep));
    }
  }
}

async function executeV2Steps(
  steps: PluginStepV2[],
  runtime: PluginV2Runtime,
  options: { verify?: boolean; label?: string } = {},
): Promise<void> {
  const label = options.label ?? "plugin-v2-step";
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    if (step.when) {
      let matched = false;
      try {
        matched = await runtime.evaluate(step.when);
      } catch (error) {
        await runtime.log(
          `${label}-when-error index=${index} ${errorMessage(error)}`,
        );
        matched = false;
      }
      if (!matched) {
        await runtime.log(
          `${label} index=${index} action=${step.action} skipped-by-when`,
        );
        continue;
      }
    }
    if (!options.verify) await runtime.enterPhase(step);
    const retry =
      step.retry && step.phase !== "submit" ? step.retry : undefined;
    const attempts = 1 + (retry?.times ?? 0);
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await runtime.checkGates();
        const value = await executeV2Step(step, runtime);
        if (step.saveAs) runtime.vars[step.saveAs] = value ?? true;
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        await runtime.log(
          `${label}-error index=${index}${step.id ? " id=" + step.id : ""} action=${step.action} attempt=${attempt}/${attempts} ${errorMessage(error)}`,
        );
        if (attempt < attempts) await sleep(retry?.intervalMs ?? 1000);
      }
    }
    if (lastError !== undefined) {
      if (step.optional) {
        await runtime.log(
          `${label} optional-skipped index=${index} action=${step.action}`,
        );
        continue;
      }
      throw lastError;
    }
  }
}

interface ExpectEnv {
  url: string;
  getText: () => Promise<string>;
  render: (template: string) => string;
  responses: TrackedResponse[];
}

async function evaluateExpect(
  expect: PluginExpect,
  env: ExpectEnv,
): Promise<boolean> {
  if ("all" in expect) {
    for (const item of expect.all) {
      if (!(await evaluateExpect(item, env))) return false;
    }
    return true;
  }
  if ("any" in expect) {
    for (const item of expect.any) {
      if (await evaluateExpect(item, env)) return true;
    }
    return false;
  }
  if ("text" in expect) {
    const raw = env.render(expect.text);
    const body = await env.getText();
    const expected = normalizeText(raw);
    if (expected.length >= 1) return normalizeText(body).includes(expected);
    return body.includes(raw);
  }
  if ("url" in expect) {
    try {
      return new RegExp(expect.url).test(env.url);
    } catch {
      return false;
    }
  }
  if ("response" in expect) {
    return env.responses.some((record) =>
      responseMatches(record, expect.response),
    );
  }
  return false;
}

function isLoginUrl(url: string, plugin: PlatformPluginConfig): boolean {
  let pathname = "";
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  const pattern =
    plugin.login?.loggedOutPathPattern ??
    "^/(login|passport|signin|auth)(/|$)";
  try {
    return new RegExp(pattern, "i").test(pathname);
  } catch {
    return false;
  }
}

function verifyRenderContext(
  runtime: PluginV2Runtime,
  titleTrimLength?: number,
): TemplateContext {
  if (!titleTrimLength) return runtime.templateContext();
  return {
    draft: {
      ...runtime.draftContext,
      title: Array.from(String(runtime.draft.title ?? ""))
        .slice(0, titleTrimLength)
        .join(""),
    },
    vars: runtime.vars,
  };
}

async function verifyPublishedV2(
  runtime: PluginV2Runtime,
  verify: PluginVerifyV2,
  defaultTimeout: number,
): Promise<
  | { ok: true; url: string }
  | { ok: false; url: string; reason: "timeout" | "login" }
> {
  const verifyContext = verifyRenderContext(runtime, verify.titleTrimLength);
  const renderVerify = (template: string) =>
    renderTemplateV2(template, verifyContext);
  const trimmedTitle = stringifyTemplateValue(resolveContextPath(verifyContext, "draft.title"));
  const expected = normalizeText(trimmedTitle);
  const timeout = verify.timeoutMs ?? defaultTimeout;
  const interval = verify.intervalMs ?? 5000;
  const start = Date.now();
  let lastUrl = verify.url;
  while (Date.now() - start < timeout) {
    await runtime.wc.loadURL(verify.url).catch((error) => {
      if (!/ERR_ABORTED/.test(String(error))) throw error;
    });
    await sleep(Math.min(interval, 3000));
    lastUrl = runtime.wc.getURL();
    if (isLoginUrl(lastUrl, runtime.plugin)) {
      await runtime.log("plugin-v2-verify-login-required " + lastUrl);
      return { ok: false, url: lastUrl, reason: "login" };
    }
    try {
      await runtime.checkGates();
    } catch (error) {
      await runtime.log(
        "plugin-v2-verify-gate-error " + errorMessage(error),
      );
    }
    if (verify.steps?.length) {
      try {
        await executeV2Steps(verify.steps, runtime, {
          verify: true,
          label: "plugin-v2-verify-step",
        });
      } catch (error) {
        await runtime.log(
          "plugin-v2-verify-steps-error " + errorMessage(error),
        );
      }
    } else if (verify.inputSelector || verify.inputPlaceholder) {
      const filled = await fillFieldInFrames(
        runtime.wc,
        {
          selector: verify.inputSelector,
          placeholder: verify.inputPlaceholder,
        },
        trimmedTitle,
      );
      if (filled.found) {
        await sleep(800);
        if (verify.buttonSelector || verify.buttonText) {
          const clicked = await clickTarget(runtime.wc, {
            selector: verify.buttonSelector,
            text: verify.buttonText,
          });
          if (clicked.clicked) await sleep(2000);
        }
      }
    }
    lastUrl = runtime.wc.getURL();
    if (isLoginUrl(lastUrl, runtime.plugin)) {
      await runtime.log("plugin-v2-verify-login-required " + lastUrl);
      return { ok: false, url: lastUrl, reason: "login" };
    }
    let matched = false;
    if (verify.expect) {
      matched = await evaluateExpect(verify.expect, {
        url: lastUrl,
        getText: () => readFrameTexts(runtime.wc),
        render: renderVerify,
        responses: runtime.network.responses,
      });
    } else {
      const body = normalizeText(await readFrameTexts(runtime.wc));
      matched = expected.length >= 2 && body.includes(expected);
    }
    if (matched) {
      await runtime.log(`plugin-v2-verify-ok ${runtime.plugin.id} ${lastUrl}`);
      return { ok: true, url: lastUrl };
    }
    const remaining = timeout - (Date.now() - start);
    if (remaining > 0) await sleep(Math.min(interval, remaining));
  }
  await runtime.log(`plugin-v2-verify-timeout ${runtime.plugin.id} ${lastUrl}`);
  return { ok: false, url: lastUrl, reason: "timeout" };
}

/**
 * v2 清单运行时：执行分阶段步骤（支持条件/重试/门禁/响应追踪）并按
 * publish.verify 的期望确认发布结果。步骤失败抛错，由调用方截图并返回失败。
 */
export async function runPluginManifestV2(
  wc: WebContents,
  plugin: PlatformPluginConfig,
  manifest: PluginManifestV2,
  draft: PublishDraft,
  progress: PluginProgress,
  log: PluginLog,
  hooks: PluginRuntimeHooks = {},
): Promise<PluginV2Result> {
  const contentTypes = manifest.contentTypes ?? ["video"];
  if (!contentTypes.includes(draft.type))
    return {
      status: "manual_required",
      message: `${plugin.name}插件未声明支持${draft.type === "video" ? "视频" : "图文"}发布`,
    };
  const runtime = new PluginV2Runtime(
    wc,
    plugin,
    manifest,
    draft,
    progress,
    log,
    hooks,
  );
  await runtime.network.start();
  if (runtime.network.error)
    await log("plugin-v2-network-unavailable " + runtime.network.error);
  try {
    await log(
      `plugin-v2-start ${manifest.id} steps=${manifest.publish.steps.length} gates=${manifest.publish.gates.length}`,
    );
    await executeV2Steps(manifest.publish.steps, runtime);
    const verify = manifest.publish.verify;
    if (!verify)
      return {
        status: "manual_required",
        message:
          manifest.name +
          "已执行完插件步骤，但插件未配置 publish.verify.url，无法自动确认发布结果，请到平台后台核对",
      };
    await progress("publishing", `正在${manifest.name}后台确认发布结果…`);
    const verified = await verifyPublishedV2(
      runtime,
      verify,
      manifest.publish.timeouts.verify ?? 180000,
    );
    if (verified.ok)
      return {
        status: "success",
        message: `${manifest.name}作品管理已找到目标标题，发布成功：${verified.url}`,
      };
    if (verified.reason === "login")
      return {
        status: "manual_required",
        message: `${manifest.name}作品管理要求重新登录，无法自动确认发布结果；请到账号管理重新登录后核对`,
      };
    return {
      status: "manual_required",
      message: `${manifest.name}已提交发布，但未在作品管理中找到目标标题（${verified.url}）。请到平台后台核对；如未发布可点重新发布`,
    };
  } finally {
    runtime.network.stop();
    if (runtime.revealed) hooks.restoreWindow?.();
  }
}
