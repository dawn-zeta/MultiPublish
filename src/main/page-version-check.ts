import {
  pageVersionKey,
  type PageVersionControl,
  type PageVersionControlResult,
  type PageVersionItem,
  type PageVersionMarkerResult,
  type PageVersionObservation,
  type PageVersionReport,
  type PageVersionSpec,
} from "../shared/page-versions.ts";

const TITLE_PATTERN = /<title[^>]*>([^<]*)<\/title>/i;
/** 回传给主进程的渲染后 HTML 上限，足够覆盖 head 与入口脚本 */
const DOM_HTML_LIMIT = 1_500_000;
/** 连续缺失次数达到该值才升级为改版，避免网络/渲染抖动误报 */
export const PAGE_VERSION_CONFIRM_STREAK = 2;

export function extractPageTitle(html: string): string | undefined {
  const match = html.match(TITLE_PATTERN);
  const title = match?.[1].trim();
  return title ? title.slice(0, 120) : undefined;
}

export function extractMarkerValues(
  html: string,
  markers: PageVersionSpec["markers"],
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

/** 取值优先取第一个非空来源（渲染后 DOM 优先，其次静态 HTML） */
export function extractMarkerValuesFromSources(
  sources: string[],
  markers: PageVersionSpec["markers"],
): PageVersionMarkerResult[] {
  return markers.map((marker) => {
    let observed = "";
    for (const html of sources) {
      if (!html) continue;
      const results = extractMarkerValues(html, [marker]);
      observed = results[0]?.observed ?? "";
      if (observed) break;
    }
    return { label: marker.label, expected: marker.expected, observed };
  });
}

/** 解析后的控件匹配条件：关键词分组已展开成词表 */
export interface ResolvedControl {
  label: string;
  required: boolean;
  selectors: string[];
  placeholderWords: string[];
  textWords: string[];
}

/** 把控件定义里的关键词分组按平台生效词表展开（插件覆盖后与发布链路一致） */
export function resolveControls(
  spec: PageVersionSpec,
  keywords: (group: string) => string[],
): ResolvedControl[] {
  return spec.controls.map((control: PageVersionControl) => {
    const placeholderWords = [...(control.placeholderWords ?? [])];
    const textWords = [...(control.textWords ?? [])];
    for (const group of control.placeholderGroups ?? [])
      placeholderWords.push(...keywords(group));
    for (const group of control.textGroups ?? []) textWords.push(...keywords(group));
    return {
      label: control.label,
      required: control.required !== false,
      selectors: [...(control.selectors ?? [])],
      placeholderWords: [...new Set(placeholderWords.filter(Boolean))],
      textWords: [...new Set(textWords.filter(Boolean))],
    };
  });
}

/** 在渲染完成的页面里逐个定位关键元素（穿透 shadow root，只认可见元素） */
export function buildDomProbeScript(
  controls: ResolvedControl[],
  loginWords: string[],
): string {
  return (
    "(() => {" +
    "const controls=" +
    JSON.stringify(controls) +
    ";" +
    "const visible=(e)=>{try{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}catch(err){return false}};" +
    "const roots=[document];const nodes=[];" +
    "for(let i=0;i<roots.length;i++){const root=roots[i];for(const el of root.querySelectorAll('*')){nodes.push(el);if(el.shadowRoot)roots.push(el.shadowRoot)}}" +
    "let text=document.body?(document.body.innerText||''):'';" +
    "for(const el of nodes){const sr=el.shadowRoot;if(!sr)continue;text+=' '+(sr.body?(sr.body.innerText||''):(sr.textContent||''));}" +
    "const brief=(e)=>{const cls=typeof e.className==='string'?e.className:'';const ph=e.getAttribute?(e.getAttribute('placeholder')||''):'';const t=(e.textContent||'').trim().slice(0,40);return ((e.tagName||'').toLowerCase())+(cls?'.'+cls.split(/\\s+/).slice(0,3).join('.'):'')+(ph?'['+ph.slice(0,30)+']':'')+(t?' '+t:'')};" +
    "const results=controls.map((c)=>{" +
    "const pick=(pred)=>{let hidden=null;" +
    "for(const n of nodes){let ok=false;try{ok=!!pred(n)}catch(err){}" +
    "if(!ok)continue;if(visible(n))return{el:n,shown:true};if(!hidden)hidden=n;}" +
    "return hidden?{el:hidden,shown:false}:null};" +
    "for(const sel of c.selectors){const m=pick((n)=>n.matches&&n.matches(sel));" +
    "if(m)return{label:c.label,found:true,evidence:('选择器 '+sel+(m.shown?'':'（隐藏控件）')+' → '+brief(m.el)).slice(0,180)};}" +
    "for(const w of c.placeholderWords){const m=pick((n)=>(n.tagName==='INPUT'||n.tagName==='TEXTAREA')&&((n.getAttribute&&n.getAttribute('placeholder'))||'').includes(w));" +
    "if(m)return{label:c.label,found:true,evidence:('占位符含“'+w+(m.shown?'':'（隐藏）')+'” → '+brief(m.el)).slice(0,180)};}" +
    "for(const w of c.textWords){if(text.includes(w))return{label:c.label,found:true,evidence:('页面文案含“'+w+'”').slice(0,180)};}" +
    "return {label:c.label,found:false,evidence:''}});" +
    "return {url:location.href,title:document.title||'',login:" +
    JSON.stringify(loginWords) +
    ".some((w)=>text.includes(w)),controls:results,html:document.documentElement?(document.documentElement.outerHTML||'').slice(0," +
    DOM_HTML_LIMIT +
    "):''}})()"
  );
}

export interface DomProbeResult {
  url: string;
  title: string;
  /** 页面出现登录/扫码文案，通常意味着账号登录态失效 */
  login: boolean;
  controls: Array<{ label: string; found: boolean; evidence?: string }>;
  html: string;
}

/** 把探针结果对齐回控件定义顺序，缺项按未命中处理 */
export function evaluateControls(
  controls: ResolvedControl[],
  probed: DomProbeResult["controls"],
): PageVersionControlResult[] {
  const byLabel = new Map(probed.map((item) => [item.label, item]));
  return controls.map((control) => {
    const hit = byLabel.get(control.label);
    return {
      label: control.label,
      required: control.required,
      found: hit?.found === true,
      evidence: hit?.evidence || undefined,
    };
  });
}

export function missingControlLabels(
  results: PageVersionControlResult[],
): string[] {
  return results
    .filter((item) => item.required && !item.found)
    .map((item) => item.label);
}

/**
 * 元素验真判定：关键元素全部命中才算已对齐；
 * 首次缺失记为待确认（suspect），连续 PAGE_VERSION_CONFIRM_STREAK 次缺失才判定改版。
 */
export function decideControls(
  results: PageVersionControlResult[],
  previousMissStreak: number,
): {
  status: PageVersionObservation["status"];
  controlsAligned: boolean;
  missStreak: number;
  missing: string[];
} {
  const missing = missingControlLabels(results);
  if (!missing.length)
    return {
      status: "aligned",
      controlsAligned: true,
      missStreak: 0,
      missing: [],
    };
  const missStreak = (previousMissStreak || 0) + 1;
  return {
    status: missStreak >= PAGE_VERSION_CONFIRM_STREAK ? "changed" : "suspect",
    controlsAligned: false,
    missStreak,
    missing,
  };
}

export interface DomObservationInput {
  /** 渲染后的页面 HTML（探针取回） */
  html: string;
  pageTitle?: string;
  controls: PageVersionControlResult[];
  missStreak: number;
  checkedAt: string;
}

/** 已登录会话完成元素验真后的观测结果 */
export function evaluatePageDom(
  spec: PageVersionSpec,
  input: DomObservationInput,
  fallbackHtml = "",
): PageVersionObservation {
  const markers = extractMarkerValuesFromSources(
    [input.html, fallbackHtml],
    spec.markers,
  );
  const verdict = decideControls(input.controls, input.missStreak);
  return {
    key: pageVersionKey(spec.platform, spec.page),
    status: verdict.status,
    pageTitle: input.pageTitle || extractPageTitle(input.html || fallbackHtml),
    controls: input.controls,
    controlsAligned: verdict.controlsAligned,
    missStreak: verdict.missStreak,
    missingControls: verdict.missing,
    markers,
    buildChanged: markers.some(
      (marker) => marker.observed && marker.observed !== marker.expected,
    ),
    source: "dom",
    checkedAt: input.checkedAt,
  };
}

/** 仅抓到 HTML（无登录账号或打开失败）：只更新版号信息，不判定改版 */
export function evaluatePageHtml(
  spec: PageVersionSpec,
  html: string,
  checkedAt: string,
  error: string,
  previous?: PageVersionObservation,
): PageVersionObservation {
  const markers = extractMarkerValues(html, spec.markers);
  return {
    key: pageVersionKey(spec.platform, spec.page),
    status: "unavailable",
    pageTitle: extractPageTitle(html),
    controls: previous?.controls ?? [],
    controlsAligned: previous?.controlsAligned,
    missStreak: previous?.missStreak ?? 0,
    missingControls: previous?.missingControls ?? [],
    markers,
    buildChanged: markers.some(
      (marker) => marker.observed && marker.observed !== marker.expected,
    ),
    source: "html",
    checkedAt,
    error,
  };
}

export function createUnavailableObservation(
  spec: PageVersionSpec,
  error: string,
  checkedAt: string,
  previous?: PageVersionObservation,
): PageVersionObservation {
  if (previous && (previous.source === "dom" || previous.markers.length)) {
    return {
      ...previous,
      key: pageVersionKey(spec.platform, spec.page),
      status: "unavailable",
      checkedAt,
      error,
    };
  }
  return {
    key: pageVersionKey(spec.platform, spec.page),
    status: "unavailable",
    controls: [],
    missStreak: 0,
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
  const suspect = items.filter(
    (item) => item.observation?.status === "suspect",
  );
  return { items, checkedAt, changed, suspect };
}
