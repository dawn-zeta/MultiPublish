import { BrowserWindow, session } from "electron";
import { chromeUserAgent } from "./browser-manager";
import { buildDomProbeScript, type DomProbeResult, type ResolvedControl } from "./page-version-check";
import { getKeywords } from "./keywords";

/** 单页元素验真：等待渲染 + 轮询定位关键元素的总时限 */
const INSPECT_TIMEOUT_MS = 75_000;
/** 轮询间隔：SPA 首屏元素通常分几批挂载 */
const PROBE_INTERVAL_MS = 2000;
/** 连续两次命中登录拦截即认为登录态失效，不再空等 */
const LOGIN_CONFIRM_POLLS = 2;

const LOGIN_URL_PATTERN =
  /(\/login\b)|(\/auth\b)|(passport\.)|(userAuth)|(\/signin\b)/i;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 用账号自身的会话（persist:account-*）离屏打开页面，等真实渲染完成后
 * 定位自动化依赖的关键元素。窗口保持离屏 + 近乎透明，与发布窗口一致，
 * 不会抢前台，也不会影响用户正在看的账号视图。
 */
export async function inspectPageDom(options: {
  accountId: string;
  platform: string;
  url: string;
  controls: ResolvedControl[];
  log?: (message: string) => Promise<void> | void;
}): Promise<
  { ok: true; probe: DomProbeResult } | { ok: false; reason: string; probe?: DomProbeResult }
> {
  const win = new BrowserWindow({
    show: false,
    skipTaskbar: true,
    autoHideMenuBar: true,
    title: "MultiPublish",
    x: -10000,
    y: -10000,
    width: 1280,
    height: 900,
    webPreferences: {
      session: session.fromPartition("persist:account-" + options.accountId),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.setOpacity(0.01);
  // 完全隐藏的窗口会被 Chromium 降帧甚至停掉渲染，保持"已显示但离屏"。
  win.showInactive();
  win.webContents.setUserAgent(chromeUserAgent);
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(({ url }) => {
    void options.log?.(
      "page-version-window-open url=" + url.slice(0, 160),
    );
    return { action: "deny" };
  });
  try {
    let loaded = false;
    for (let attempt = 1; attempt <= 2 && !loaded; attempt++) {
      const error = await win.webContents
        .loadURL(options.url)
        .catch((loadError: unknown) => String(loadError));
      if (!error || /ERR_ABORTED/.test(error)) loaded = true;
      else if (attempt === 1) await sleep(2000);
      else
        return {
          ok: false,
          reason: "页面打开失败：" + error.slice(0, 120),
        };
    }
    // SPA 首屏之后再等关键元素挂载
    await sleep(2500);
    const script = buildDomProbeScript(
      options.controls,
      getKeywords(options.platform, "loginTextWords"),
    );
    const deadline = Date.now() + INSPECT_TIMEOUT_MS;
    let last: DomProbeResult | undefined;
    let loginPolls = 0;
    while (Date.now() < deadline) {
      const probe = (await win.webContents
        .executeJavaScript(script)
        .catch((error: unknown) => {
          void options.log?.(
            "page-version-probe-failed " + String(error).slice(0, 160),
          );
          return undefined;
        })) as DomProbeResult | undefined;
      if (probe) {
        last = probe;
        if (allRequiredFound(options.controls, probe.controls))
          return { ok: true, probe };
        // 登录态失效时抓到的是登录页，元素当然找不到，不能算官方改版
        const blocked = LOGIN_URL_PATTERN.test(probe.url) || probe.login;
        loginPolls = blocked ? loginPolls + 1 : 0;
        if (loginPolls >= LOGIN_CONFIRM_POLLS)
          return {
            ok: false,
            reason: "该账号登录态已失效（页面被重定向到登录页）",
            probe,
          };
      }
      await sleep(PROBE_INTERVAL_MS);
    }
    if (last) return { ok: true, probe: last };
    return { ok: false, reason: "页面脚本无响应（渲染失败）" };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function allRequiredFound(
  controls: ResolvedControl[],
  probed: DomProbeResult["controls"],
): boolean {
  return controls
    .filter((item) => item.required)
    .every((item) => probed.find((hit) => hit.label === item.label)?.found);
}
