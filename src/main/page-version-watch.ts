import { app, net } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Account } from "../shared/types";
import {
  PAGE_VERSION_SPECS,
  pageVersionKey,
  type PageVersionControlResult,
  type PageVersionObservation,
  type PageVersionReport,
  type PageVersionSpec,
} from "../shared/page-versions";
import {
  buildPageVersionReport,
  createUnavailableObservation,
  evaluateControls,
  evaluatePageDom,
  evaluatePageHtml,
  extractMarkerValuesFromSources,
  resolveControls,
} from "./page-version-check";
import { inspectPageDom } from "./page-version-dom";
import { getKeywords } from "./keywords";
import { writeBrowserLog } from "./platforms/runtime";
import { chromeUserAgent } from "./browser-manager";

const FETCH_TIMEOUT_MS = 20000;
/** 同时最多开 2 个验真窗口，避免抢占发布任务的渲染资源 */
const CHECK_CONCURRENCY = 2;

interface PageVersionState {
  checkedAt?: string;
  observations: Record<string, PageVersionObservation>;
}

/**
 * 验真口径版本号：从"构建号相等"改为"关键元素可定位"后，旧结论不可复用，
 * 读到时直接丢弃，避免升级后先弹一次误报的改版提示。
 */
const STATE_VERSION = 2;

/** 验真需要知道有哪些账号、账号会话以及当前是否正在发布 */
export interface PageVersionSources {
  listAccounts: () => Account[];
  hasActivePublish?: () => boolean;
}

const stateFile = () =>
  path.join(app.getPath("userData"), "page-versions.json");

const statuses = new Set([
  "aligned",
  "suspect",
  "changed",
  "unavailable",
  "unknown",
]);

function sanitizeControls(value: unknown): PageVersionControlResult[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const control = item as Record<string, unknown>;
    if (typeof control.label !== "string") return [];
    return [
      {
        label: control.label,
        required: control.required !== false,
        found: control.found === true,
        evidence:
          typeof control.evidence === "string"
            ? control.evidence.slice(0, 200)
            : undefined,
      },
    ];
  });
}

function sanitizeMarkers(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const marker = item as Record<string, unknown>;
    if (
      typeof marker.label !== "string" ||
      typeof marker.expected !== "string" ||
      typeof marker.observed !== "string"
    )
      return [];
    return [
      {
        label: marker.label,
        expected: marker.expected,
        observed: marker.observed,
      },
    ];
  });
}

function sanitizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function sanitizeState(raw: unknown): PageVersionState {
  const state: PageVersionState = { observations: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return state;
  const data = raw as Record<string, unknown>;
  if (data.version !== STATE_VERSION) return state;
  if (typeof data.checkedAt === "string") state.checkedAt = data.checkedAt;
  const observations = data.observations;
  if (
    !observations ||
    typeof observations !== "object" ||
    Array.isArray(observations)
  )
    return state;
  for (const [key, value] of Object.entries(
    observations as Record<string, unknown>,
  )) {
    if (!value || typeof value !== "object") continue;
    const item = value as Record<string, unknown>;
    const status = String(item.status ?? "");
    if (!statuses.has(status)) continue;
    state.observations[key] = {
      key,
      status: status as PageVersionObservation["status"],
      pageTitle:
        typeof item.pageTitle === "string" ? item.pageTitle : undefined,
      controls: sanitizeControls(item.controls),
      controlsAligned:
        typeof item.controlsAligned === "boolean"
          ? item.controlsAligned
          : undefined,
      missStreak:
        typeof item.missStreak === "number" && item.missStreak > 0
          ? Math.min(Math.round(item.missStreak), 99)
          : 0,
      missingControls: sanitizeStringList(item.missingControls),
      markers: sanitizeMarkers(item.markers),
      buildChanged:
        typeof item.buildChanged === "boolean"
          ? item.buildChanged
          : undefined,
      source:
        item.source === "dom" || item.source === "html"
          ? item.source
          : undefined,
      checkedAt:
        typeof item.checkedAt === "string"
          ? item.checkedAt
          : new Date(0).toISOString(),
      error: typeof item.error === "string" ? item.error : undefined,
    };
  }
  return state;
}

let stateCache: PageVersionState | undefined;
let stateLoading: Promise<PageVersionState> | undefined;

async function loadState(): Promise<PageVersionState> {
  if (stateCache) return stateCache;
  if (!stateLoading) {
    stateLoading = (async () => {
      let raw: unknown;
      try {
        raw = JSON.parse(await fs.readFile(stateFile(), "utf8"));
      } catch {
        raw = undefined;
      }
      stateCache = sanitizeState(raw);
      return stateCache;
    })();
  }
  return stateLoading;
}

async function saveState(state: PageVersionState): Promise<void> {
  try {
    const file = stateFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ version: STATE_VERSION, ...state }, null, 2),
      "utf8",
    );
  } catch (error) {
    await writeBrowserLog(
      "page-version-state-save-failed " + String(error).slice(0, 200),
    );
  }
}

