import { app, net } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  PAGE_VERSION_SPECS,
  pageVersionKey,
  type PageVersionMarkerResult,
  type PageVersionObservation,
  type PageVersionReport,
  type PageVersionSpec,
} from "../shared/page-versions";
import {
  buildPageVersionReport,
  createUnavailableObservation,
  evaluatePageHtml,
} from "./page-version-check";
import { writeBrowserLog } from "./platforms/runtime";
import { chromeUserAgent } from "./browser-manager";

const FETCH_TIMEOUT_MS = 20000;
const FETCH_CONCURRENCY = 4;

interface PageVersionState {
  checkedAt?: string;
  observations: Record<string, PageVersionObservation>;
}

const stateFile = () =>
  path.join(app.getPath("userData"), "page-versions.json");

const statuses = new Set(["aligned", "changed", "unavailable"]);

function sanitizeMarkers(value: unknown): PageVersionMarkerResult[] {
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

function sanitizeState(raw: unknown): PageVersionState {
  const state: PageVersionState = { observations: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return state;
  const data = raw as Record<string, unknown>;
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
    const markers = sanitizeMarkers(item.markers);
    if (!markers.length) continue;
    state.observations[key] = {
      key,
      status: status as PageVersionObservation["status"],
      pageTitle:
        typeof item.pageTitle === "string" ? item.pageTitle : undefined,
      markers,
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
    await fs.writeFile(file, JSON.stringify(state, null, 2), "utf8");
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

export async function getPageVersionReport(): Promise<PageVersionReport> {
  const state = await loadState();
  return buildPageVersionReport(
    PAGE_VERSION_SPECS,
    state.observations,
    state.checkedAt,
  );
}

let inflight: Promise<PageVersionReport> | undefined;

async function observePage(
  spec: PageVersionSpec,
): Promise<PageVersionObservation> {
  const html = await fetchPageHtml(spec.url);
  return evaluatePageHtml(spec, html, new Date().toISOString());
}

export function checkPageVersions(): Promise<PageVersionReport> {
  if (!inflight) {
    inflight = runPageVersionCheck().finally(() => {
      inflight = undefined;
    });
  }
  return inflight;
}

async function runPageVersionCheck(): Promise<PageVersionReport> {
  const state = await loadState();
  const startedAt = Date.now();
  await writeBrowserLog(
    `page-version-check start pages=${PAGE_VERSION_SPECS.length}`,
  );
  const results: Array<PageVersionObservation | undefined> = new Array(
    PAGE_VERSION_SPECS.length,
  );
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const index = cursor++;
      const spec: PageVersionSpec | undefined = PAGE_VERSION_SPECS[index];
      if (!spec) return;
      try {
        try {
          results[index] = await observePage(spec);
        } catch {
          // 海外站等页面偶发超时，重试一次仍失败才记为本次检测失败
          results[index] = await observePage(spec);
        }
      } catch (error) {
        results[index] = createUnavailableObservation(
          spec,
          error instanceof Error ? error.message : String(error),
          new Date().toISOString(),
        );
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(FETCH_CONCURRENCY, PAGE_VERSION_SPECS.length) },
      () => worker(),
    ),
  );
  const checkedAt = new Date().toISOString();
  for (let index = 0; index < PAGE_VERSION_SPECS.length; index++) {
    const spec = PAGE_VERSION_SPECS[index];
    const observation = results[index];
    if (!spec || !observation) continue;
    const key = pageVersionKey(spec.platform, spec.page);
    state.observations[key] = { ...observation, key };
    if (observation.status === "changed")
      await writeBrowserLog(
        "page-version-changed " +
          JSON.stringify({
            key,
            platform: spec.platform,
            page: spec.page,
            url: spec.url,
            markers: observation.markers,
            pageTitle: observation.pageTitle,
          }),
      );
    else if (observation.status === "unavailable")
      await writeBrowserLog(
        "page-version-unavailable " +
          JSON.stringify({ key, url: spec.url, error: observation.error }),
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
    `page-version-check done aligned=${aligned} changed=${report.changed.length} unavailable=${unavailable} ms=${Date.now() - startedAt}`,
  );
  return report;
}
