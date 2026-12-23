import { app, BrowserWindow, dialog, ipcMain, Menu, net, shell, WebContentsView } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { promises as fs, createReadStream } from "node:fs";
import type { Readable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ffmpegStatic from "ffmpeg-static";
import { resolveFfmpegBinary } from "./ffmpeg";
import { JsonStore } from "./store";
import { BrowserManager, chromeUserAgent } from "./browser-manager";
import { getKeywords, getKeywordSource } from "./keywords.ts";
import { attachWindowDiagnostics } from "./runtime-guard";
import {
  checkPageVersions,
  configurePageVersionWatch,
  getPageVersionReport,
} from "./page-version-watch";
import {
  ensurePluginDir,
  findPluginByFile,
  getPluginDir,
  getPluginSnapshot,
  getPlatformDefinition,
  importPluginText,
  loadPlugins,
  readBuiltinPluginText,
  readPluginText,
  reloadPlugins,
  removePlugin,
  resetBuiltinPlugin,
  saveBuiltinPluginText,
  updatePlugin,
  type PluginActionResult,
} from "./plugin-registry";
import {
  createAppService,
  type AppService,
  type BrowserHost,
  type FetchLike,
  type PluginFacade,
} from "./app-service.ts";
import {
  ProtocolBridgeServer,
  readBridgeInfo,
  runBridgeForwarder,
  type BridgeInfo,
} from "./protocols/bridge.ts";
import { attachNdjsonStream } from "./protocols/ndjson.ts";
import type { RpcTransport } from "./protocols/rpc.ts";
import {
  createProtocolConnection,
  createProtocolPeer,
  parseProtocolArg,
  type ProtocolHostOptions,
  type ProtocolKind,
} from "./protocol-host.ts";
import { registerIpc } from "./ipc-handlers.ts";
import { APP_VERSION } from "./app-version.ts";
import type { PublishDraft } from "../shared/types";
const dir = path.dirname(fileURLToPath(import.meta.url));
if (process.env.MULTIPUBLISH_USER_DATA_DIR)
  app.setPath("userData", process.env.MULTIPUBLISH_USER_DATA_DIR);
const protocolKind = parseProtocolArg(process.argv);
const protocolLog = (message: string) => {
  process.stderr.write(`[multipublish] ${message}\n`);
};
if (protocolKind) {
  // 协议模式下 stdout 只能输出协议帧，所有日志改写到 stderr
  const toStderr = (...args: unknown[]) => {
    process.stderr.write(
      args
        .map((arg) => (typeof arg === "string" ? arg : String(arg)))
        .join(" ") + "\n",
    );
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}
let win: BrowserWindow | null = null;
let browsers: BrowserManager | null = null;
let appService: AppService | undefined;
let bridgeServer: ProtocolBridgeServer | null = null;
let quittingAfterSessionFlush = false;
/** 自测期间没有主窗口，避免离屏窗口销毁后应用被 window-all-closed 提前退出 */
let selfTestKeepAlive = false;
const store = new JsonStore();
const execFileAsync = promisify(execFile);
const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
let verifiedFfmpegBinary: string | undefined;
async function getFfmpegBinary() {
  if (verifiedFfmpegBinary) return verifiedFfmpegBinary;
  const binary = resolveFfmpegBinary({
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    importedPath: ffmpegStatic,
    envPath: process.env.FFMPEG_PATH,
  });
  try {
    await execFileAsync(binary, ["-version"], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    verifiedFfmpegBinary = binary;
    return binary;
  } catch (error) {
    throw new Error(
      "FFmpeg 启动失败：" +
        binary +
        "；" +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}
async function extractVideoCover(videoPath: string) {
  const coverDir = path.join(app.getPath("userData"), "covers");
  await fs.mkdir(coverDir, { recursive: true });
  const output = path.join(coverDir, randomUUID() + ".jpg");
  const input = await fs.stat(videoPath).catch(() => undefined);
  if (!input?.isFile() || input.size <= 0)
    throw new Error("视频文件不存在或为空：" + videoPath);
  const binary = await getFfmpegBinary();
  let lastError: unknown;
  for (const position of ["0.1", "1"]) {
    try {
      await execFileAsync(
        binary,
        [
          "-y",
          "-ss",
          position,
          "-i",
          videoPath,
          "-frames:v",
          "1",
          "-update",
          "1",
          "-vf",
          "scale=1280:-2",
          "-q:v",
          "2",
          output,
        ],
        { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 },
      );
      const stat = await fs.stat(output);
      if (stat.size > 0) {
        const bytes = await fs.readFile(output);
        return {
          path: output,
          dataUrl: "data:image/jpeg;base64," + bytes.toString("base64"),
        };
      }
    } catch (error) {
      lastError = error;
      await fs.rm(output, { force: true }).catch(() => undefined);
    }
  }
  throw new Error(
    "首帧封面提取失败：" +
      (lastError instanceof Error ? lastError.message : String(lastError)),
  );
}
async function runCoverSelfTest() {
  const videoPath = process.env.MULTIPUBLISH_COVER_SELF_TEST;
  if (!videoPath) return false;
  const reportPath =
    process.env.MULTIPUBLISH_COVER_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-cover-self-test.json");
  try {
    const binary = await getFfmpegBinary();
    const result = await extractVideoCover(videoPath);
    await fs.writeFile(
      reportPath,
      JSON.stringify(
        {
          ok: true,
          binary,
          videoPath,
          coverPath: result.path,
          coverBytes: (await fs.stat(result.path)).size,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
    app.exit(0);
  } catch (error) {
    await fs
      .writeFile(
        reportPath,
        JSON.stringify(
          {
            ok: false,
            videoPath,
            error: error instanceof Error ? error.message : String(error),
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      )
      .catch(() => undefined);
    app.exit(1);
  }
  return true;
}
async function runPublishSelfTest() {
  const platform = process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_PLATFORM as
    PublishDraft["accountIds"][number] | undefined;
  if (!platform) return false;
  const reportPath =
    process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-publish-self-test.json");
  const draftId = process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_DRAFT_ID;
  const data = store.get();
  const account = data.accounts.find((item) => item.platform === platform);
  const draft = draftId
    ? data.drafts.find((item) => item.id === draftId)
    : data.drafts.find((item) => item.accountIds.includes(account?.id || ""));
  const progress: Array<{ status: string; message: string; at: string }> = [];
  let testWindow: BrowserWindow | undefined;
  let manager: BrowserManager | undefined;
  try {
    if (!account) throw new Error("找不到平台账号：" + platform);
    if (!draft) throw new Error("找不到可发布草稿");
    testWindow = new BrowserWindow({
      // 对照实验：显式显示并聚焦一个前台窗口，模拟用户 GUI 主窗口
      // 抢焦点的情况（离屏发布窗口因此失焦）
      show: process.env.MULTIPUBLISH_SELF_TEST_FOREGROUND === "1",
      width: 320,
      height: 240,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    if (process.env.MULTIPUBLISH_SELF_TEST_FOREGROUND === "1")
      testWindow.focus();
    manager = new BrowserManager(testWindow, async () => undefined);
    const result = await manager.autoPublish(
      account,
      draft,
      async (status, message) => {
        progress.push({ status, message, at: new Date().toISOString() });
        console.log("publish-self-test", platform, status, message);
      },
    );
    await fs.writeFile(
      reportPath,
      JSON.stringify(
        {
          ok: result.status === "success",
          platform,
          accountId: account.id,
          draftId: draft.id,
          result,
          progress,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
    app.exit(result.status === "success" ? 0 : 2);
  } catch (error) {
    await fs
      .writeFile(
        reportPath,
        JSON.stringify(
          {
            ok: false,
            platform,
            draftId,
            error: error instanceof Error ? error.message : String(error),
            progress,
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      )
      .catch(() => undefined);
    app.exit(1);
  } finally {
    manager?.destroy();
    if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
  }
  return true;
}
// 并发回归自测：同时开多个离屏发布窗口（与 publish:auto 的 3 worker
// 等价），用于复现/验证"单平台自测全绿、多平台并发失败"的环境差异。
async function runMultiPublishSelfTest() {
  const list = process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_MULTI;
  if (!list) return false;
  const reportPath =
    process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-multi-self-test.json");
  const draftId = process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_DRAFT_ID;
  const platforms = list.split(",").map((item) => item.trim()).filter(Boolean);
  const data = store.get();
  const draft = draftId
    ? data.drafts.find((item) => item.id === draftId)
    : undefined;
  const results = await Promise.all(
    platforms.map(async (platform) => {
      const account = data.accounts.find((item) => item.platform === platform);
      let testWindow: BrowserWindow | undefined;
      let manager: BrowserManager | undefined;
      try {
        if (!account) throw new Error("找不到平台账号：" + platform);
        if (!draft) throw new Error("找不到草稿");
        testWindow = new BrowserWindow({
          show: false,
          width: 320,
          height: 240,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        manager = new BrowserManager(testWindow, async () => undefined);
        const result = await manager.autoPublish(
          account,
          draft,
          async (status, message) =>
            console.log("multi-self-test", platform, status, message),
        );
        return { platform, ...result };
      } catch (error) {
        return {
          platform,
          status: "failed",
          message: String(error),
        };
      } finally {
        manager?.destroy();
        if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
      }
    }),
  );
  const report = {
    ok: results.every((item) => item.status === "success"),
    platforms,
    draftId,
    results,
    createdAt: new Date().toISOString(),
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
  app.exit(report.ok ? 0 : 2);
  return true;
}
async function runInspectSelfTest() {
  const platform = process.env.MULTIPUBLISH_INSPECT_SELF_TEST_PLATFORM;
  if (!platform) return false;
  const reportPath =
    process.env.MULTIPUBLISH_INSPECT_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-inspect-self-test.json");
  const data = store.get();
  const account = data.accounts.find((item) => item.platform === platform);
  const lastSuccessfulTask = account
    ? data.tasks.find(
        (item) =>
          item.accountId === account.id &&
          item.status === "success" &&
          item.title.trim(),
      )
    : undefined;
  const draft =
    (lastSuccessfulTask &&
      data.drafts.find((item) => item.id === lastSuccessfulTask.draftId)) ||
    data.drafts.find((item) => item.accountIds.includes(account?.id || ""));
  let inspectWindow: BrowserWindow | undefined;
  try {
    if (!account) throw new Error("找不到平台账号：" + platform);
    inspectWindow = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        session: (await import("electron")).session.fromPartition(
          "persist:account-" + account.id,
        ),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const wc = inspectWindow.webContents;
    wc.setUserAgent(chromeUserAgent);
    const inspectUrl =
      account.platform === "bilibili"
        ? "https://member.bilibili.com/platform/upload-manager/article"
        : account.platform === "douyin"
          ? "https://creator.douyin.com/creator-micro/content/manage"
          : account.platform === "weixin"
            ? "https://channels.weixin.qq.com/platform/post/list"
          : (getPlatformDefinition(account.platform)?.homeUrl ?? "");
    await wc.loadURL(inspectUrl).catch((error) => {
      if (!/ERR_ABORTED/.test(String(error))) throw error;
    });
    await new Promise((resolve) => setTimeout(resolve, 7000));
    if (account.platform === "xiaohongshu") {
      await wc.executeJavaScript(
        "(()=>{const entries=" +
          JSON.stringify(getKeywords("xiaohongshu", "verifyNotesEntries")) +
          ";const visible=e=>!!e&&e.offsetParent!==null;const nodes=[...document.querySelectorAll('a,button,[role=button],div,span')].filter(e=>visible(e)&&entries.includes((e.textContent||'').trim()));nodes.sort((a,b)=>(a.getBoundingClientRect().width*a.getBoundingClientRect().height)-(b.getBoundingClientRect().width*b.getBoundingClientRect().height));const label=nodes[0];if(!label)return false;(label.closest('a,button,[role=button]')||label).click();return true})()",
      );
      await new Promise((resolve) => setTimeout(resolve, 7000));
    }
    const artifactDir = path.join(app.getPath("userData"), "task-artifacts");
    await fs.mkdir(artifactDir, { recursive: true });
    const screenshotPath = path.join(
      artifactDir,
      "inspect-" + account.platform + "-" + Date.now() + ".png",
    );
    await fs.writeFile(screenshotPath, (await wc.capturePage()).toPNG());
    const inspectLoginRe = JSON.stringify(
      getKeywordSource(account.platform, "verifyLoginWords"),
    );
    const inspectSnapshotScript =
      "(()=>{const text=(document.body?.innerText||'').slice(0,30000);return{url:location.href,title:document.title,text,login:new RegExp(" +
      inspectLoginRe +
      ").test(text)||location.pathname.includes('/login')||location.pathname.includes('/auth')}})()";
    const snapshot = await wc.executeJavaScript(inspectSnapshotScript);
    const frameSnapshots = (await Promise.all(
      wc.mainFrame.framesInSubtree.map((frame) =>
        frame
          .executeJavaScript(inspectSnapshotScript)
          .catch(() => ({ url: "", text: "", login: false })),
      ),
    )) as Array<{ url: string; text: string; login: boolean }>;
    const combinedText = [
      snapshot.text,
      ...frameSnapshots.map((frame) => frame.text),
    ].join("\n");
    const expectedTitle =
      process.env.MULTIPUBLISH_INSPECT_SELF_TEST_TITLE?.trim() ||
      lastSuccessfulTask?.title ||
      draft?.title ||
      "";
    const candidates =
      account.platform === "weixin"
        ? [expectedTitle]
        : [
            expectedTitle,
            Array.from(expectedTitle).slice(0, 30).join(""),
            Array.from(expectedTitle).slice(0, 20).join(""),
            Array.from(expectedTitle).slice(0, 16).join(""),
            Array.from(expectedTitle).slice(0, 12).join(""),
          ].filter((value) => value.length >= 8);
    const normalize = (value: string) =>
      value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
    const normalizedText = normalize(combinedText);
    const foundTitle = candidates.some(
      (value) =>
        combinedText.includes(value) ||
        normalizedText.includes(normalize(value)),
    );
    const ok =
      !snapshot.login &&
      !frameSnapshots.some((frame) => frame.login) &&
      foundTitle;
    await fs.writeFile(
      reportPath,
      JSON.stringify(
        {
          ok,
          platform,
          url: snapshot.url,
          pageTitle: snapshot.title,
          expectedTitle,
          foundTitle,
          login: snapshot.login,
          text: combinedText,
          screenshotPath,
          createdAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
    app.exit(ok ? 0 : 2);
  } catch (error) {
    await fs
      .writeFile(
        reportPath,
        JSON.stringify(
          {
            ok: false,
            platform,
            error: error instanceof Error ? error.message : String(error),
            createdAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      )
      .catch(() => undefined);
    app.exit(1);
  } finally {
    if (inspectWindow && !inspectWindow.isDestroyed()) inspectWindow.destroy();
  }
  return true;
}
/**
 * 视图竞态回归自测：复现 2026-11-05"小红书登录页盖住发布记录页"。
 * 契约：
 * 1) show() 进行中用户切页（hide）→ 过期 show 不得把控件挂回主窗口；
 * 2) hide 之后的重新 show 必须正常挂载（账号页功能不受护栏影响）。
 */
// B站创作声明补选的独立验证：只打开投稿页，调用生产方法定位并点击
// "内容无需标注"，记录点击前后的 DOM，不上传、不发布任何内容。
async function runBilibiliDeclarationProbe() {
  if (process.env.MULTIPUBLISH_BILIBILI_DECLARATION_PROBE !== "1")
    return false;
  const reportPath =
    process.env.MULTIPUBLISH_BILIBILI_DECLARATION_PROBE_RESULT ||
    path.join(app.getPath("temp"), "multipublish-bilibili-declaration.json");
  let testWindow: BrowserWindow | undefined;
  try {
    const account = store.get().accounts.find((item) => item.platform === "bilibili");
    if (!account) throw new Error("找不到 B站账号");
    testWindow = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const manager = new BrowserManager(testWindow, async () => undefined);
    await manager.show(account, "publish");
    const view = testWindow.contentView.children[0] as
      | WebContentsView
      | undefined;
    if (!view) throw new Error("投稿页视图未挂载");
    const wc = view.webContents;
    // 投稿页可能停在上传 landing（"本地浏览器存在1个未提交的视频"），
    // 此时表单未渲染、没有创作声明；点"继续编辑"恢复草稿进表单再探测。
    // SPA 渲染有延迟，每轮都重试点击并重新检查
    let ready = false;
    let resumed = false;
    for (let i = 0; i < 45; i++) {
      resumed =
        ((await wc
          .executeJavaScript(
            "(()=>{const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const c=all(document).filter(e=>{const t=(e.textContent||'').trim();return t.includes('继续编辑')&&t.length<20&&e.children.length<4});c.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});if(!c[0])return false;(c[0].closest('button,[role=button]')||c[0]).click();return true})()",
          )
          .catch(() => false)) as boolean) || resumed;
      ready = (await wc
        .executeJavaScript(
          "(()=>{const words=" +
            JSON.stringify(getKeywords("bilibili", "declarationFieldHints")) +
            ";const t=document.body?.innerText||'';return words.some(w=>t.includes(w))})()",
        )
        .catch(() => false)) as boolean;
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    const before = (await wc
      .executeJavaScript("(document.body?.innerText||'').slice(-400)")
      .catch(() => "")) as string;
    const declarationDom = await wc
      .executeJavaScript(
        "(()=>{const words=" +
          JSON.stringify(getKeywords("bilibili", "declarationFieldHints")) +
          ";const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const i=all(document).find(e=>e.tagName==='INPUT'&&words.some(w=>(e.placeholder||'').includes(w)));if(!i)return{found:false,inputs:all(document).filter(e=>e.tagName==='INPUT').map(e=>({p:e.placeholder||'',v:e.value||''})).slice(0,30)};let p=i;for(let k=0;k<4&&p.parentElement;k++)p=p.parentElement;return{found:true,input:i.outerHTML.slice(0,800),area:p.outerHTML.slice(0,5000),text:(p.innerText||'').slice(0,800)}})()",
      )
      .catch((error) => String(error));
    const outcome = await manager.selectBilibiliDeclaration(wc);
    const report = {
      ok: ready && !!(outcome as { found?: boolean }).found,
      ready,
      resumed,
      outcome,
      url: wc.getURL(),
      bodyTail: before,
      declarationDom,
      createdAt: new Date().toISOString(),
    };
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
    app.exit(report.ok ? 0 : 2);
  } catch (error) {
    await fs.writeFile(
      reportPath,
      JSON.stringify({ ok: false, error: String(error) }, null, 2),
      "utf8",
    );
    app.exit(2);
  }
  return true;
}
/**
 * 页面验真自测：用真实账号会话跑一轮元素验真并写出报告后退出，
 * 通过 MULTIPUBLISH_PAGE_VERSION_ONLY 限定平台，避免一次开太多离屏窗口。
 */
async function runPageVersionSelfTest() {
  if (!process.env.MULTIPUBLISH_PAGE_VERSION_SELF_TEST) return false;
  const reportPath =
    process.env.MULTIPUBLISH_PAGE_VERSION_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-page-version-self-test.json");
  try {
    selfTestKeepAlive = true;
    configurePageVersionWatch({ listAccounts: () => store.get().accounts });
    const report = await checkPageVersions();
    await fs.writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
    app.exit(0);
  } catch (error) {
    await fs.writeFile(
      reportPath,
      JSON.stringify({ ok: false, error: String(error) }, null, 2),
      "utf8",
    );
    app.exit(2);
  }
  return true;
}

async function runViewRaceSelfTest() {
  if (!process.env.MULTIPUBLISH_VIEW_RACE_SELF_TEST) return false;
  const reportPath =
    process.env.MULTIPUBLISH_VIEW_RACE_SELF_TEST_RESULT ||
    path.join(app.getPath("temp"), "multipublish-view-race-self-test.json");
  let testWindow: BrowserWindow | undefined;
  let manager: BrowserManager | undefined;
  const report = (result: Record<string, unknown>) =>
    fs.writeFile(reportPath, JSON.stringify(result, null, 2), "utf8");
  try {
    const data = store.get();
    const platform = process.env.MULTIPUBLISH_VIEW_RACE_SELF_TEST_PLATFORM;
    const account = data.accounts.find((a) =>
      platform ? a.platform === platform : a.platform === "xiaohongshu",
    );
    if (!account) throw new Error("找不到自测平台账号");
    testWindow = new BrowserWindow({ show: false, width: 1280, height: 900 });
    manager = new BrowserManager(testWindow, async () => undefined);
    // 第一步：发起 show 但不等待（模拟小红书探针/任何 await 造成的窗口期）
    const firstShow = manager.show(account, "home");
    await new Promise((resolve) => setTimeout(resolve, 300));
    // 第二步：窗口期内用户切页 → hide
    await manager.hide();
    await firstShow.catch((error) => String(error));
    const childrenAfterHide = testWindow.contentView.children.length;
    // 第三步：hide 之后的重新 show（用户再点账号）必须正常挂载
    await manager.show(account, "home");
    const childrenAfterReshow = testWindow.contentView.children.length;
    const ok = childrenAfterHide === 0 && childrenAfterReshow === 1;
    await report({
      ok,
      platform: account.platform,
      childrenAfterHide,
      childrenAfterReshow,
      createdAt: new Date().toISOString(),
    });
    app.exit(ok ? 0 : 2);
  } catch (error) {
    await report({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      createdAt: new Date().toISOString(),
    }).catch(() => undefined);
    app.exit(1);
  } finally {
    if (testWindow && !testWindow.isDestroyed()) testWindow.destroy();
  }
  return true;
}
async function createWindow(show = true) {
  win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    show,
    backgroundColor: "#f4f7fb",
    title: "多平台发布助手",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(dir, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  attachWindowDiagnostics(win);
  browsers = new BrowserManager(win, async (id, update) => {
    if (!appService) return;
    await appService.updateAccount(id, update);
  });
  if (process.env.ELECTRON_RENDERER_URL)
    await win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else await win.loadFile(path.join(dir, "../../dist/index.html"));
  win.on("closed", () => {
    // Windows exits after its last window closes. Keep the browser manager alive
    // until before-quit so its persistent login partitions can finish flushing.
    if (process.platform === "darwin") {
      void browsers?.destroy();
      browsers = null;
    }
    win = null;
  });
}
const browserHost: BrowserHost = {
  show: async (account, target = "home") => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    }
    await browsers?.show(account, target);
  },
  hide: () => browsers?.hide(),
  setBounds: (bounds) => browsers?.setBounds(bounds),
  navigate: (action, account) => browsers?.navigate(action, account),
  close: async (id) => {
    await browsers?.close(id);
  },
  remove: async (id) => {
    await browsers?.remove(id);
  },
  autoPublish: async (account, draft, progress) =>
    browsers
      ? await browsers.autoPublish(account, draft, progress)
      : { status: "failed", message: "浏览器自动化不可用，无法执行发布任务" },
  abortPublish: async (accountId) =>
    browsers ? await browsers.abortPublish(accountId) : false,
};

const pluginFacade: PluginFacade = {
  getSnapshot: () => getPluginSnapshot(),
  reload: () => reloadPlugins(),
  importText: (text, fileNameHint) => importPluginText(text, fileNameHint),
  readText: (fileName) => readPluginText(fileName),
  update: (fileName, text) => updatePlugin(fileName, text),
  remove: (fileName) => removePlugin(fileName),
  readBuiltinText: (id) => readBuiltinPluginText(id),
  saveBuiltin: (id, text) => saveBuiltinPluginText(id, text),
  resetBuiltin: (id) => resetBuiltinPlugin(id),
  findPluginByFile: (fileName) => findPluginByFile(fileName),
  getPlatformDefinition: (id) => getPlatformDefinition(id),
  listPlatformDefinitions: () => getPluginSnapshot().platforms,
};

const netFetch: FetchLike = (url, init) =>
  net.fetch(
    url,
    init
      ? {
          method: init.method,
          headers: init.headers,
          body: init.body,
          signal: init.signal,
        }
      : undefined,
  );

function protocolHostOptions(service: AppService): ProtocolHostOptions {
  return {
    service,
    version: APP_VERSION,
    env: process.env,
    fetchImpl: netFetch,
    logger: protocolKind ? protocolLog : (message) => console.warn(message),
  };
}

async function startBridge(service: AppService) {
  try {
    const server = new ProtocolBridgeServer({
      userDataDir: app.getPath("userData"),
      createConnection: (kind, transport) =>
        createProtocolConnection(protocolHostOptions(service), kind, transport),
      logger: (message) => console.warn(message),
    });
    await server.start();
    bridgeServer = server;
  } catch (error) {
    console.warn("协议桥接服务启动失败：" + errorMessage(error));
  }
}

// Windows 上 Electron 的 process.stdin 是空流（管道启动时立即 EOF），需直接读取 fd 0
function protocolInputStream(): Readable {
  return process.platform === "win32"
    ? createReadStream("", { fd: 0, autoClose: false })
    : process.stdin;
}

function startStdioProtocol(kind: ProtocolKind, service: AppService) {
  const transport: RpcTransport = {
    send(message) {
      process.stdout.write(JSON.stringify(message) + "\n");
    },
  };
  process.stdout.on("error", (error) => {
    protocolLog("标准输出写入失败：" + errorMessage(error));
    app.exit(0);
  });
  const input = protocolInputStream();
  input.on("error", (error) => {
    protocolLog("标准输入读取失败：" + errorMessage(error));
    app.exit(1);
  });
  const peer = createProtocolPeer(protocolHostOptions(service), kind, transport);
  attachNdjsonStream(peer, input, {
    onInputEnd: () => {
      protocolLog("标准输入已关闭，正在退出");
      app.quit();
    },
  });
}

async function runForwarderForExistingInstance(
  kind: ProtocolKind,
): Promise<void> {
  const userData = app.getPath("userData");
  let bridgeInfo: BridgeInfo | undefined;
  for (let attempt = 0; attempt < 40 && !bridgeInfo; attempt++) {
    bridgeInfo = await readBridgeInfo(userData);
    if (!bridgeInfo) await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!bridgeInfo) {
    throw new Error(
      "未找到已运行实例的协议桥接信息，请确认 MultiPublish 已启动后重试",
    );
  }
  await runBridgeForwarder({
    kind,
    bridge: bridgeInfo,
    input: protocolInputStream(),
    output: process.stdout,
    logger: protocolLog,
  });
  app.exit(0);
}

const singleInstanceLock = app.requestSingleInstanceLock(
  protocolKind ? { protocol: protocolKind } : undefined,
);
if (!singleInstanceLock) {
  if (protocolKind) {
    void runForwarderForExistingInstance(protocolKind).catch((error) => {
      protocolLog("接入已运行的 MultiPublish 实例失败：" + errorMessage(error));
      app.exit(1);
    });
  } else {
    app.quit();
  }
} else {
  app.on(
    "second-instance",
    (_event, _argv, _workingDirectory, additionalData) => {
      const data = additionalData as { protocol?: unknown } | undefined;
      if (data?.protocol === "mcp" || data?.protocol === "acp") return;
      if (win) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    },
  );
  app.whenReady().then(async () => {
    // macOS 必须保留标准菜单，否则输入框无法使用 Cmd+C / Cmd+V 等编辑快捷键
    Menu.setApplicationMenu(
      process.platform === "darwin"
        ? Menu.buildFromTemplate([
            { role: "appMenu" },
            { role: "editMenu" },
            { role: "windowMenu" },
          ])
        : null,
    );
    await loadPlugins();
    if (await runCoverSelfTest()) return;
    const recovery = await store.load();
    if (recovery.warning) console.warn(recovery.warning);
    if (protocolKind) protocolLog(`以 ${protocolKind.toUpperCase()} 协议模式启动`);
    if (await runPublishSelfTest()) return;
    if (await runMultiPublishSelfTest()) return;
    if (await runInspectSelfTest()) return;
    if (await runBilibiliDeclarationProbe()) return;
    if (await runViewRaceSelfTest()) return;
    if (await runPageVersionSelfTest()) return;
    const service = createAppService({
      store: {
        get: () => store.get(),
        update: (fn) => store.update(fn),
        getRecovery: () => store.getRecovery(),
      },
      getBrowserHost: () => browserHost,
      plugins: pluginFacade,
      getVersion: () => APP_VERSION,
      fetchImpl: netFetch,
      userDataDir: app.getPath("userData"),
      pluginDir: getPluginDir(),
      getPageVersions: () => getPageVersionReport(),
      checkPageVersions: () => checkPageVersions(),
      extractVideoCover: (videoPath) => extractVideoCover(videoPath),
      env: process.env,
      logger: protocolKind ? protocolLog : (message) => console.warn(message),
    });
    appService = service;
    // 页面验真要用账号自己的登录会话打开官方页面，因此需要账号列表与发布占用状态
    configurePageVersionWatch({
      listAccounts: () => service.listAccounts(),
      hasActivePublish: () =>
        service
          .listTasks()
          .some((task) =>
            ["opening", "uploading", "publishing"].includes(task.status),
          ),
    });
    service.onDataChanged(() => {
      if (win && !win.isDestroyed()) win.webContents.send("data:changed");
    });
    registerIpc(service, { getWindow: () => win });
    await createWindow(!protocolKind);
    await startBridge(service);
    if (protocolKind) startStdioProtocol(protocolKind, service);
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(true);
    });
    if (!protocolKind) {
      // 启动后用已登录账号的会话离屏打开官方页面，验关键元素是否还能定位
      setTimeout(() => {
        void checkPageVersions()
          .then((report) => {
            if (win && !win.isDestroyed())
              win.webContents.send("page-versions:updated", report);
          })
          .catch((error) =>
            console.warn("页面版本检查失败：" + errorMessage(error)),
          );
      }, 3000);
    }
  });
}
app.on("window-all-closed", () => {
  if (selfTestKeepAlive) return;
  if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", (event) => {
  if (bridgeServer) {
    bridgeServer.disposeSync();
    bridgeServer = null;
  }
  if (quittingAfterSessionFlush || !browsers) return;
  event.preventDefault();
  quittingAfterSessionFlush = true;
  void browsers.destroy().finally(() => {
    browsers = null;
    app.quit();
  });
});