async function fetchPageHtml(url: string): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const request = net.fetch(url, {
    redirect: "follow",
    headers: {
      "User-Agent": chromeUserAgent,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9",
    },
  });
  request.catch(() => undefined);
  try {
    const html = await Promise.race([
      request.then(async (response) => {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.text();
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "请求超时（" + Math.round(FETCH_TIMEOUT_MS / 1000) + " 秒）",
              ),
            ),
          FETCH_TIMEOUT_MS,
        );
      }),
    ]);
    if (!html || !/<(?:!doctype|html|head|body|script)\b/i.test(html))
      throw new Error("返回内容不是网页");
    return html;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 同一平台可有多个账号：优先取最近打开过的已登录账号 */
function pickAccount(
  accounts: Account[],
  platform: string,
): { account?: Account; reason?: string } {
  const owned = accounts.filter((item) => item.platform === platform);
  if (!owned.length) return { reason: "未添加该平台账号" };
  const loggedIn = owned.filter((item) => item.loginStatus === "logged_in");
  if (!loggedIn.length) return { reason: "该平台账号未登录" };
  loggedIn.sort((a, b) =>
    (b.lastOpenedAt ?? b.createdAt).localeCompare(
      a.lastOpenedAt ?? a.createdAt,
    ),
  );
  return { account: loggedIn[0] };
}

export async function getPageVersionReport(): Promise<PageVersionReport> {
  const state = await loadState();
  return buildPageVersionReport(
    PAGE_VERSION_SPECS,
    state.observations,
    state.checkedAt,
  );
}

let sources: PageVersionSources | undefined;

export function configurePageVersionWatch(next: PageVersionSources): void {
  sources = next;
}

let inflight: Promise<PageVersionReport> | undefined;

export function checkPageVersions(): Promise<PageVersionReport> {
  if (!inflight) {
    inflight = runPageVersionCheck().finally(() => {
      inflight = undefined;
    });
  }
  return inflight;
}

/** 单个页面：优先用账号会话渲染后验元素，其次匿名抓取仅更新版号信息 */
async function observePage(
  spec: PageVersionSpec,
  previous: PageVersionObservation | undefined,
  account?: Account,
  skipReason?: string,
): Promise<PageVersionObservation> {
  const checkedAt = new Date().toISOString();
  if (!account) {
    try {
      const html = await fetchPageHtml(spec.url);
      return evaluatePageHtml(
        spec,
        html,
        checkedAt,
        (skipReason ?? "未登录") + "，本次仅更新官方页面版号信息",
        previous,
      );
    } catch (error) {
      return createUnavailableObservation(
        spec,
        (skipReason ?? "未登录") +
          "，且版号抓取失败：" +
          (error instanceof Error ? error.message : String(error)).slice(0, 120),
        checkedAt,
        previous,
      );
    }
  }
  const matchers = resolveControls(spec, (group) =>
    getKeywords(spec.platform, group),
  );
  const inspected = await inspectPageDom({
    accountId: account.id,
    platform: spec.platform,
    url: spec.url,
    controls: matchers,
    log: (message) =>
      writeBrowserLog(
        "page-version-dom " + pageVersionKey(spec.platform, spec.page) + " " + message,
      ),
  });
  if (!inspected.ok) {
    const html = inspected.probe?.html;
    if (html) {
      return evaluatePageHtml(
        spec,
        html,
        checkedAt,
        inspected.reason,
        previous,
      );
    }
    return createUnavailableObservation(
      spec,
      inspected.reason,
      checkedAt,
      previous,
    );
  }
  const probe = inspected.probe;
  // 渲染后 HTML 取不到版号时，再抓一次静态 HTML 兜底（SPA 会删掉入口脚本）
  const fallbackHtml = extractMarkerValuesFromSources(
    [probe.html],
    spec.markers,
  ).some((marker) => !marker.observed)
    ? await fetchPageHtml(spec.url).catch(() => "")
    : "";
  return evaluatePageDom(
    spec,
    {
      html: probe.html,
      pageTitle: probe.title,
      controls: evaluateControls(matchers, probe.controls),
      missStreak:
        previous?.status === "suspect" || previous?.status === "changed"
          ? (previous.missStreak ?? 0)
          : 0,
      checkedAt,
    },
    fallbackHtml,
  );
}

