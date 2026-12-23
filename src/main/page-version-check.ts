import {
  pageVersionKey,
  type PageVersionItem,
  type PageVersionMarker,
  type PageVersionMarkerResult,
  type PageVersionObservation,
  type PageVersionReport,
  type PageVersionSpec,
} from "../shared/page-versions.ts";

const TITLE_PATTERN = /<title[^>]*>([^<]*)<\/title>/i;

export function extractPageTitle(html: string): string | undefined {
  const match = html.match(TITLE_PATTERN);
  const title = match?.[1].trim();
  return title ? title.slice(0, 120) : undefined;
}

export function extractMarkerValues(
  html: string,
  markers: PageVersionMarker[],
): PageVersionMarkerResult[] {
  return markers.map((marker) => {
    let observed = "";
    try {
      const match = html.match(new RegExp(marker.pattern));
      observed = (match?.[1] ?? "").trim();
    } catch {
      observed = "";
    }
    return {
      label: marker.label,
      expected: marker.expected,
      observed,
    };
  });
}

export function evaluatePageHtml(
  spec: PageVersionSpec,
  html: string,
  checkedAt: string,
): PageVersionObservation {
  const markers = extractMarkerValues(html, spec.markers);
  const aligned =
    markers.length > 0 &&
    markers.every(
      (marker) => marker.observed !== "" && marker.observed === marker.expected,
    );
  return {
    key: pageVersionKey(spec.platform, spec.page),
    status: aligned ? "aligned" : "changed",
    pageTitle: extractPageTitle(html),
    markers,
    checkedAt,
  };
}

export function createUnavailableObservation(
  spec: PageVersionSpec,
  error: string,
  checkedAt: string,
): PageVersionObservation {
  return {
    key: pageVersionKey(spec.platform, spec.page),
    status: "unavailable",
    markers: spec.markers.map((marker) => ({
      label: marker.label,
      expected: marker.expected,
      observed: "",
    })),
    checkedAt,
    error,
  };
}

export function buildPageVersionReport(
  specs: PageVersionSpec[],
  observations: Record<string, PageVersionObservation | undefined>,
  checkedAt?: string,
): PageVersionReport {
  const items: PageVersionItem[] = specs.map((spec) => {
    const key = pageVersionKey(spec.platform, spec.page);
    const observation = observations[key];
    return {
      key,
      spec,
      observation: observation ? { ...observation, key } : undefined,
    };
  });
  const changed = items.filter(
    (item) => item.observation?.status === "changed",
  );
  return { items, checkedAt, changed };
}