async function runPageVersionCheck(): Promise<PageVersionReport> {
  const state = await loadState();
  if (sources?.hasActivePublish?.()) {
    await writeBrowserLog("page-version-check skipped reason=publishing");
    return buildPageVersionReport(
      PAGE_VERSION_SPECS,
      state.observations,
      state.checkedAt,
    );
  }
  const accounts = sources?.listAccounts() ?? [];
  if (!sources) {
    await writeBrowserLog(
      "page-version-check without-accounts-source mode=html-only",
    );
  }
  // 自测环境变量：只验指定平台，避免一次开十几个离屏窗口
  const only = (process.env.MULTIPUBLISH_PAGE_VERSION_ONLY ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const specs = only.length
    ? PAGE_VERSION_SPECS.filter((spec) => only.includes(spec.platform))
    : PAGE_VERSION_SPECS;
  const startedAt = Date.now();
  await writeBrowserLog(
    `page-version-check start pages=${specs.length} accounts=${accounts.length}`,
  );
  const results: Array<PageVersionObservation | undefined> = new Array(
    specs.length,
  );
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      const spec: PageVersionSpec | undefined = specs[index];
      if (!spec) return;
      const key = pageVersionKey(spec.platform, spec.page);
      const previous = state.observations[key];
      const picked = pickAccount(accounts, spec.platform);
      try {
        results[index] = await observePage(
          spec,
          previous,
          picked.account,
          picked.reason,
        );
      } catch (error) {
        results[index] = createUnavailableObservation(
          spec,
          error instanceof Error ? error.message : String(error),
          new Date().toISOString(),
          previous,
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CHECK_CONCURRENCY, specs.length) }, () =>
      worker(),
    ),
  );
  const checkedAt = new Date().toISOString();
  for (let index = 0; index < specs.length; index++) {
    const spec = specs[index];
    const observation = results[index];
    if (!spec || !observation) continue;
    const key = pageVersionKey(spec.platform, spec.page);
    state.observations[key] = { ...observation, key };
    if (observation.status === "changed" || observation.status === "suspect")
      await writeBrowserLog(
        "page-version-" + observation.status + " " + JSON.stringify({
          key,
          platform: spec.platform,
          page: spec.page,
          pageTitle: observation.pageTitle,
          missStreak: observation.missStreak,
          missing: observation.missingControls,
          controls: observation.controls,
        }),
      );
    else if (observation.status === "unavailable")
      await writeBrowserLog(
        "page-version-unavailable " +
          JSON.stringify({ key, error: observation.error }),
      );
    else if (observation.buildChanged)
      await writeBrowserLog(
        "page-version-build-changed " +
          JSON.stringify({
            key,
            markers: observation.markers,
          }),
      );
  }
  state.checkedAt = checkedAt;
  await saveState(state);
  const report = buildPageVersionReport(
    PAGE_VERSION_SPECS,
    state.observations,
    checkedAt,
  );
  const aligned = report.items.filter(
    (item) => item.observation?.status === "aligned",
  ).length;
  const unavailable = report.items.filter(
    (item) => item.observation?.status === "unavailable",
  ).length;
  await writeBrowserLog(
    `page-version-check done aligned=${aligned} changed=${report.changed.length} suspect=${report.suspect.length} unavailable=${unavailable} ms=${Date.now() - startedAt}`,
  );
  return report;
}
