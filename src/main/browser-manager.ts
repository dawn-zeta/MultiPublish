import { app, BrowserWindow, WebContentsView, screen, session, shell } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  Account,
  BrowserBounds,
  LoginStatus,
  PublishDraft,
  TaskStatus,
} from "../shared/types";
import { platformMap } from "../shared/platforms";
import { backendTitleCandidates, publishUploadTimeout } from "./publish-verification";
import {
  parseUploadProgressSample,
  PublishUploadTracker,
  type PublishReadyWaitOptions,
  type UploadProgressSample,
} from "./publish-upload-watchdog.ts";
import { evaluatePluginLogin, runPluginRecipe } from "./plugin-engine";
import { runPluginManifestV2 } from "./plugin-runtime-v2";
import type { PlatformPluginConfig } from "./plugin-config";
import { getConfigPlugin, getCustomLoginConfig, getBuiltinPlatformPlugin, getPlatformDefinition } from "./plugin-registry";
import { sleep } from "./platforms/utils.ts";
import {
  getKeywords,
  getKeywordSource,
  getKeywordExactSource,
  getKeywordRegex,
} from "./keywords.ts";
const kwJson = (platform: string, key: string) =>
  JSON.stringify(getKeywords(platform, key));
const kwLowerJson = (platform: string, key: string) =>
  JSON.stringify(getKeywords(platform, key).map((word) => word.toLowerCase()));
const kwSrcJson = (platform: string, key: string) =>
  JSON.stringify(getKeywordSource(platform, key));
const kwExactSrcJson = (platform: string, key: string) =>
  JSON.stringify(getKeywordExactSource(platform, key));
import {
  extractWeixinPostListTitles,
  redactWeixinDiagnostic,
  weixinPostListRecorder,
  writeBrowserLog,
  xhsOriginFromUrl,
  XHS_PUBLISH_PATH,
} from "./platforms/index.ts";
import type {
  PlatformFileHost,
  PlatformUploadHost,
} from "./platforms/index.ts";
type AccountUpdate = { name?: string; loginStatus?: LoginStatus };
type PublishProgress = (status: TaskStatus, message: string) => Promise<void>;
/**
 * CDP 调用超时护栏：Electron 的 debugger 命令在页面未就绪时可能永不返回，
 * 挂起会让整个发布任务卡死（2026-10-26 抖音任务卡在"等待自动发布"实证）。
 * 超时后放弃该调用并落盘日志，发布主链路继续。
 */
const cdpWithTimeout = async <T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T | undefined> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T | undefined>((resolve) => {
        timer = setTimeout(() => {
          void writeBrowserLog("publish-cdp-timeout " + label);
          resolve(undefined);
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};
export const chromeUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
interface KuaishouNetworkProbeState {
  events: string[];
  pending: Map<
    string,
    { method: string; url: string; startedAt: number; status?: number }
  >;
}
export class BrowserManager {
  private views = new Map<string, WebContentsView>();
  private inspectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private inspectVersions = new Map<string, number>();
  private sessionFlushes = new Map<string, Promise<void>>();
  private weixinRemoteUploadAt = new Map<number, number>();
  private weixinUploadActivityAt = new Map<number, number>();
  private weixinUploadFailures = new Map<number, string>();
  private weixinPublishPoints = new Map<number, { x: number; y: number }>();
  private weixinPostCreateResults = new Map<
    number,
    { ok: boolean; errCode?: number; body: string }
  >();
  private weixinPostCreateRequested = new Set<number>();
  private weixinPostListTitles = new Map<number, string[]>();
  private xhsOrigins = new Map<string, string>();
  // 抖音发布 POST 是否已发出（按 webContents id 记录）。
  // 用途：clicked 后若已看到发布请求发出，说明平台已受理本次提交，
  // 此时**绝不能再点一次发布**（否则同一条作品会发两遍）。反过来，
  // 若 20 秒内既没有提交证据也没有发布请求，说明平台静默忽略了这次
  // 点击（视频解析未完成），此时才允许用 CDP 真实鼠标事件补点一次。
  private douyinPublishPosted = new Set<number>();
  // 小红书可见视图的发布请求探针（按账号记录，避免重复挂载）
  private xhsViewProbes = new Map<
    string,
    (_event: Electron.Event, method: string, params: any) => void
  >();
  // 自动化发布窗口按账号登记：任务超时/卡死时可以被强制中止并释放。
  private automationWindows = new Map<string, BrowserWindow>();
  private active?: string;
  // show/hide 竞态护栏序号：hide() 与新 show() 都会前移，使仍在飞行中的
  // 旧 show() 在 await 恢复后能识别自己已过期（见 show() 内注释）。
  private showSeq = 0;
  private bounds: BrowserBounds = { x: 280, y: 160, width: 900, height: 650 };
  constructor(
    private win: BrowserWindow,
    private updateAccount: (id: string, update: AccountUpdate) => Promise<void>,
  ) {}
  private accountSession(accountId: string) {
    return session.fromPartition("persist:account-" + accountId);
  }
  // 返回该账号当前所在的小红书店点：优先用最近检测到的域名，
  // 否则回退到已打开的账号视图 URL，最后默认国内站（会由平台自动跳转）。
  private xhsOrigin(account: Account) {
    const detected = this.xhsOrigins.get(account.id);
    if (detected) return detected;
    const viewUrl = this.views.get(account.id)?.webContents.getURL();
    return xhsOriginFromUrl(viewUrl);
  }
  private xhsUrl(account: Account, path: string) {
    return this.xhsOrigin(account).replace(/\/+$/, "") + path;
  }
  private platformFileHost(): PlatformFileHost {
    return {
      getFileInputs: (wc) => this.getFileInputs(wc),
      setFileInput: (wc, nodeId, files) => this.setFileInput(wc, nodeId, files),
    };
  }
  private platformUploadHost(): PlatformUploadHost {
    return {
      ...this.platformFileHost(),
      clickButtonByText: (wc, texts, preferBottom, trustedOnly) =>
        this.clickButtonByText(wc, texts, preferBottom, trustedOnly),
    };
  }
  async selectBilibiliDeclaration(wc: Electron.WebContents, force = false) {
    const plugin = getBuiltinPlatformPlugin("bilibili");
    return (
      (await plugin?.selectDeclaration?.(wc, force)) ?? {
        needed: false,
        fixed: false,
        found: false,
      }
    );
  }
  /**
   * B站新版投稿页封面（2026-12-23 取证）：封面槽空态显示「添加封面」，点击打开
   * 封面制作弹窗（.cover-editor），需在弹窗 .cover-upload 文件输入里写入图片
   * （会同时写入 4:3 与 16:9 两个画布），等两个画布就绪后点「完成」，弹窗关闭
   * 且 .cover-slot 出现 .cover-img 才算生效；否则点「立即投稿」会被平台以
   * 「请先上传封面」拦截，任务空等到超时。
   */
  private async uploadBilibiliCover(
    wc: Electron.WebContents,
    file: string,
    videoNodeId: number,
  ): Promise<{ ok: boolean; mode: string; reason?: string }> {
    type CoverState = {
      editor: boolean;
      editorText: string;
      slot: boolean;
      slotCover: boolean;
      uploadReady: boolean;
      uploadHasImage: boolean;
      panel43: boolean;
      panel169: boolean;
      pendingCanvas: boolean;
      submit: { text: string; disabled: boolean } | null;
      toasts: string[];
    };
    const probe = async (): Promise<CoverState | null> =>
      (await wc
        .executeJavaScript(
          `(() => {
            const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
            const pick = (selector) => [...document.querySelectorAll(selector)].find(vis);
            const editor = pick(".cover-editor");
            const slot = pick(".cover-slot");
            const submitBtn = editor
              ? [...editor.querySelectorAll(".cover-editor-button .button.submit, .button.submit")].find(vis)
              : undefined;
            const toastRe = new RegExp(${kwSrcJson("bilibili", "coverBlockedToastWords")});
            const toasts = [...new Set(
              [...document.querySelectorAll("div,span,p")]
                .filter(vis)
                .map((e) => (e.textContent || "").trim())
                .filter((t) => t && t.length < 160 && toastRe.test(t)),
            )].slice(-6);
            return {
              editor: !!editor,
              editorText: editor ? (editor.innerText || "").replace(/\\s+/g, " ").slice(0, 200) : "",
              slot: !!slot,
              slotCover: !!(slot && slot.querySelector(".cover-img")),
              uploadReady: !!(editor && [...editor.querySelectorAll(".cover-upload .upload-text, .cover-upload .upload-area")].some(vis)),
              uploadHasImage: !!(editor && [...editor.querySelectorAll(".cover-upload .upload-area.has-image")].some(vis)),
              panel43: !!document.querySelector("#editor_4_3"),
              panel169: !!document.querySelector("#editor_16_9"),
              pendingCanvas: !!(editor && editor.querySelector(".cover-editor-panel-canvas-empty, .cover-editor-panel-canvas-loading")),
              submit: submitBtn
                ? {
                    text: (submitBtn.textContent || "").trim(),
                    disabled: !!(submitBtn.classList && submitBtn.classList.contains("submit-disabled")),
                  }
                : null,
              toasts,
            };
          })()`,
        )
        .catch(() => null)) as CoverState | null;
    let state = await probe();
    if (!state)
      return { ok: false, mode: "probe", reason: "无法读取B站发布页状态" };
    if (state.slotCover) return { ok: true, mode: "existing" };
    if (!state.editor) {
      const openedBySlot = await wc
        .executeJavaScript(
          `(() => {
            const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
            const slot = [...document.querySelectorAll(".cover-slot")].find(vis);
            if (!slot) return false;
            const target = slot.querySelector(".cover-empty") || slot.querySelector(".cover-img") || slot;
            target.scrollIntoView({ block: "center" });
            target.click();
            return true;
          })()`,
        )
        .catch(() => false);
      if (!openedBySlot)
        await this.clickButtonByText(
          wc,
          getKeywords("bilibili", "coverEntryButtons"),
          false,
          false,
        );
      const openDeadline = Date.now() + 10000;
      while (Date.now() < openDeadline) {
        await sleep(500);
        state = await probe();
        if (state?.editor) break;
      }
      await writeBrowserLog(
        "bilibili-cover-editor-open " +
          JSON.stringify({
            openedBySlot: !!openedBySlot,
            editor: !!state?.editor,
          }),
      );
      if (!state?.editor) {
        // 旧版页面兜底：直接点封面入口触发文件输入
        const legacyUploaded = await this.uploadFileByActions(
          wc,
          file,
          "image",
          getKeywords("bilibili", "coverLegacyActions"),
          [videoNodeId],
          30000,
        );
        if (!legacyUploaded)
          return {
            ok: false,
            mode: "entry",
            reason: "打开封面制作弹窗失败（未找到 .cover-slot 与 .cover-editor）",
          };
        await sleep(2200);
        await this.waitAndClickButton(
          wc,
          getKeywords("bilibili", "coverLegacyConfirmButtons"),
          15000,
          true,
        );
        await sleep(1000);
        return { ok: true, mode: "legacy" };
      }
    }
    const uploadDeadline = Date.now() + 8000;
    while (Date.now() < uploadDeadline && !state?.uploadReady) {
      await sleep(500);
      state = await probe();
    }
    if (!state?.uploadReady)
      return {
        ok: false,
        mode: "upload",
        reason:
          "封面制作弹窗未出现「上传封面」控件" +
          (state?.editorText
            ? "（弹窗内容：" + state.editorText.slice(0, 80) + "）"
            : ""),
      };
    let fileSet = "";
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("DOM.enable").catch(() => undefined);
      const doc = (await wc.debugger.sendCommand("DOM.getDocument", {
        depth: 1,
      })) as { root?: { nodeId?: number } };
      let nodeId = 0;
      if (doc?.root?.nodeId) {
        const found = (await wc.debugger.sendCommand("DOM.querySelector", {
          nodeId: doc.root.nodeId,
          selector: '.cover-editor .cover-upload input[type="file"]',
        })) as { nodeId?: number };
        nodeId = Number(found?.nodeId || 0);
      }
      if (nodeId) {
        await wc.debugger.sendCommand("DOM.setFileInputFiles", {
          nodeId,
          files: [file],
        });
        fileSet = "input-query";
      }
    } catch (error) {
      await writeBrowserLog(
        "bilibili-cover-input-error " + String(error).slice(0, 300),
      );
    }
    if (!fileSet) {
      try {
        await this.chooseFileFromButton(
          wc,
          getKeywords("bilibili", "coverUploadButtons"),
          file,
          {
            insideDialog: true,
          },
        );
        fileSet = "chooser";
      } catch (error) {
        return {
          ok: false,
          mode: "upload",
          reason:
            "设置封面文件失败：" +
            String(
              error instanceof Error ? error.message : error,
            ).slice(0, 200),
        };
      }
    }
    await writeBrowserLog("bilibili-cover-file-set " + fileSet);
    const seenToasts = new Set<string>();
    const canvasDeadline = Date.now() + 25000;
    state = await probe();
    while (
      Date.now() < canvasDeadline &&
      state?.editor &&
      !(state.panel43 && state.panel169 && !state.pendingCanvas)
    ) {
      state.toasts.forEach((t) => seenToasts.add(t));
      await sleep(600);
      state = await probe();
    }
    state?.toasts.forEach((t) => seenToasts.add(t));
    // 双画布出现后，uploadHasImage 还依赖 isBothEditorsReady 设置 activeEditor
    const activeDeadline = Date.now() + 8000;
    while (
      Date.now() < activeDeadline &&
      state?.editor &&
      !state.uploadHasImage
    ) {
      await sleep(500);
      state = await probe();
      state?.toasts.forEach((t) => seenToasts.add(t));
    }
    await writeBrowserLog(
      "bilibili-cover-editor-state " +
        JSON.stringify({
          fileSet,
          editor: !!state?.editor,
          uploadHasImage: !!state?.uploadHasImage,
          panel43: !!state?.panel43,
          panel169: !!state?.panel169,
          pendingCanvas: !!state?.pendingCanvas,
          submit: state?.submit || null,
          toasts: [...seenToasts],
        }),
    );
    if (!state?.editor)
      return {
        ok: false,
        mode: "editor",
        reason: "选择封面图片后封面制作弹窗消失",
      };
    if (!state.panel43 || !state.panel169 || state.pendingCanvas) {
      return {
        ok: false,
        mode: "editor",
        reason:
          "封面编辑器未就绪（4:3画布=" +
          (state.panel43 ? "有" : "无") +
          "，16:9画布=" +
          (state.panel169 ? "有" : "无") +
          "）" +
          (seenToasts.size
            ? "；页面提示：" + [...seenToasts].slice(-3).join(" / ")
            : ""),
      };
    }
    await sleep(1500);
    let doneClicks = 0;
    let lastDoneClickAt = 0;
    const finishDeadline = Date.now() + 45000;
    while (Date.now() < finishDeadline) {
      state = await probe();
      state?.toasts.forEach((t) => seenToasts.add(t));
      if (!state?.editor) break;
      if (await this.clickButtonByText(wc, getKeywords("bilibili", "coverSyncConfirmButtons"), false, false)) {
        await writeBrowserLog("bilibili-cover-sync-confirmed");
        await sleep(1500);
        continue;
      }
      const doneWords = getKeywords("bilibili", "coverEditorDoneButtons");
      if (
        state.submit &&
        !state.submit.disabled &&
        doneWords.includes(state.submit.text) &&
        doneClicks < 3 &&
        Date.now() - lastDoneClickAt >= 8000
      ) {
        const doneWordsJson = JSON.stringify(doneWords);
        const doneClicked = await wc
          .executeJavaScript(
            `(() => {
              const doneWords = ${doneWordsJson};
              const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
              const editor = [...document.querySelectorAll(".cover-editor")].find(vis);
              if (!editor) return false;
              const btn = [...editor.querySelectorAll(".cover-editor-button .button.submit, .button.submit")]
                .find((e) => vis(e) && doneWords.includes((e.textContent || "").trim()));
              if (!btn || (btn.classList && btn.classList.contains("submit-disabled"))) return false;
              btn.click();
              return true;
            })()`,
          )
          .catch(() => false);
        if (doneClicked) {
          doneClicks++;
          lastDoneClickAt = Date.now();
          await writeBrowserLog(
            "bilibili-cover-editor-complete-click " + doneClicks,
          );
        }
      }
      await sleep(1200);
    }
    for (let round = 0; round < 10; round++) {
      state = await probe();
      if (!state?.editor && state?.slotCover) break;
      await sleep(500);
    }
    if (!state?.editor && state?.slotCover)
      return { ok: true, mode: "editor" };
    const toastText = seenToasts.size
      ? "；页面提示：" + [...seenToasts].slice(-3).join(" / ")
      : "";
    if (!state?.editor)
      return {
        ok: false,
        mode: "editor",
        reason: "封面制作弹窗已关闭，但封面槽未出现封面图" + toastText,
      };
    if (!doneClicks)
      return {
        ok: false,
        mode: "editor",
        reason:
          "封面制作弹窗未找到可点击的「完成」按钮（提交按钮：" +
          JSON.stringify(state.submit) +
          "）" +
          toastText,
      };
    return {
      ok: false,
      mode: "editor",
      reason: "已点击「完成」但封面未生效" + toastText,
    };
  }
  private async flushAccountSession(accountId: string, reason: string) {
    const existing = this.sessionFlushes.get(accountId);
    if (existing) return existing;
    const profile = this.accountSession(accountId);
    const flush = Promise.all([
      profile.cookies.flushStore(),
      profile.flushStorageData(),
    ])
      .then(() =>
        writeBrowserLog(
          `session-flushed account=${accountId} reason=${reason}`,
        ),
      )
      .catch(async (error) => {
        await writeBrowserLog(
          `session-flush-failed account=${accountId} reason=${reason} error=${String(error)}`,
        );
      })
      .finally(() => this.sessionFlushes.delete(accountId));
    this.sessionFlushes.set(accountId, flush);
    return flush;
  }
  private ensureView(account: Account) {
    let view = this.views.get(account.id);
    if (view) return view;
    view = new WebContentsView({
      webPreferences: {
        session: this.accountSession(account.id),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    view.webContents.setUserAgent(chromeUserAgent);
    void writeBrowserLog(
      `create account=${account.id} platform=${account.platform} url=${view.webContents.getURL()}`,
    );
    view.webContents.setWindowOpenHandler(({ url }) => {
      void writeBrowserLog(`window-open account=${account.id} url=${url}`);
      if (account.platform === "weixin")
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            show: true,
            width: 900,
            height: 700,
            autoHideMenuBar: true,
            webPreferences: {
              session: this.accountSession(account.id),
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
              backgroundThrottling: false,
            },
          },
        };
      if (url.startsWith("http")) view?.webContents.loadURL(url);
      else shell.openExternal(url);
      return { action: "deny" };
    });
    const inspect = () => {
      void writeBrowserLog(
        `navigation account=${account.id} url=${view!.webContents.getURL()}`,
      );
      this.scheduleInspect(account, view!);
    };
    view.webContents.on("did-finish-load", inspect);
    view.webContents.on("did-navigate", inspect);
    view.webContents.on("did-frame-navigate", inspect);
    view.webContents.on("did-redirect-navigation", inspect);
    view.webContents.on("did-navigate-in-page", inspect);
    view.webContents.on("page-title-updated", inspect);
    this.views.set(account.id, view);
    return view;
  }
  async show(account: Account, target: "home" | "publish" = "home") {
    const view = this.ensureView(account);
    // 竞态护栏：show 与 hide 之间不允许"过期 show"把控件重新挂回主窗口。
    // 序号在每次 hide() 与后续 show() 时前移，show 链路中任何 await 之后
    // 都要复核；否则异步窗口期内用户切页（hide 已跑）后，show 恢复执行
    // 仍会无条件 addChildView，把平台页面（如小红书登录页）盖到当前页上
    // （2026-11-05 发布记录页被小红书登录页覆盖的实证根因）。
    const seq = ++this.showSeq;
    if (seq !== this.showSeq) {
      void writeBrowserLog(
        "show-superseded account=" + account.id + " target=" + target,
      );
      return;
    }
    if (this.active && this.active !== account.id) {
      const old = this.views.get(this.active);
      if (old) this.win.contentView.removeChildView(old);
    }
    if (!this.win.contentView.children.includes(view))
      this.win.contentView.addChildView(view);
    this.active = account.id;
    view.setBounds(this.bounds);
    // 小红书可见视图挂发布请求探针：用户在可见发布页手动发布时，
    // 抓取带"声明原创"状态的完整请求体，用于确定原创字段的真实名称
    // （自动勾选已证实 DOM 生效但 React 状态不进 payload，注入方案
    // 需要先拿到字段名，不能猜）。
    // 必须在挂载之后异步安装：曾 await 在挂载之前，Network.enable 挂满
    // 10s 超时，期间视图未上屏、hide 拦不住恢复后的 attach，登录页直接
    // 盖到了发布记录页上（2026-11-05 实证，create→show 相差 10.006s）。
    if (
      account.platform === "xiaohongshu" &&
      !this.xhsViewProbes.has(account.id)
    ) {
      void this.installPublishRequestProbe(
        view.webContents,
        "xiaohongshu-view",
      )
        .then((listener) => {
          if (!listener || view.webContents.isDestroyed()) return;
          this.xhsViewProbes.set(account.id, listener);
          view.webContents.once("destroyed", () => {
            const l = this.xhsViewProbes.get(account.id);
            if (l) {
              view.webContents.debugger.removeListener("message", l);
              this.xhsViewProbes.delete(account.id);
            }
          });
        })
        .catch((error) =>
          void writeBrowserLog(
            "xiaohongshu-view-probe-failed " + String(error),
          ),
        );
    }
    const p =
      getPlatformDefinition(account.platform) ?? platformMap[account.platform];
    if (!p) {
      void writeBrowserLog(
        "show-unknown-platform account=" + account.id + " platform=" + account.platform,
      );
      return;
    }
    void writeBrowserLog(
      `show account=${account.id} target=${target} current=${view.webContents.getURL()}`,
    );
    if (!view.webContents.getURL() || target === "publish")
      await view.webContents.loadURL(
        account.platform === "xiaohongshu"
          ? this.xhsUrl(
              account,
              target === "publish" ? XHS_PUBLISH_PATH : "/",
            )
          : target === "publish"
            ? p.publishUrl
            : p.homeUrl,
      );
    // loadURL 是真实 await 点：期间用户可能已切页（hide 前移了序号）。
    // 过期 show 不得再做登录检测等收尾动作，直接结束。
    if (seq !== this.showSeq) {
      void writeBrowserLog(
        "show-superseded account=" +
          account.id +
          " target=" +
          target +
          " stage=post-load",
      );
      return;
    }
    await this.updateAccount(account.id, { loginStatus: "checking" });
    await sleep(1000);
    await this.inspectAccount(account, view);
    // 平台后台多为单页应用，扫码或会话恢复后的跳转不总是触发导航事件；
    // 在一段时间内补几次检测，保证登录态徽标能及时翻转。
    for (const delay of [2000, 5000, 12000, 25000, 45000])
      setTimeout(() => {
        const wc = view?.webContents;
        if (
          !wc ||
          wc.isDestroyed() ||
          this.win.isDestroyed() ||
          !this.win.contentView.children.includes(view!)
        )
          return;
        this.inspectAccount(account, view!).catch(() => undefined);
      }, delay);
  }

  private scheduleInspect(account: Account, view: WebContentsView) {
    const previous = this.inspectTimers.get(account.id);
    if (previous) clearTimeout(previous);
    const version = (this.inspectVersions.get(account.id) || 0) + 1;
    this.inspectVersions.set(account.id, version);
    const timer = setTimeout(() => {
      this.inspectTimers.delete(account.id);
      void this.inspectAccount(account, view, version);
    }, 1400);
    this.inspectTimers.set(account.id, timer);
  }
  /**
   * 强制中止某个账号正在进行的自动化发布窗口：任务卡死（如 CDP 挂起）时
   * 由主进程调度器调用，避免任务永远停在"等待发布"。
   */
  async abortPublish(accountId: string): Promise<boolean> {
    const win = this.automationWindows.get(accountId);
    if (!win || win.isDestroyed()) return false;
    win.destroy();
    this.automationWindows.delete(accountId);
    await writeBrowserLog("publish-aborted account=" + accountId);
    return true;
  }
  async autoPublish(
    account: Account,
    draft: PublishDraft,
    progress: PublishProgress,
  ) {
    const configPlugin = getConfigPlugin(account.platform);
    if (configPlugin)
      return this.autoPublishByConfigPlugin(
        account,
        draft,
        progress,
        configPlugin,
      );
    const builtin = getBuiltinPlatformPlugin(account.platform);
    if (!builtin)
      return {
        status: "failed" as const,
        message: "平台插件未安装或已失效：" + account.platform,
      };
    // 先把任务从"等待自动发布"推进到可见状态：后续任何卡点都会在界面上
    // 反映出停在哪一步，而不是永远停在 pending。
    await progress(
      "opening",
      "正在准备" + builtin.meta.name + "发布任务…",
    );
    const videoPath = draft.mediaPaths[0];
    if (!videoPath)
      return { status: "failed" as const, message: "草稿没有选择视频文件" };
    const videoStat = await fs.stat(videoPath).catch(() => undefined);
    if (!videoStat?.isFile() || videoStat.size < 1024)
      return {
        status: "failed" as const,
        message: "视频文件不存在或为空：" + videoPath,
      };
    // 发布窗口必须离屏 + 透明：2026-11-07 一度改成屏幕内可见，
    // 用户反馈"弹一堆窗口"（多平台并发时每个任务各开一个窗口）。
    // 恢复默认静默离屏；只有在显式设置
    // MULTIPUBLISH_PUBLISH_WINDOW_VISIBLE=1 做诊断时才显示。
    const automationWindow = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      autoHideMenuBar: true,
      title: "MultiPublish",
      x: -10000,
      y: -10000,
      width: 1280,
      height: 900,
      webPreferences: {
        session: this.accountSession(account.id),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    automationWindow.setOpacity(0.01);
    if (process.env.MULTIPUBLISH_PUBLISH_WINDOW_VISIBLE === "1") {
      const area = screen.getPrimaryDisplay().workAreaSize;
      const w = Math.min(1280, area.width - 40);
      const h = Math.min(900, area.height - 40);
      automationWindow.setBounds({
        x: Math.max(0, Math.round((area.width - w) / 2)),
        y: Math.max(0, Math.round((area.height - h) / 2)),
        width: w,
        height: h,
      });
      automationWindow.setOpacity(1);
    }
    // Keep Chromium rendering without bringing an off-screen publisher to the
    // foreground. Fully hidden windows can stall platform upload processing.
    automationWindow.showInactive();
    this.automationWindows.set(account.id, automationWindow);
    const wc = automationWindow.webContents;
    wc.setUserAgent(chromeUserAgent);
    wc.setAudioMuted(true);
    let weixinDiagnosticListener:
      | ((_event: Electron.Event, method: string, params: any) => void)
      | undefined;
    const weixinDiagnosticRequests = new Map<
      string,
      { method: string; url: string }
    >();
    // 抖音发布链路曾有"点击后跳转管理页但作品从未落库"的哑弹（URL 跳转
    // 不代表提交成功），挂 Network 监听把发布相关 API 的真实响应状态留痕。
    // 注意：监听必须在页面加载完成后再挂载——在 about:blank 上提前
    // attach/Network.enable 会永久挂起（2026-10-26 抖音任务卡在"等待自动
    // 发布"实证），因此这里只声明句柄，实际挂载见抖音分支。
    let douyinNetworkListener:
      | ((_event: Electron.Event, method: string, params: any) => void)
      | undefined;
    let xhsNetworkListener:
      | ((_event: Electron.Event, method: string, params: any) => void)
      | undefined;
    let kuaishouNetworkListener:
      | ((_event: Electron.Event, method: string, params: any) => void)
      | undefined;
    let kuaishouProbeState: KuaishouNetworkProbeState | undefined;
    let kuaishouNetSummaryLogged = false;
    try {
      await progress(
        "opening",
        "正在进入" + builtin.meta.name + "发布页面",
      );
      // 网络抖动会导致发布页一次加载直接失败（2026-11-04 实证：快手
      // ERR_CONNECTION_CLOSED (-100) 整个任务失败，同期其他平台正常），
      // 对瞬时网络类错误自动重试加载，最多 2 次
      const loadPublishPage = async (): Promise<void> => {
        for (let loadAttempt = 1; loadAttempt <= 3; loadAttempt++) {
          const loadError = await wc
            .loadURL(
              account.platform === "xiaohongshu"
                ? this.xhsUrl(account, XHS_PUBLISH_PATH)
                : builtin.meta.publishUrl,
            )
            .then(() => undefined)
            .catch((error) => {
              const message = String(error);
              void writeBrowserLog(
                "publish-load-error account=" +
                  account.id +
                  " url=" +
                  wc.getURL() +
                  " error=" +
                  message,
              );
              // ERR_ABORTED 通常是发布流程中的主动跳转，维持原有吞掉行为
              if (/ERR_ABORTED/.test(message)) return undefined;
              return error;
            });
          if (!loadError) return;
          const transient = /ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_NETWORK_CHANGED|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_HTTP2_PROTOCOL_ERROR/.test(
            String(loadError),
          );
          if (!transient || loadAttempt >= 3) throw loadError;
          void writeBrowserLog(
            "publish-load-retry account=" +
              account.id +
              " attempt=" +
              loadAttempt,
          );
          await sleep(5000);
        }
      };
      await loadPublishPage();
      if (account.platform === "weixin") {
        this.weixinRemoteUploadAt.delete(wc.id);
        this.weixinUploadActivityAt.delete(wc.id);
        this.weixinUploadFailures.delete(wc.id);
        this.weixinPublishPoints.delete(wc.id);
        this.weixinPostCreateRequested.delete(wc.id);
        this.weixinPostListTitles.delete(wc.id);
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await Promise.all([
          wc.debugger.sendCommand("Runtime.enable"),
          wc.debugger.sendCommand("Log.enable"),
          wc.debugger.sendCommand("Network.enable"),
        ]);
        await Promise.all(
          [wc.mainFrame, ...wc.mainFrame.framesInSubtree].map((frame) =>
            frame.executeJavaScript(weixinPostListRecorder).catch(() => undefined),
          ),
        );
        weixinDiagnosticListener = (_event, method, params) => {
          let diagnostic: unknown;
          if (method === "Runtime.consoleAPICalled") {
            const args = (params.args || []).map((arg: any) =>
              arg.value !== undefined ? arg.value : arg.description,
            );
            if (params.type === "error" && args.some((value: unknown) =>
              typeof value === "string" && /uploadpartdfs/.test(value) &&
              /connect timeout|upload.*fail|network error/i.test(value),
            )) {
              this.weixinUploadFailures.set(wc.id, "视频号视频分片上传连接失败，请检查系统代理或网络连接");
            }
            if (
              args.some(
                (value: unknown) =>
                  typeof value === "string" && value.includes("@@@视频URL变化"),
              ) &&
              args.some(
                (value: unknown) =>
                  typeof value === "string" &&
                  value.includes("finder.video.qq.com"),
              )
            ) {
              this.weixinUploadFailures.delete(wc.id);
              this.weixinRemoteUploadAt.set(wc.id, Date.now());
            }
            diagnostic = {
              type: params.type,
              args,
            };
          } else if (method === "Runtime.exceptionThrown")
            diagnostic = params.exceptionDetails;
          else if (method === "Log.entryAdded") diagnostic = params.entry;
          else if (method === "Network.loadingFailed") diagnostic = params;
          else if (method === "Network.requestWillBeSent") {
            const request = params.request || {};
            const requestMethod = String(request.method || "");
            const url = String(request.url || "");
            const postData = String(request.postData || "");
            if (/\/uploadpartdfs(?:\?|$)/.test(url))
              this.weixinUploadActivityAt.set(wc.id, Date.now());
            if (/\/post\/post_create(?:\?|$)/.test(url))
              this.weixinPostCreateRequested.add(wc.id);
            if (/UploadFileSuccess/.test(postData) && /videoFileType/.test(postData)) {
              this.weixinUploadFailures.delete(wc.id);
              this.weixinRemoteUploadAt.set(wc.id, Date.now());
            }
            if (requestMethod && requestMethod !== "GET") {
              const relevant =
                /(?:post|publish|create|finderassistant|finderassistance|mmfinderassistant|cgi-bin)/i.test(
                  url,
                );
              if (relevant)
                weixinDiagnosticRequests.set(String(params.requestId), {
                  method: requestMethod,
                  url,
                });
              diagnostic = {
                requestId: params.requestId,
                method: requestMethod,
                url: redactWeixinDiagnostic(url, 4000),
                relevant,
                postData: /\/uploadpartdfs(?:\?|$)/.test(url)
                  ? undefined
                  : redactWeixinDiagnostic(request.postData),
              };
            }
          } else if (
            method === "Network.webSocketFrameSent" ||
            method === "Network.webSocketFrameReceived"
          ) {
            const payload = String(params.response?.payloadData || "");
            if (
              /(?:post|publish|create|finderassistant|mmfinderassistant|300002|errcode)/i.test(
                payload,
              )
            )
              diagnostic = {
                requestId: params.requestId,
                opcode: params.response?.opcode,
                payloadData: redactWeixinDiagnostic(payload),
              };
          }
          else if (
            method === "Network.responseReceived" &&
            (params.response?.status >= 400 ||
              weixinDiagnosticRequests.has(String(params.requestId)))
          ) {
            const request = weixinDiagnosticRequests.get(
              String(params.requestId),
            );
            diagnostic = {
              requestId: params.requestId,
              method: request?.method,
              url: redactWeixinDiagnostic(params.response.url, 4000),
              status: params.response.status,
              statusText: params.response.statusText,
              mimeType: params.response.mimeType,
            };
            if (request)
              void wc.debugger
                .sendCommand("Network.getResponseBody", {
                  requestId: params.requestId,
                })
                .then((result: { body?: string; base64Encoded?: boolean }) =>
                  writeBrowserLog(
                    "weixin-network-response " +
                      JSON.stringify({
                        requestId: params.requestId,
                        method: request.method,
                        url: redactWeixinDiagnostic(request.url, 4000),
                        status: params.response.status,
                        base64Encoded: result.base64Encoded,
                        body: redactWeixinDiagnostic(result.body),
                      }),
                  ),
                )
                .catch((error) =>
                  writeBrowserLog(
                    "weixin-network-response-error " +
                      JSON.stringify({
                        requestId: params.requestId,
                        url: redactWeixinDiagnostic(request.url, 4000),
                        error: String(error),
                      }),
                  ),
                );
            if (request && /\/post\/post_create(?:\?|$)/.test(request.url))
              void wc.debugger
                .sendCommand("Network.getResponseBody", {
                  requestId: params.requestId,
                })
                .then((result: { body?: string }) => {
                  const body = String(result.body || "");
                  let parsed: any;
                  try {
                    parsed = JSON.parse(body);
                  } catch {}
                  this.weixinPostCreateResults.set(wc.id, {
                    ok: Number(parsed?.errCode) === 0,
                    errCode: Number.isFinite(Number(parsed?.errCode))
                      ? Number(parsed.errCode)
                      : undefined,
                    body: redactWeixinDiagnostic(body, 4000),
                  });
                  void writeBrowserLog(
                    "weixin-post-create-result " +
                      JSON.stringify({
                        ok: Number(parsed?.errCode) === 0,
                        errCode: parsed?.errCode,
                        body: redactWeixinDiagnostic(body, 4000),
                      }),
                  );
                })
                .catch(() => undefined);
          } else if (method === "Network.loadingFinished") {
            const request = weixinDiagnosticRequests.get(String(params.requestId));
            if (request && /\/uploadpartdfs(?:\?|$)/.test(request.url))
              this.weixinUploadActivityAt.set(wc.id, Date.now());
            if (request && /\/post\/post_list(?:\?|$)/.test(request.url))
              void wc.debugger
                .sendCommand("Network.getResponseBody", {
                  requestId: params.requestId,
                })
                .then((result: { body?: string }) => {
                  const titles = extractWeixinPostListTitles(
                    String(result.body || ""),
                  );
                  if (titles.length) this.weixinPostListTitles.set(wc.id, titles);
                  void writeBrowserLog(
                    "weixin-post-list-cdp-evidence " +
                      JSON.stringify({ titles: titles.slice(0, 80) }).slice(
                        0,
                        12000,
                      ),
                  );
                })
                .catch(() => undefined);
          }
          if (diagnostic !== undefined)
            void writeBrowserLog(
              "weixin-runtime " +
                method +
                " " +
                redactWeixinDiagnostic(JSON.stringify(diagnostic)),
            );
        };
        wc.debugger.on("message", weixinDiagnosticListener);
      }
      void writeBrowserLog(
        "publish-loaded account=" +
          account.id +
          " url=" +
          wc.getURL() +
          " ua=" +
          wc.getUserAgent(),
      );
      await sleep(2500);
      const initialLogin = await this.getLoginState(account, wc);
      if (!initialLogin.loggedIn) {
        await this.updateAccount(account.id, { loginStatus: "logged_out" });
        return {
          status: "manual_required" as const,
          message:
            builtin.meta.name +
            "登录已失效，请在账号管理重新扫码登录",
        };
      }
      await this.flushAccountSession(account.id, "publish-login-check");
      await this.updateAccount(account.id, {
        loginStatus: "logged_in",
        ...(initialLogin.name ? { name: initialLogin.name } : {}),
      });
      if (account.platform === "xiaohongshu") {
        // 小红书发布接口请求体取证：确认"声明原创"是否随发布请求提交
        xhsNetworkListener = await this.installPublishRequestProbe(
          wc,
          "xiaohongshu",
        );
      }
      if (account.platform === "kuaishou") {
        // 快手上传链路取证：2026-12-23 实证任务卡在 0%「上传中」直至超时，
        // 记录上传前置/分片/身份验证请求的成败与挂起项，便于定位根因
        const probe = await this.installKuaishouNetworkProbe(wc);
        if (probe) {
          kuaishouNetworkListener = probe.listener;
          kuaishouProbeState = probe.state;
        }
      }
      if (
        (account.platform === "weixin" || account.platform === "bilibili") &&
        process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_DRAFT_ID === draft.id
      ) {
        await progress("opening", "正在检查平台后台，防止重复发布");
        const existing = await this.verifyPublishedTitle(
          wc,
          account.platform,
          draft.title,
          20000,
        );
        if (existing.ok)
          return {
            status: "success" as const,
            message:
              builtin.meta.name + "后台已存在完整目标标题：" +
              draft.title + "，未重复发布",
          };
        await wc
          .loadURL(builtin.meta.publishUrl)
          .catch((error) => {
            if (!/ERR_ABORTED/.test(String(error))) throw error;
          });
        await sleep(3000);
      }
      if (account.platform === "bilibili") {
        const initialPage = await wc
          .executeJavaScript(
            "(()=>JSON.stringify({url:location.href,body:(document.body?.innerText||'').slice(0,2000)}))()",
          )
          .catch(() => "");
        void writeBrowserLog(
          "bilibili-page-initial " + String(initialPage).slice(0, 3200),
        );
        const hasStaleDraft = await wc
          .executeJavaScript(
            "(()=>{const a=" +
              kwJson("bilibili", "staleDraftPromptWords") +
              ";const b=" +
              kwJson("bilibili", "staleDraftConfirmWords") +
              ";const t=document.body?.innerText||'';return a.some(w=>t.includes(w))&&b.some(w=>t.includes(w))})()",
          )
          .catch(() => false);
        if (hasStaleDraft) {
          const discarded = await this.waitAndClickButton(
            wc,
            getKeywords("bilibili", "staleDraftDismissButtons"),
            12000,
            false,
          );
          if (!discarded)
            throw new Error(
              "Bilibili stale draft prompt could not be dismissed",
            );
          await sleep(1800);
        }
        // B站会把上次未提交的稿件静默恢复成分P（2026-11-04 Strata 实证：
        // 连续三轮分P 1→2→3 累积，恢复稿卡在"上传中"会让立即投稿永久
        // 无效）。上传前清掉已恢复的分P条目
        const restoredCleanup = await builtin.cleanupUploadPage?.(
          wc,
          "restored",
        );
        if (restoredCleanup)
          void writeBrowserLog(
            "bilibili-restored-p-cleanup " +
              JSON.stringify(restoredCleanup).slice(0, 3000),
          );
        if (restoredCleanup && (restoredCleanup.clicked ?? 0) > 0)
          await sleep(2500);
      }
      await progress("uploading", "正在等待平台上传控件");
      let videoNodeId = 0;
      if (builtin.uploadVideo) {
        videoNodeId = await builtin.uploadVideo(
          wc,
          draft.mediaPaths[0],
          this.platformUploadHost(),
        );
      } else if (account.platform === "weixin") {
        const inputs = await this.waitForFileInputs(wc, 60000);
        const videoInput =
          inputs.find((input) => /video/i.test(input.accept)) || inputs[0];
        if (!videoInput) throw new Error("视频号上传控件不存在");
        await writeBrowserLog(
          "weixin-file-inputs " + JSON.stringify(inputs).slice(0, 10000),
        );
        // Weixin's uploader may render a transparent drop zone whose click
        // does not open a native chooser in a background window. Binding the
        // file directly to the actual input is deterministic and still
        // dispatches the platform's normal change event below.
        await this.setFileInput(wc, videoInput.nodeId, [draft.mediaPaths[0]]);
        await wc.executeJavaScript(
          "(()=>{for(const input of document.querySelectorAll('input[type=file]')){input.dispatchEvent(new Event('change',{bubbles:true}));input.dispatchEvent(new Event('input',{bubbles:true}))}return true})()",
        ).catch(() => undefined);
        videoNodeId = videoInput.nodeId;
      } else {
        // 页面是 SPA：publish-loaded 只代表 loadURL 完成，上传控件要等
        // 前端渲染完才出现（2026-10-28 实证：快手 63 秒、B站 2 秒即报
        // "找不到上传控件"，均为页面未渲染完）。这里先等控件出现。
        const inputs = await this.waitForFileInputs(wc, 60000);
        // 平台侧错误页（"应用加载失败，请刷新重试"）是否出现过、自动刷新
        // 了几次：用于把失败消息说清楚 —— 2026-11-12 快手实证：外壳正常、
        // 内容区整段挂掉（版权 footer 都在，非登录/风控），3 轮 reload 全部
        // 无效，属平台侧故障；旧消息"未找到视频上传控件（页面可能未加载完
        // 或已改版）"会让用户误以为是工具坏了。
        let spaBrokenRounds = 0;
        let spaBrokenSeen = false;
        if (!inputs.length) {
          // 再给几次机会：等待页面出现任何上传相关元素（最多 90 秒）。
          // SPA 内层出现"应用加载失败，请刷新重试"时（2026-11-04 快手
          // 实证：外壳正常、内容区加载失败，干等必然超时），自动重载恢复。
          // 2026-11-05 用户批次实证：单次重载后内层仍失败，需要多轮重载
          // （每轮之间留出渲染窗口，避免连续 reload 打断加载）。
          // 2026-11-12 快手实证：平台侧故障持续时 3 轮（40 秒内打完）
          // 太急，故障未恢复就放弃 —— 放宽到 6 轮、间隔 20 秒。
          let reloaded = 0;
          let lastReloadAt = 0;
          // 连续空白轮数：必须放在循环外计数（放循环内=每轮重置=判定
          // 永不生效，与 douyinNoVideoSince 同款作用域陷阱）
          let blankRounds = 0;
          for (let wait = 0; wait < 75; wait += 2) {
            await sleep(2000);
            const retryInputs = await this.waitForFileInputs(wc, 1000);
            if (retryInputs.length) {
              inputs.push(...retryInputs);
              break;
            }
            const broken = await wc
              .executeJavaScript(
                "(()=>{const kw=" +
                  kwJson(account.platform, "spaLoadFailedWords") +
                  ";const t=document.body?.innerText||'';return kw.some(w=>t.includes(w))})()",
              )
              .catch(() => false);
            if (broken) spaBrokenSeen = true;
            // 空白页也算加载失败：2026-11-26 08:26 批实证——抖音
            // content/upload 页重试时 body 完全空白（innerText 空、
            // 0 inputs、readyState complete）持续 2.5 分钟，旧逻辑
            // 只认"应用加载失败"文案，空白页不重载，干等到超时报
            // 「上传按钮不存在」。SPA 渲染静默失败时页面就是空的。
            // 连续 10 轮（约 20 秒）空白才判定，避免误杀正常渲染中。
            const blank = await wc
              .executeJavaScript(
                "document.readyState==='complete'&&(document.body?.innerText||'').trim().length<5",
              )
              .catch(() => false);
            if (blank) blankRounds += 1;
            else blankRounds = 0;
            if ((broken || blankRounds >= 10) &&
              reloaded < 6 &&
              Date.now() - lastReloadAt > 20000
            ) {
              reloaded += 1;
              spaBrokenRounds = reloaded;
              lastReloadAt = Date.now();
              await writeBrowserLog(
                "spa-app-load-failed-reload " +
                  account.platform +
                  " round=" +
                  reloaded +
                  " url=" +
                  wc.getURL(),
              );
              try {
                wc.reload();
              } catch {
                // 窗口可能已销毁，忽略
              }
            }
          }
        }
        if (!inputs.length && account.platform === "douyin") {
          await this.chooseFileFromButton(wc, "douyin", draft.mediaPaths[0]);
          videoNodeId = -1;
        } else {
          if (!inputs.length) {
            const login = await this.getLoginState(account, wc);
            if (!login.loggedIn) {
              return {
                status: "manual_required" as const,
                message:
                  builtin.meta.name +
                  "账号登录已失效（当前停在登录页），请在应用内打开该平台重新登录后，再点重新发布",
              };
            }
            // 上传控件始终未出现：落盘页面快照供取证
            const snapshot = await wc
              .executeJavaScript(
                "(()=>JSON.stringify({url:location.href,title:document.title,body:(document.body?.innerText||'').slice(0,3000)}))()",
              )
              .catch(() => "诊断失败");
            await writeBrowserLog(
              "upload-control-missing " +
                account.platform +
                " spaBroken=" +
                String(spaBrokenSeen) +
                " reloads=" +
                String(spaBrokenRounds) +
                " " +
                String(snapshot).slice(0, 3200),
            );
            if (spaBrokenSeen) {
              // 平台自己的内层应用挂了（外壳正常、非登录/风控）：
              // 2026-11-12 快手实证，属平台侧故障，等恢复后重发即可
              return {
                status: "manual_required" as const,
                message:
                  builtin.meta.name +
                  "平台页面内层应用加载失败（平台侧故障，已自动刷新 " +
                  String(spaBrokenRounds) +
                  " 次未恢复，页面快照已记录到日志）。这不是本工具的问题，请稍后点重新发布",
              };
            }
            return {
              status: "manual_required" as const,
              message:
                "未找到视频上传控件（页面可能未加载完或已改版，页面快照已记录到日志）",
            };
          }
          const videoInput =
            inputs.find((x) => /video/i.test(x.accept)) ||
            inputs.find((x) => !/image/i.test(x.accept)) ||
            inputs[0];
          if (!videoInput) throw new Error("Video upload control not found");
          videoNodeId = videoInput.nodeId;
          if (account.platform === "kuaishou") {
            // 快手上传器会把 getPreInfo 返回的 uploadToken/endpoints 按文件内容
            // 缓存到 localStorage（ks_uploader.metadata.*，7 天有效）。上次失败
            // 残留的旧令牌/域名会让再次上传卡在 0%，选文件前先清掉
            const cleared = (await wc
              .executeJavaScript(
                "(()=>{try{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i)||'';if(/^ks_uploader\\.metadata/.test(k))keys.push(k)}keys.forEach(k=>localStorage.removeItem(k));return JSON.stringify({cleared:keys.length})}catch(error){return JSON.stringify({error:String(error)})}})()",
              )
              .catch((error) => "诊断失败：" + String(error))) as string;
            void writeBrowserLog(
              "kuaishou-uploader-cache-cleared " +
                String(cleared).slice(0, 500),
            );
          }
          await this.setFileInput(wc, videoNodeId, [draft.mediaPaths[0]]);
        }
      }
      await progress("uploading", "\u6b63\u5728\u4e0a\u4f20\u89c6\u9891");
      const editorReady = await this.waitForEditor(
        wc,
        account.platform,
        120000,
      );
      if (!editorReady) throw new Error("视频已选择，但未进入平台编辑页面");
      if (account.platform === "bilibili") {
        const uploadDeadline = Date.now() + 240000;
        let uploadFinished = false;
        while (Date.now() < uploadDeadline) {
          const uploadState = await wc.executeJavaScript(
            "(()=>{const titleKw=" +
              kwJson("bilibili", "titleHints") +
              ";const declKw=" +
              kwJson("bilibili", "declarationPlaceholders") +
              ";const anchorKw=" +
              kwJson("bilibili", "uploadAnchorWords") +
              ";const failedKw=" +
              kwJson("bilibili", "uploadFailedWords") +
              ";const editorKw=" +
              kwJson("bilibili", "uploadPollEditorWords") +
              ";const doneKw=" +
              kwJson("bilibili", "uploadPollDoneWords") +
              ";const uploadingKw=" +
              kwJson("bilibili", "uploadPollingWords") +
              ";const landingKw=" +
              kwJson("bilibili", "uploadLandingWords") +
              ";const visible=e=>!!e&&e.offsetParent!==null;const fields=[...document.querySelectorAll('input,textarea,[contenteditable=true]')].filter(visible);const title=fields.find(e=>titleKw.some(w=>(e.getAttribute('placeholder')||'').includes(w)));const declaration=fields.find(e=>declKw.some(w=>(e.getAttribute('placeholder')||'').includes(w)));const anchors=[title,declaration,fields.find(e=>anchorKw.some(w=>(e.parentElement?.innerText||'').includes(w)))].filter(Boolean);const root=anchors[0]?.closest('form,[class*=upload],[class*=投稿],[class*=editor]')||anchors[0]?.parentElement;const text=(root?.innerText||anchors.map(e=>e?.parentElement?.innerText||'').join('\\n')||'').slice(0,12000);const failed=failedKw.some(w=>text.includes(w));const editorReady=!!title||!!declaration||editorKw.some(w=>text.includes(w));const completed=!failed&&(editorReady||doneKw.some(w=>text.includes(w)));const uploading=!completed&&uploadingKw.some(w=>text.includes(w));const landing=landingKw.some(w=>(document.body?.innerText||'').includes(w))&&!editorReady;return{completed,uploading,failed,landing,text}})()",
          );
          if (uploadState.failed) throw new Error("B站平台返回视频上传失败");
          // Only positive completion evidence counts. The old
          // `!uploading → completed` shortcut mistook an upload that never
          // started (or was silently dropped back to the landing page) for a
          // finished upload and marched on to a guaranteed timeout.
          if (uploadState.completed) {
            uploadFinished = true;
            break;
          }
          if (uploadState.landing) {
            // The page fell back to the video-select screen after the file
            // injection; re-drive the upload instead of timing out later.
            await writeBrowserLog("bilibili-upload-landing-retry");
            await builtin.uploadVideo?.(
              wc,
              draft.mediaPaths[0],
              this.platformUploadHost(),
            );
          }
          await sleep(2000);
        }
        if (!uploadFinished)
          throw new Error("B站视频上传未在等待时间内完成，请检查平台处理状态");
      }
      if (account.platform !== "douyin")
        await this.fillContent(wc, draft, account.platform);
      if (account.platform === "bilibili") {
        await wc.executeJavaScript(
          "window.scrollTo(0,document.documentElement.scrollHeight);true",
        ).catch(() => undefined);
        // The declaration control is mounted lazily after the editor settles.
        // Open its visible label first so the input exists before scanning the
        // flattened CDP document.
        await this.clickSmallestByText(
          wc,
          getKeywords("bilibili", "declarationOptions"),
        ).catch(() => false);
        await sleep(1200);
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await wc.debugger.sendCommand("DOM.enable");
        const flat = await wc.debugger.sendCommand("DOM.getFlattenedDocument", {
          depth: -1,
          pierce: true,
        });
        const textareaCandidates = [] as Array<{
          backendNodeId: number;
          area: number;
        }>;
        for (const node of flat.nodes as Array<{
          nodeId: number;
          backendNodeId?: number;
          nodeName: string;
        }>) {
          if (node.nodeName !== "TEXTAREA") continue;
          const backendNodeId = node.backendNodeId || node.nodeId;
          try {
            const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
              backendNodeId,
            });
            const quad = (model.model.border ||
              model.model.content) as number[];
            const area =
              (Math.max(quad[0], quad[2], quad[4], quad[6]) -
                Math.min(quad[0], quad[2], quad[4], quad[6])) *
              (Math.max(quad[1], quad[3], quad[5], quad[7]) -
                Math.min(quad[1], quad[3], quad[5], quad[7]));
            if (area > 100) textareaCandidates.push({ backendNodeId, area });
          } catch {}
        }
        textareaCandidates.sort((a, b) => b.area - a.area);
        const textareaNode = textareaCandidates[0];
        if (textareaNode) {
          const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
            backendNodeId: textareaNode.backendNodeId,
          });
          const objectId = resolved.object?.objectId;
          if (objectId) {
            await wc.debugger.sendCommand("Runtime.callFunctionOn", {
              objectId,
              functionDeclaration:
                'function(value){const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;setter?setter.call(this,value):this.value=value;this.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));this.dispatchEvent(new Event("change",{bubbles:true}));this.dispatchEvent(new Event("blur",{bubbles:true}));return this.value}',
              arguments: [{ value: draft.description }],
              returnByValue: true,
            });
            await sleep(800);
          }
        }
        const declarationPlaceholders = getKeywords(
          "bilibili",
          "declarationInputPlaceholders",
        );
        let declarationDom = await wc.debugger.sendCommand(
          "DOM.getFlattenedDocument",
          { depth: -1, pierce: true },
        );
        const declarationAll = declarationDom.nodes as Array<{
          nodeId: number;
          backendNodeId?: number;
          parentId?: number;
          nodeName: string;
          attributes?: string[];
        }>;
        const declarationMap = new Map(
          declarationAll.map((node) => [node.nodeId, node]),
        );
        let declarationInputs = [] as Array<{
          nodeId: number;
          backendNodeId: number;
          x: number;
          y: number;
          area: number;
        }>;
        const collectDeclarationInputs = async (all: typeof declarationAll) => {
        const map = new Map(all.map((node) => [node.nodeId, node]));
        const collected = [] as typeof declarationInputs;
        for (const node of all.filter(
          (node) => node.nodeName === "INPUT",
        )) {
          const attrs = node.attributes || [];
          const values = new Map<string, string>();
          for (let index = 0; index < attrs.length; index += 2)
            values.set(attrs[index], attrs[index + 1] || "");
          if (!declarationPlaceholders.includes(values.get("placeholder") || ""))
            continue;
          let hidden = false,
            current: typeof node | undefined = node;
          for (
            let depth = 0;
            current && depth < 8;
            depth++,
              current = current.parentId
                ? map.get(current.parentId)
                : undefined
          ) {
            const joined = (current.attributes || []).join(" ");
            if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(joined))
              hidden = true;
          }
          if (hidden) continue;
          try {
            const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
              nodeId: node.nodeId,
            });
            const quad = (model.model.border ||
              model.model.content) as number[];
            const xs = [quad[0], quad[2], quad[4], quad[6]],
              ys = [quad[1], quad[3], quad[5], quad[7]],
              width = Math.max(...xs) - Math.min(...xs),
              height = Math.max(...ys) - Math.min(...ys);
            if (width > 10 && height > 10)
              collected.push({
                nodeId: node.nodeId,
                backendNodeId: node.backendNodeId || node.nodeId,
                x: xs.reduce((sum, value) => sum + value, 0) / 4,
                y: ys.reduce((sum, value) => sum + value, 0) / 4,
                area: width * height,
              });
          } catch {}
        }
        return collected;
        };
        declarationInputs = await collectDeclarationInputs(declarationAll);
        for (let attempt = 0; !declarationInputs.length && attempt < 12; attempt++) {
          await sleep(800);
          declarationDom = await wc.debugger.sendCommand(
            "DOM.getFlattenedDocument",
            { depth: -1, pierce: true },
          );
          declarationInputs = await collectDeclarationInputs(
            declarationDom.nodes as typeof declarationAll,
          );
        }
        declarationInputs.sort((a, b) => b.area - a.area);
        const declarationInput = declarationInputs[0];
        if (!declarationInput) {
          await writeBrowserLog(
            "bilibili declaration input not found; continuing with platform default",
          );
        } else {
        const declarationResolvedBefore = await wc.debugger.sendCommand(
          "DOM.resolveNode",
          { backendNodeId: declarationInput.backendNodeId },
        );
        if (declarationResolvedBefore.object?.objectId)
          await wc.debugger.sendCommand("Runtime.callFunctionOn", {
            objectId: declarationResolvedBefore.object.objectId,
            functionDeclaration:
              'function(){this.scrollIntoView({block:"center",inline:"nearest"});return true}',
            returnByValue: true,
          });
        await sleep(800);
        const declarationModel = await wc.debugger.sendCommand(
          "DOM.getBoxModel",
          { backendNodeId: declarationInput.backendNodeId },
        );
        const declarationQuad = (declarationModel.model.border ||
          declarationModel.model.content) as number[];
        const declarationXs = [
            declarationQuad[0],
            declarationQuad[2],
            declarationQuad[4],
            declarationQuad[6],
          ],
          declarationYs = [
            declarationQuad[1],
            declarationQuad[3],
            declarationQuad[5],
            declarationQuad[7],
          ];
        const declarationX =
            declarationXs.reduce((sum, value) => sum + value, 0) / 4,
          declarationY =
            declarationYs.reduce((sum, value) => sum + value, 0) / 4;
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: declarationX,
          y: declarationY,
        });
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: declarationX,
          y: declarationY,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await sleep(100);
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: declarationX,
          y: declarationY,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        await sleep(900);
        const declarationOptions = getKeywords("bilibili", "declarationOptions");
        let declarationClick = await this.clickSmallestByText(
          wc,
          declarationOptions[0],
        );
        await sleep(900);
        const declarationResolved = await wc.debugger.sendCommand(
          "DOM.resolveNode",
          { backendNodeId: declarationInput.backendNodeId },
        );
        let declarationValue = "";
        if (declarationResolved.object?.objectId) {
          const valueResult = await wc.debugger.sendCommand(
            "Runtime.callFunctionOn",
            {
              objectId: declarationResolved.object.objectId,
              functionDeclaration: 'function(){return this.value||""}',
              returnByValue: true,
            },
          );
          declarationValue = valueResult.result?.value || "";
        }
        if (!declarationValue) {
          declarationClick = await this.clickButtonByText(
            wc,
            [declarationOptions[0]],
            false,
          );
          await sleep(1000);
          const refreshed = await wc.debugger.sendCommand(
            "DOM.getFlattenedDocument",
            { depth: -1, pierce: true },
          );
          for (const node of refreshed.nodes as typeof declarationAll) {
            if (node.nodeName !== "INPUT") continue;
            const attrs = node.attributes || [];
            if (!attrs.some((attr) => declarationPlaceholders.includes(attr)))
              continue;
            const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
              backendNodeId: node.backendNodeId || node.nodeId,
            });
            if (!resolved.object?.objectId) continue;
            const state = await wc.debugger.sendCommand("Runtime.callFunctionOn", {
              objectId: resolved.object.objectId,
              functionDeclaration: 'function(){return{value:this.value||"",visible:this.getClientRects().length>0,context:(this.parentElement?.innerText||"").slice(0,1200)}}',
              returnByValue: true,
            });
            await writeBrowserLog("bilibili-declaration-state " + JSON.stringify(state.result?.value));
            if (state.result?.value?.visible && state.result.value.value) {
              declarationValue = state.result.value.value;
              break;
            }
          }
        }
        // 上游根因修复（2026-11-06 Gemini 批次实证）：原下拉坐标点击
        // 常设不上值，日志 bilibili-declaration-state value:"" 连续为空，
        // 提交时平台报"请添加创作声明"并拒绝投稿。统一走
        // selectBilibiliDeclaration 的隐藏 li 点击（force 主动补选）
        if (!declarationValue) {
          const ensured = await this.selectBilibiliDeclaration(wc, true);
          if (ensured.value) {
            declarationValue = ensured.value;
            declarationClick = true;
          }
        }
        if (!declarationClick || !declarationValue)
          await writeBrowserLog(
            "bilibili declaration selection unavailable; continuing with platform default " +
              JSON.stringify({
                declarationClick,
                declarationValue,
                declarationInput: { x: declarationX, y: declarationY },
              }),
          );
        }
        wc.sendInputEvent({ type: "mouseMove", x: 680, y: 785 });
        wc.sendInputEvent({
          type: "mouseDown",
          x: 680,
          y: 785,
          button: "left",
          clickCount: 1,
        });
        await sleep(100);
        wc.sendInputEvent({
          type: "mouseUp",
          x: 680,
          y: 785,
          button: "left",
          clickCount: 1,
        });
        await sleep(200);
        await wc.debugger.sendCommand("Input.insertText", {
          text: draft.description,
        });
        await sleep(800);
        if (draft.coverPath) {
          const cover = await this.uploadBilibiliCover(
            wc,
            draft.coverPath,
            videoNodeId,
          );
          if (!cover.ok) {
            await writeBrowserLog(
              "bilibili-cover-failed " +
                JSON.stringify({ mode: cover.mode, reason: cover.reason }),
            );
            throw new Error(
              "B站封面上传失败：" + (cover.reason || "未知原因"),
            );
          }
          await writeBrowserLog("bilibili-cover-uploaded mode=" + cover.mode);
        }
      }
      if (account.platform === "douyin") {
        await sleep(1200);
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await wc.debugger.sendCommand("DOM.enable");
        // 发布 API 取证监听：必须在页面加载完成后挂载，且每次 CDP 调用都要
        // 有超时护栏，任何一步挂起都不能让整个发布任务永远卡住。
        douyinNetworkListener = await this.installDouyinNetworkProbe(wc);
        const douyinFlat = await wc.debugger.sendCommand(
          "DOM.getFlattenedDocument",
          { depth: -1, pierce: true },
        );
        const douyinNodes = douyinFlat.nodes as Array<{
          nodeId: number;
          backendNodeId?: number;
          nodeName: string;
          attributes?: string[];
        }>;
        const readAttrs = (node: (typeof douyinNodes)[number]) => {
          const result = new Map<string, string>(),
            attrs = node.attributes || [];
          for (let index = 0; index < attrs.length; index += 2)
            result.set(attrs[index], attrs[index + 1] || "");
          return result;
        };
        const visibleArea = async (node: (typeof douyinNodes)[number]) => {
          try {
            const backendNodeId = node.backendNodeId || node.nodeId;
            const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
              backendNodeId,
            });
            const quad = (model.model.border ||
              model.model.content) as number[];
            return {
              backendNodeId,
              area:
                (Math.max(quad[0], quad[2], quad[4], quad[6]) -
                  Math.min(quad[0], quad[2], quad[4], quad[6])) *
                (Math.max(quad[1], quad[3], quad[5], quad[7]) -
                  Math.min(quad[1], quad[3], quad[5], quad[7])),
            };
          } catch {
            return undefined;
          }
        };
        const titleCandidates = [] as Array<{
          backendNodeId: number;
          area: number;
        }>;
        const editorCandidates = [] as Array<{
          backendNodeId: number;
          area: number;
        }>;
        const douyinTitleHints = getKeywords("douyin", "douyinTitleHints");
        for (const node of douyinNodes) {
          const attrs = readAttrs(node);
          const geometry = await visibleArea(node);
          if (!geometry || geometry.area < 100) continue;
          if (
            node.nodeName === "INPUT" &&
            douyinTitleHints.some((word) =>
              (attrs.get("placeholder") || "").includes(word),
            )
          )
            titleCandidates.push(geometry);
          if (attrs.get("contenteditable") === "true")
            editorCandidates.push(geometry);
        }
        titleCandidates.sort((a, b) => b.area - a.area);
        editorCandidates.sort((a, b) => b.area - a.area);
        const typeInto = async (backendNodeId: number, text: string) => {
          const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
            backendNodeId,
          });
          const objectId = resolved.object?.objectId;
          if (objectId)
            await wc.debugger.sendCommand("Runtime.callFunctionOn", {
              objectId,
              functionDeclaration:
                'function(){if(this instanceof HTMLInputElement||this instanceof HTMLTextAreaElement){const prototype=this instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;const setter=Object.getOwnPropertyDescriptor(prototype,"value")?.set;setter?setter.call(this,""):this.value=""}else{this.innerHTML="";this.textContent=""}this.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"deleteContentBackward"}));this.dispatchEvent(new Event("change",{bubbles:true}));return true}',
              returnByValue: true,
            });
          await wc.debugger.sendCommand("DOM.focus", { backendNodeId });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "a",
            code: "KeyA",
            windowsVirtualKeyCode: 65,
            modifiers: 2,
          });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "rawKeyDown",
            key: "Backspace",
            code: "Backspace",
            windowsVirtualKeyCode: 8,
          });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Backspace",
            code: "Backspace",
            windowsVirtualKeyCode: 8,
          });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "a",
            code: "KeyA",
            windowsVirtualKeyCode: 65,
            modifiers: 2,
          });
          await wc.debugger.sendCommand("Input.insertText", { text });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "keyDown",
            key: "Tab",
            code: "Tab",
            windowsVirtualKeyCode: 9,
          });
          await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
            type: "keyUp",
            key: "Tab",
            code: "Tab",
            windowsVirtualKeyCode: 9,
          });
          await sleep(700);
        };
        if (!titleCandidates[0] || !editorCandidates[0])
          throw new Error("未找到抖音真实标题或简介控件");
        const douyinExpectedTitle = Array.from(draft.title)
          .slice(0, 30)
          .join("");
        await typeInto(titleCandidates[0].backendNodeId, douyinExpectedTitle);
        await typeInto(editorCandidates[0].backendNodeId, draft.description);
        const douyinFilled = await wc.executeJavaScript(
          "(()=>{const hints=" +
            kwJson("douyin", "douyinTitleHints") +
            ";const title=[...document.querySelectorAll('input')].find(e=>hints.some(w=>(e.placeholder||'').includes(w)));const editor=[...document.querySelectorAll('[contenteditable=true]')].find(e=>e.offsetParent!==null);return{title:title?.value||'',description:editor?.textContent||''}})()",
        );
        if (
          douyinFilled.title !== douyinExpectedTitle ||
          !douyinFilled.description.includes(draft.description)
        )
          throw new Error(
            "抖音真实输入未生效：" +
              JSON.stringify({
                ...douyinFilled,
                expectedTitle: douyinExpectedTitle,
              }),
          );
        const size = await wc.executeJavaScript(
          "(()=>({width:innerWidth,height:innerHeight}))()",
        );
        const x = Math.round(size.width * 0.525),
          y = Math.round(size.height * 0.655);
        wc.sendInputEvent({ type: "mouseMove", x, y });
        wc.sendInputEvent({
          type: "mouseDown",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await sleep(100);
        wc.sendInputEvent({
          type: "mouseUp",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await sleep(2000);
      }
      if (account.platform === "toutiao") {
        await this.clickButtonByText(
          wc,
          getKeywords("toutiao", "coverDialogConfirmWords"),
        );
        await sleep(800);
      }
      if (account.platform === "toutiao") {
        await progress("uploading", "头条视频上传中，等待上传完成");
        const toutiaoUploadTracker = new PublishUploadTracker({
          platform: "toutiao",
          baseTimeoutMs: 600000,
          fileSizeBytes: videoStat.size,
        });
        const toutiaoVideoReady = await this.waitForPublishReady(
          wc,
          "toutiao",
          600000,
          {
            tracker: toutiaoUploadTracker,
            onNotice: (status, message) => progress(status, message),
          },
        );
        if (!toutiaoVideoReady)
          throw new Error(
            "头条视频上传完成超时（" +
              toutiaoUploadTracker.failureDetail() +
              "）",
          );
        // Toutiao replaces the form after video processing completes. Re-apply
        // the title after that rerender so the final publish request does not
        // restore the original over-30-character draft title.
        await this.fillContent(wc, draft, "toutiao", {
          toutiaoStrict: true,
        });
      }
      if (
        draft.coverPath &&
        (account.platform === "douyin" || account.platform === "toutiao")
      ) {
        if (account.platform === "toutiao") {
          try {
          // 自测钩子：强制复现用户环境的封面死路（帧不出图、本地页签
          // 无 input、chooser 不弹），用于真实验证"跳过封面继续发布"
          // 兜底分支，仅在显式设置环境变量时生效
          const coverForceFail =
            process.env.MULTIPUBLISH_TOUTIAO_COVER_FORCE_FAIL === "1";
          // 精确钩子：强制封面走"本地上传 → chooser"路径（本机常规
          // 自测常直接找到 image input 而绕开 chooser，等于没验证）
          const coverForceChooser =
            process.env.MULTIPUBLISH_TOUTIAO_COVER_FORCE_CHOOSER === "1";
          const coverBefore = await wc
            .executeJavaScript(
              "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';return JSON.stringify({url:location.href,body:(document.body?.innerText||'').slice(-14000),controls:[...document.querySelectorAll('button,[role=button],a,input,textarea,[contenteditable=true],div,span,label')].filter(visible).map(e=>({tag:e.tagName,text:(e.textContent||'').trim().slice(0,240),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder'),type:e.getAttribute('type'),disabled:!!e.disabled,cls:String(e.className||'').slice(0,180)})).filter(e=>e.text||e.aria||e.title||e.placeholder).slice(-400)})})()",
            )
            .catch(() => "");
          void writeBrowserLog("toutiao-cover-before " + coverBefore.slice(0, 18000));
          const openCoverModal = async () =>
            (await wc
              .executeJavaScript(
                "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const e=[...document.querySelectorAll('.xigua-poster-editor .fake-upload-trigger,.xigua-poster-editor [class*=upload-trigger]')].find(visible);if(!e)return false;(e.closest('button,[role=button]')||e).click();return true})()",
              )
              .catch(() => false)) ||
            (await this.clickButtonByText(
              wc,
              getKeywords("toutiao", "coverEntryWords"),
              false,
              false,
            ));
          const coverModalOpened = await openCoverModal();
          if (!coverModalOpened) throw new Error("未找到头条上传封面入口");
          await sleep(1200);
          let localCoverInput =
            coverForceFail || coverForceChooser
              ? undefined
              : await this.waitForMatchingFileInput(
                  wc,
                  "image",
                  2500,
                  [videoNodeId],
                );
          let confirmedViaFrame = false;
          // 帧卡死逃生通道里已通过 chooser 预先设置封面图时为 true，
          // 末尾的 setFileInput/chooseFileFromButton 需要跳过
          let localCoverPreSet = false;
          if (!localCoverInput) {
            // The editor opens on 封面截取 with a default video frame already
            // selected. Confirming that frame satisfies the required cover
            // without any file upload, so prefer it over hunting for a
            // local-upload file control the dialog may not expose.
            // 弹窗打开后常停在"解析中"（视频帧解析），此时点下一步无效——
            // 必须先等解析完成（2026-11-03 实证：解析中直接点下一步后
            // 确认按钮永远不出现）
            const waitParsingDone = async () => {
              for (let wait = 0; wait < 25; wait++) {
                const parsing = await wc
                  .executeJavaScript(
                    "(()=>{const re=new RegExp(" +
                      kwSrcJson("toutiao", "coverParseWords") +
                      ");return re.test(document.body?.innerText||'')})()",
                  )
                  .catch(() => false);
                if (!parsing) return true;
                await sleep(1000);
              }
              return false;
            };
            await waitParsingDone();
            // 帧时间显示 00:00 说明弹窗里的视频帧还没渲染出来，此时点
            // 下一步只会原地不动（2026-11-04 两批实证）。先等 video 元素
            // duration>0 或弹窗内出现非 00:00 的时间；44 秒仍未就绪就关
            // 弹窗重开一次再等 30 秒——重开后播放器会重新拉流。
            const probeFrameReady = async () =>
              (await wc
                .executeJavaScript(
                  "(()=>{const videos=[...document.querySelectorAll('video')].filter(v=>v.getClientRects?.().length>0);const vInfo=videos.map(v=>({rs:v.readyState,dur:Number.isFinite(v.duration)?Math.round(v.duration*10)/10:-1,err:v.error?v.error.code:0}));if(videos.some(v=>Number.isFinite(v.duration)&&v.duration>0&&v.readyState>=1))return{ready:true,why:'video',vInfo};const dialogs=[...document.querySelectorAll('[class*=modal],[class*=Modal],[class*=dialog],[class*=Dialog],[role=dialog]')].map(e=>e.innerText||'').join('\\n');const times=(dialogs.match(/\\d{1,2}:\\d{2}/g)||[]).slice(0,8);const nonzero=times.filter(t=>t!=='00:00'&&t!=='0:00');if(nonzero.length>0)return{ready:true,why:'time',vInfo,times};const body=document.body?.innerText||'';const pair=body.match(/(\\d{1,2}):(\\d{2})\\s*\\/\\s*(\\d{1,2}):(\\d{2})/);if(pair&&(pair[1]!=='00'||pair[2]!=='00'||pair[3]!=='00'||pair[4]!=='00'))return{ready:true,why:'player',vInfo,pair:pair[0]};return{ready:false,why:'none',vInfo,times,dialog:dialogs.slice(0,300)}})()",
                )
                .catch(() => ({ ready: false, why: "error", vInfo: [] }))) as {
                ready: boolean;
                why: string;
                vInfo: Array<{ rs: number; dur: number; err: number }>;
                times?: string[];
                dialog?: string;
              };
            let frameReady = await probeFrameReady();
            let frameWaits = 0;
            // 帧时间 00:00 且弹窗无 video 元素（vInfo:[]）说明封面帧
            // 是服务端缩略图，要等平台把视频转码完才会出图（2026-11-06
            // 文心批次实证：44 秒 + 重开再等 30 秒全 miss，弹窗内帧始终
            // 00:00）。等待窗口放宽到 120 秒，给转码留足时间
            while (!frameReady.ready && frameWaits < (coverForceFail ? 1 : 25)) {
              frameWaits++;
              await sleep(2000);
              frameReady = await probeFrameReady();
            }
            if (!frameReady.ready) {
              await writeBrowserLog(
                "toutiao-cover-frame-stuck " +
                  JSON.stringify(frameReady).slice(0, 2000),
              );
              // 逃生通道：切"本地上传"页签用草稿封面图，完全绕开帧截取。
              // 部分视频的帧始终不渲染（2026-11-04 MIT 视频实证：关弹窗
              // 重开后仍 00:00，点下一步原地不动），此时本地封面图是唯一
              // 可靠路径
              if (draft.coverPath && !coverForceFail) {
                const localTab = await this.clickButtonByText(
                  wc,
                  getKeywords("toutiao", "coverLocalTabWords"),
                  false,
                  false,
                );
                await writeBrowserLog(
                  "toutiao-cover-local-tab " + String(localTab),
                );
                if (localTab) {
                  await sleep(1500);
                  localCoverInput = coverForceChooser
                    ? undefined
                    : await this.waitForMatchingFileInput(
                        wc,
                        "image",
                        8000,
                        [videoNodeId],
                      );
                  await writeBrowserLog(
                    "toutiao-cover-local-input " +
                      String(!!localCoverInput),
                  );
                  if (!localCoverInput && !coverForceChooser) {
                    // 放宽一轮：平台动态创建的图片 input accept 可能为空
                    // 或 ".jpg,.png"，waitForMatchingFileInput("image")
                    // 认不出；多给 15 秒枚举所有非视频 file input
                    // （2026-11-07 Ling 批次 local-input false 实证）
                    const deadline = Date.now() + 15000;
                    while (Date.now() < deadline && !localCoverInput) {
                      const all = await this.getFileInputs(wc).catch(() => []);
                      const hit = all.find(
                        (i) =>
                          i.nodeId !== videoNodeId && !/video/i.test(i.accept),
                      );
                      if (hit) localCoverInput = hit;
                      else await sleep(700);
                    }
                    await writeBrowserLog(
                      "toutiao-cover-wide-input " +
                        String(!!localCoverInput),
                    );
                  }
                  if (!localCoverInput) {
                    // 页签里没有裸露的 image input（2026-11-04 Strata 批次
                    // 实证 local-input false）：点页签内的上传按钮，走
                    // chooser 拦截直接设置封面图
                    try {
                      if (
                        process.env.MULTIPUBLISH_TOUTIAO_COVER_FORCE_DROP ===
                        "1"
                      )
                        throw new Error("自测：强制 chooser 失败以验证 drop 注入");
                      // insideDialog: 只在封面弹窗容器内找可信点击目标。
                      // 2026-11-25 Ling 批次实证：不限定时"上传封面"命中
                      // 弹窗外的外层按钮（460,442），可信点击把刚打开的
                      // 弹窗又关掉，chooser 永远不弹，封面链路全灭
                      await this.chooseFileFromButton(
                        wc,
                        getKeywords("toutiao", "coverLocalChooserButtons"),
                        draft.coverPath,
                        { insideDialog: true },
                      );
                      localCoverPreSet = true;
                      await writeBrowserLog(
                        "toutiao-cover-local-chooser true",
                      );
                      await sleep(1500);
                      const chooserApplied = await wc
                        .executeJavaScript(
                          "(()=>{const re=new RegExp(" +
                            kwSrcJson("toutiao", "coverAppliedWords") +
                            ");return re.test(document.body?.innerText||'')})()",
                        )
                        .catch(() => false);
                      await writeBrowserLog(
                        "toutiao-cover-chooser-applied " +
                          String(chooserApplied),
                      );
                    } catch (chooserError) {
                      await writeBrowserLog(
                        "toutiao-cover-local-chooser false " +
                          String(chooserError).slice(0, 300),
                      );
                      // chooser 也不弹时改用 DataTransfer/drop 注入，
                      // 完全不依赖 input 与用户手势
                      const dropped = await builtin.capabilities.dropCover?.(
                        wc,
                        draft.coverPath,
                      );
                      if (dropped) {
                        localCoverPreSet = true;
                        await writeBrowserLog(
                          "toutiao-cover-drop-pre-set true",
                        );
                      } else {
                        localCoverInput = await this.waitForMatchingFileInput(
                          wc,
                          "image",
                          4000,
                          [videoNodeId],
                        );
                      }
                    }
                  }
                }
              }
              if (!localCoverInput && !coverForceFail && !localCoverPreSet) {
                // 本地通道不可用才走原重开逻辑；chooser 已成功设置封面
                // 时绝不能重开弹窗，否则刚上传的封面会被冲掉
                // （2026-11-07 chooser 修复后自测实证）
                const closed = await this.clickButtonByText(
                  wc,
                  getKeywords("toutiao", "coverCancelWords"),
                  false,
                  false,
                );
                if (!closed)
                  await wc
                    .executeJavaScript(
                      "(()=>{const cancelWords=" +
                        kwJson("toutiao", "coverCancelWords") +
                        ";const e=[...document.querySelectorAll('[class*=close],[class*=Close],[aria-label]')].filter(e=>e.getClientRects?.().length>0).find(e=>/close/i.test(String(e.className||''))||cancelWords.some(w=>(e.getAttribute('aria-label')||'').includes(w)));if(!e)return false;e.click();return true})()",
                    )
                    .catch(() => false);
                await sleep(2500);
                const reopened = await openCoverModal();
                await writeBrowserLog(
                  "toutiao-cover-modal-reopen " + String(reopened),
                );
                if (reopened) {
                  await sleep(1500);
                  await waitParsingDone();
                  // 重开后播放器重新拉流，同样给 120 秒等转码出图
                  //（2026-11-06 文心批次实证：重开后只等 30 秒即放弃，
                  // 帧仍 00:00，点下一步原地不动导致封面硬失败）
                  for (let wait = 0; wait < 25; wait++) {
                    frameReady = await probeFrameReady();
                    if (frameReady.ready) break;
                    await sleep(2000);
                  }
                }
              }
            }
            await writeBrowserLog(
              "toutiao-cover-frame-ready " +
                JSON.stringify(frameReady).slice(0, 800),
            );
            if (localCoverInput) {
              // 已切到本地上传页签并找到图片控件：直接走本地封面图路径
              //（下方 else 分支负责 setFileInput + 下一步）
            } else {
            const frameNext = await this.clickButtonByText(
              wc,
              getKeywords("toutiao", "coverNextWords"),
              true,
              true,
            );
            await writeBrowserLog(
              "toutiao-cover-frame-next " + String(frameNext),
            );
            if (frameNext) {
              confirmedViaFrame = true;
              // 自纠错：封面帧未就绪时（帧时间显示 00:00，2026-11-04 实证）
              // 点下一步弹窗会原地不动。每轮点完检查是否出现确认按钮，
              // 未前进就再点下一步，最多 10 轮（转码可能在重试期间完成，
              // 2026-11-06 文心批次实证帧就绪普遍晚于弹窗打开 2 分钟以上）
              for (let retry = 0; retry < (coverForceFail ? 2 : 5); retry++) {
                await sleep(3000);
                const confirmVisible = await wc
                  .executeJavaScript(
                    "(()=>{const applied=" +
                      kwJson("toutiao", "coverAppliedWords") +
                      ";const confirms=" +
                      kwJson("toutiao", "coverConfirmWords") +
                      ";const t=document.body?.innerText||'';return applied.some(w=>t.includes(w))||t.split(/\\r?\\n/).some(line=>confirms.includes(line.trim()))})()",
                  )
                  .catch(() => false);
                if (confirmVisible) break;
                const nextAgain = await this.clickButtonByText(
                  wc,
                  getKeywords("toutiao", "coverNextWords"),
                  true,
                  true,
                );
                if (!nextAgain) break;
              }
              await sleep(1500);
              await waitParsingDone();
            } else {
              const localUploadOpened = await this.clickButtonByText(
                wc,
                getKeywords("toutiao", "coverLocalActionWords"),
                false,
                false,
              );
              if (!localUploadOpened) {
                const semanticOpened = await wc
                  .executeJavaScript(
                    "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const re=new RegExp(" +
                      kwSrcJson("toutiao", "coverLocalSemanticWords") +
                      ");const nodes=all(document).filter(visible);const target=nodes.filter(e=>{const s=((e.textContent||'')+' '+(e.getAttribute('aria-label')||'')+' '+(e.getAttribute('title')||'')).trim();return re.test(s)&&e.children.length<8}).sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height})[0];if(!target)return false;target.click();return true})()",
                  )
                  .catch(() => false);
                if (!semanticOpened)
                  throw new Error("未找到头条本地上传封面页签");
              }
              localCoverInput = await this.waitForMatchingFileInput(
                wc,
                "image",
                15000,
                [videoNodeId],
              );
            }
            }
          }
          if (confirmedViaFrame) {
            await sleep(1000);
          } else {
            if (localCoverInput)
              await this.setFileInput(wc, localCoverInput.nodeId, [
                draft.coverPath,
              ]);
            else if (!localCoverPreSet)
              await this.chooseFileFromButton(
                wc,
                getKeywords("toutiao", "coverLocalChooseWords"),
                draft.coverPath,
              );
            await sleep(1800);
            await this.clickButtonByText(
              wc,
              getKeywords("toutiao", "coverNextWords"),
              true,
              true,
            );
            await sleep(1000);
          }
          let editorConfirmed = coverForceFail
            ? false
            : await this.clickButtonByText(
                wc,
                getKeywords("toutiao", "coverConfirmWords"),
                true,
                true,
              );
          if (!editorConfirmed && confirmedViaFrame && !coverForceFail) {
            await sleep(1200);
            editorConfirmed = await this.clickButtonByText(
              wc,
              (() => {
                const words = getKeywords("toutiao", "coverConfirmWords");
                return words.length > 1 ? [...words.slice(1), words[0]] : words;
              })(),
              true,
              true,
            );
          }
          if (!editorConfirmed) throw new Error("未找到头条封面编辑确认按钮");
          await sleep(1000);
          const finalConfirmVisible = await wc
            .executeJavaScript(
              "(()=>{const re=new RegExp(" +
                kwSrcJson("toutiao", "coverPendingConfirmWords") +
                ");return re.test(document.body?.innerText||'')})()",
            )
            .catch(() => false);
          if (finalConfirmVisible) {
            const finalConfirmed = await this.clickButtonByText(
              wc,
              getKeywords("toutiao", "coverFinalConfirmWords"),
              false,
              true,
            );
            if (!finalConfirmed) throw new Error("未找到头条封面二次确认按钮");
          }
          const coverDeadline = Date.now() + 30000;
          let coverReady = false;
          while (Date.now() < coverDeadline) {
            await sleep(1000);
            const confirmStillVisible = await wc
              .executeJavaScript(
                "(()=>{const re=new RegExp(" +
                  kwSrcJson("toutiao", "coverPendingConfirmWords") +
                  ");return re.test(document.body?.innerText||'')})()",
              )
              .catch(() => false);
            if (confirmStillVisible)
              await this.clickButtonByText(
                wc,
                getKeywords("toutiao", "coverFinalConfirmWords"),
                false,
                true,
              );
            coverReady = await wc
              .executeJavaScript(
                "(()=>{const visible=e=>!!e&&e.offsetParent!==null;const pageText=document.body?.innerText||'';if(new RegExp(" +
                  kwSrcJson("toutiao", "coverEditingWords") +
                  ").test(pageText))return false;const fieldLabels=" +
                  kwJson("toutiao", "coverFieldLabelWords") +
                  ";const promptRe=new RegExp(" +
                  kwSrcJson("toutiao", "coverPromptWords") +
                  ");const appliedRe=new RegExp(" +
                  kwSrcJson("toutiao", "coverAppliedWords") +
                  ");const labels=[...document.querySelectorAll('div,span,label')].filter(e=>visible(e)&&fieldLabels.includes((e.textContent||'').trim()));for(const label of labels){let root=label.parentElement;for(let depth=0;root&&depth<7;depth++,root=root.parentElement){const text=(root.textContent||'').trim();if(!promptRe.test(text))continue;const visual=[...root.querySelectorAll('img,canvas')].some(visible)||[...root.querySelectorAll('*')].some(e=>visible(e)&&getComputedStyle(e).backgroundImage!=='none');if(visual||appliedRe.test(text))return true}}return false})()",
              )
              .catch(() => false);
            if (coverReady) break;
          }
          if (!coverReady) {
            const coverDiagnostics = await wc
              .executeJavaScript(
                "(()=>JSON.stringify({buttons:[...document.querySelectorAll('button,[role=button]')].filter(e=>e.offsetParent!==null).map(e=>(e.textContent||'').trim()).filter(Boolean).slice(-50),dialogs:[...document.querySelectorAll('[role=dialog],[class*=modal],[class*=dialog]')].filter(e=>e.offsetParent!==null).map(e=>(e.textContent||'').trim()).filter(Boolean).slice(-20),body:(document.body?.innerText||'').slice(-5000)}))()",
              )
              .catch(() => "");
            void writeBrowserLog(
              "toutiao-cover-not-ready " +
                (coverDiagnostics ? coverDiagnostics.slice(0, 6000) : ""),
            );
          }
          } catch (error) {
            // 2026-11-06 Gemini 批次实证：封面帧永远不出图（服务端缩略图
            // vInfo:[] / 00:00），本地上传页签无匹配 input、chooser 不弹，
            // 弹窗里再怎么重试都不可能出现确认按钮。此前直接 throw 会让
            // 整批硬失败，而页面文案只是"清晰美观的封面有利于推荐"——
            // 封面并非强制项。最后一搏注入封面图，随后关弹窗继续提交，
            // 由平台与后台验真决定成败，不再卡死在封面这一步。
            const coverFailureState = await wc
              .executeJavaScript(
                "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const nodes=[...document.querySelectorAll('button,[role=button],a,input,textarea,[contenteditable=true],div,span,label')].filter(visible);return JSON.stringify({url:location.href,body:(document.body?.innerText||'').slice(-12000),controls:nodes.map(e=>({tag:e.tagName,text:(e.textContent||'').trim().slice(0,300),aria:e.getAttribute('aria-label'),title:e.getAttribute('title'),placeholder:e.getAttribute('placeholder'),type:e.getAttribute('type'),disabled:!!e.disabled,cls:String(e.className||'').slice(0,200)})).filter(e=>e.text||e.aria||e.title||e.placeholder).slice(-300)})})()",
              )
              .catch(() => "");
            void writeBrowserLog(
              "toutiao-cover-skipped " +
                String(error).slice(0, 4000) +
                " state=" +
                coverFailureState.slice(0, 16000),
            );
            if (draft.coverPath)
              await builtin.capabilities.injectCover?.(
                wc,
                draft.coverPath,
                videoNodeId,
                this.platformFileHost(),
              );
            // 关掉封面弹窗，避免遮罩挡住发布按钮（2026-11-07 Ripple
            // 批次实证：只点"取消/关闭"后弹窗可能仍在，发布点击打在
            // 遮罩上、无 toast、后台无新作品）。多级兜底 + 回读验证
            await this.clickButtonByText(
              wc,
              getKeywords("toutiao", "coverCancelWords"),
              false,
              false,
            );
            await wc
              .executeJavaScript(
                "(()=>{const cancelWords=" +
                  kwJson("toutiao", "coverCancelWords") +
                  ";const e=[...document.querySelectorAll('[class*=close],[class*=Close],[aria-label]')].filter(e=>e.getClientRects?.().length>0).find(e=>/close/i.test(String(e.className||''))||cancelWords.some(w=>(e.getAttribute('aria-label')||'').includes(w)));if(!e)return false;e.click();return true})()",
              )
              .catch(() => false);
            await sleep(800);
            const modalText =
              "(()=>{const re=new RegExp(" +
              kwSrcJson("toutiao", "coverModalWords") +
              ");return re.test(document.body?.innerText||'')})()";
            let modalOpen = (await wc
              .executeJavaScript(modalText)
              .catch(() => false)) as boolean;
            if (modalOpen) {
              if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
              for (const type of ["keyDown", "keyUp"])
                await wc.debugger
                  .sendCommand("Input.dispatchKeyEvent", {
                    type,
                    key: "Escape",
                    code: "Escape",
                    windowsVirtualKeyCode: 27,
                    nativeVirtualKeyCode: 27,
                  })
                  .catch(() => undefined);
              await sleep(800);
              modalOpen = (await wc
                .executeJavaScript(modalText)
                .catch(() => false)) as boolean;
              if (modalOpen)
                await wc
                  .executeJavaScript(
                    "(()=>{const re=new RegExp(" +
                      kwSrcJson("toutiao", "coverModalLocalWords") +
                      ");const d=[...document.querySelectorAll('[class*=modal],[class*=Modal],[role=dialog]')].filter(e=>e.getClientRects?.().length>0&&re.test(e.innerText||''));for(const e of d)e.style.display='none';return d.length})()",
                  )
                  .catch(() => 0);
            }
            await sleep(1000);
            // 自动设置封面的所有路径都失败：不再静默"继续发布"假装成功
            // （用户批次实证跳过封面根本发不出去），也不弹窗口打扰用户
            // （2026-11-07 用户明确反馈"怎么弹一堆窗口，不要瞎改"）。
            // 直接给出明确失败原因，任务快速结束，不空等 3 分钟。
            await writeBrowserLog(
              "toutiao-cover-automation-failed modalOpen=" +
                String(modalOpen),
            );
            throw new Error(
              "头条封面自动设置失败（弹窗无可用图片控件且无法关闭）。请点重新发布重试，或用『打开发布页』手动设置封面",
            );
          }
        } else {
          const nearbyCover =
            account.platform === "douyin"
              ? await this.findFileInputNearText(
                  wc,
                  getKeywords("douyin", "coverPickTexts"),
                )
              : undefined;
          const refreshed = await this.getFileInputs(wc);
          const coverInput =
            nearbyCover ||
            refreshed.find(
              (x) => /image/i.test(x.accept) && x.nodeId !== videoNodeId,
            );
          if (coverInput)
            await this.setFileInput(wc, coverInput.nodeId, [draft.coverPath]);
          else {
            const uploaded = await this.uploadFileByActions(
              wc,
              draft.coverPath,
              "image",
              getKeywords("douyin", "coverChooseActions"),
              [videoNodeId],
              30000,
            );
            if (!uploaded)
              throw new Error(
                account.platform === "douyin"
                  ? "未找到抖音封面上传控件"
                  : "未找到封面上传控件",
              );
          }
          if (account.platform === "douyin") {
            await sleep(4000);
            const x = 841,
              y = 585;
            wc.sendInputEvent({ type: "mouseMove", x, y });
            wc.sendInputEvent({
              type: "mouseDown",
              x,
              y,
              button: "left",
              clickCount: 1,
            });
            await sleep(120);
            wc.sendInputEvent({
              type: "mouseUp",
              x,
              y,
              button: "left",
              clickCount: 1,
            });
            await sleep(2500);
          }
        }
      }
      await progress("uploading", "视频上传中，等待平台处理");
      const publishTimeout = publishUploadTimeout(account.platform);
      const uploadTracker = new PublishUploadTracker({
        platform: account.platform,
        baseTimeoutMs: publishTimeout,
        fileSizeBytes: videoStat.size,
      });
      const waitOptions: PublishReadyWaitOptions = {
        tracker: uploadTracker,
        onNotice: (status, message) => progress(status, message),
      };
      let ready = false;
      if (account.platform === "weixin") {
        for (let attempt = 1; attempt <= 3 && !ready; attempt++) {
          let retryReason: "connection" | "stalled" | null = null;
          try {
            ready = await this.waitForPublishReady(
              wc,
              account.platform,
              publishTimeout,
              waitOptions,
            );
            if (
              !ready &&
              attempt < 3 &&
              uploadTracker.latest?.reason === "stalled"
            )
              retryReason = "stalled";
          } catch (error) {
            if (
              attempt >= 3 ||
              !/视频号视频分片上传连接失败/.test(String(error))
            )
              throw error;
            retryReason = "connection";
          }
          if (!ready && retryReason) {
            await progress(
              "uploading",
              retryReason === "stalled"
                ? `视频号上传停滞，正在自动重试（${attempt}/2）`
                : `视频号上传连接失败，正在自动重试（${attempt}/2）`,
            );
            this.weixinUploadFailures.delete(wc.id);
            this.weixinRemoteUploadAt.delete(wc.id);
            this.weixinUploadActivityAt.delete(wc.id);
            uploadTracker.markRetry();
            const retryInputs = await this.waitForFileInputs(wc, 20000);
            const retryInput =
              retryInputs.find((input) => /video/i.test(input.accept)) ||
              retryInputs[0];
            if (!retryInput) throw new Error("视频号重试时未找到上传控件");
            await this.setFileInput(wc, retryInput.nodeId, [videoPath]);
            await sleep(1500);
          }
        }
      } else if (builtin.waitForPublishReady) {
        ready = await builtin.waitForPublishReady(
          wc,
          publishTimeout,
          waitOptions,
        );
      } else {
        ready = await this.waitForPublishReady(
          wc,
          account.platform,
          publishTimeout,
          waitOptions,
        );
      }
      if (!ready) {
        const douyinDiagnostics =
          account.platform === "douyin"
            ? await wc
                .executeJavaScript(
                  "(()=>JSON.stringify({url:location.href,fields:[...document.querySelectorAll('input,textarea,[contenteditable=true]')].map(e=>{const r=e.getBoundingClientRect();return{tag:e.tagName,type:e.type||'',placeholder:e.getAttribute('placeholder')||'',contenteditable:e.getAttribute('contenteditable'),value:typeof e.value==='string'?e.value:(e.textContent||''),visible:!!e.offsetParent,rect:{x:r.x,y:r.y,width:r.width,height:r.height},html:(e.outerHTML||'').slice(0,800)}}),buttons:[...document.querySelectorAll('button,[role=button]')].map(e=>({text:(e.textContent||'').trim(),disabled:!!e.disabled,ariaDisabled:e.getAttribute('aria-disabled'),visible:!!e.offsetParent})).filter(e=>e.visible).slice(-80),body:(document.body?.innerText||'').slice(0,12000)}))()",
                )
                .catch((error) => "诊断失败：" + String(error))
            : "";
        // 小红书/其他平台失败时同样落盘页面快照：没有证据就无法区分
        // "视频没处理完"还是"平台改版/校验弹窗"。按钮同时收集 div/span：
        // 快手等平台按钮不是 <button>，旧快照只有空文本无法定位
        const progressProbeWords = JSON.stringify([
          ...new Set([
            ...getKeywords(account.platform, "uploadingWords"),
            ...getKeywords(account.platform, "uploadFailedWords"),
            "上传完成",
            "重新上传",
            "%",
          ]),
        ]);
        const genericDiagnostics =
          account.platform === "douyin"
            ? ""
            : await wc
                .executeJavaScript(
                  `(() => {
                    const progressWords = ${progressProbeWords};
                    const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
                    const text = (e) => (e.textContent || "").trim();
                    const buttons = [...document.querySelectorAll("button,[role=button],a,div,span")]
                      .filter((e) => vis(e) && e.children.length < 3 && text(e).length > 0 && text(e).length <= 16)
                      .map((e) => ({ tag: e.tagName, text: text(e).slice(0, 24), disabled: !!e.disabled || e.getAttribute("aria-disabled") === "true" || /disabled/.test(String(e.className || "")) }))
                      .filter((item, index, list) => list.findIndex((other) => other.text === item.text) === index)
                      .slice(-40);
                    const alerts = [...new Set(
                      [...document.querySelectorAll("[role=alert],[class*=error],[class*=toast],[class*=message]")]
                        .filter(vis)
                        .map((e) => text(e).slice(0, 120))
                        .filter(Boolean),
                    )].slice(-10);
                    const progress = [...new Set(
                      (document.body?.innerText || "").split("\\n")
                        .map((line) => line.trim())
                        .filter((line) => line && line.length <= 60 && progressWords.some((word) => line.includes(word))),
                    )].slice(-12);
                    const iframes = [...document.querySelectorAll("iframe")].map((f) => String(f.src || "")).filter(Boolean).slice(0, 8);
                    const dialogs = [...new Set(
                      [...document.querySelectorAll("[role=dialog],[class*=modal],[class*=dialog]")]
                        .filter(vis)
                        .map((e) => text(e).slice(0, 200))
                        .filter(Boolean),
                    )].slice(-4);
                    return JSON.stringify({ url: location.href, buttons, alerts, progress, iframes, dialogs, body: (document.body?.innerText || "").slice(0, 3200) });
                  })()`,
                )
                .catch((error) => "诊断失败：" + String(error));
        if (genericDiagnostics)
          await writeBrowserLog(
            "publish-not-ready " +
              account.platform +
              " " +
              String(genericDiagnostics).slice(0, 9000),
          );
        if (account.platform === "kuaishou" && kuaishouProbeState) {
          kuaishouNetSummaryLogged = true;
          const summary = JSON.stringify({
            pending: [...kuaishouProbeState.pending.values()].map((item) => ({
              method: item.method,
              url: item.url,
              elapsedMs: Date.now() - item.startedAt,
              status: item.status,
            })),
            events: kuaishouProbeState.events.slice(-40),
          });
          await writeBrowserLog("kuaishou-net-summary " + summary.slice(0, 9000));
        }
        const kuaishouPendingNote =
          account.platform === "kuaishou" &&
          kuaishouProbeState &&
          kuaishouProbeState.pending.size
            ? "；卡住的请求：" +
              [...kuaishouProbeState.pending.values()]
                .slice(0, 3)
                .map((item) => item.method + " " + item.url)
                .join("、")
            : "";
        const uploadDetail = uploadTracker.failureDetail();
        await writeBrowserLog(
          "publish-upload-watchdog-stop " +
            JSON.stringify({
              platform: account.platform,
              detail: uploadDetail,
              reason: uploadTracker.latest?.reason,
            }),
        );
        throw new Error(
          account.platform === "xiaohongshu"
            ? "小红书真实发布按钮持续禁用，请检查视频处理、标题、正文、封面或平台校验提示（页面快照已记录到日志）；" +
                uploadDetail
            : "等待视频上传完成超时（" +
                uploadDetail +
                "）" +
                kuaishouPendingNote +
                (douyinDiagnostics
                  ? "；抖音控件诊断：" + douyinDiagnostics
                  : ""),
        );
      }
      if (
        account.platform === "bilibili" ||
        account.platform === "kuaishou" ||
        account.platform === "douyin"
      ) {
        await wc.executeJavaScript(
          "window.scrollTo(0,document.documentElement.scrollHeight);true",
        );
        await sleep(1200);
      }
      // 定时发布（平台原生）：视频上传到编辑页后设置"定时发布"并填时间，
      // 由平台到点发布，本地无需常驻定时器。2026-11-23 只读探针取证：
      // 抖音编辑页「发布设置 → 发布时间」含两个 checkbox 样式单选：
      //   label.radio-d4zkru 文本"立即发布"(value=0,checked) /"定时发布"(value=1)
      // 选中定时后出现 input.semi-input[placeholder="日期和时间"]
      //   [format="yyyy-MM-dd HH:mm"]，默认值为 2 小时后
      // 平台限制文案："支持2小时后及14天内的定时发布"
      // 小红书（2026-11-23 取证）：「更多设置 → 定时发布」开关
      //   .custom-switch-switch .d-switch-simulator（unchecked→checked），
      //   打开后出现时间控件。注意 .custom-switch-icon 只是图标不是开关。
      // 快手（2026-11-23 取证）：「发布设置 → 发布时间」antd radio
      //   label.ant-radio-wrapper 文本"立即发布"(value=1,checked)/"定时发布"
      //   (value=2)，选中后 input[placeholder="选择日期时间"] 从 readonly
      //   变为可编辑（上传未完成时为 readonly），格式 YYYY-MM-DD HH:mm。
      let scheduleNotes: string[] = [];
      // 定时设置是否成功：成功后平台不会把作品立即放进"已发布"列表
      // （在"待发布/定时任务"里），因此后续验真逻辑不同（见下方分支）。
      let scheduleSetOk = false;
      if (
        draft.scheduledAt &&
        builtin.capabilities.schedule &&
        builtin.setSchedule
      ) {
        const result = await builtin.setSchedule(wc, draft.scheduledAt);
        scheduleNotes = [result.note];
        await writeBrowserLog(
          "schedule-set platform=" +
            account.platform +
            " " +
            JSON.stringify({ scheduledAt: draft.scheduledAt, ...result }),
        );
        if (!result.ok)
          throw new Error(
            builtin.meta.name +
              "定时发布设置失败：" +
              result.note,
          );
        scheduleSetOk = true;
      } else if (draft.scheduledAt) {
        scheduleNotes = ["该平台定时发布尚未实现，本次已按立即发布处理"];
        await writeBrowserLog(
          "schedule-unsupported platform=" +
            account.platform +
            " scheduledAt=" +
            draft.scheduledAt,
        );
      }
      // 声明类选项的勾选结果直接写进任务消息：用户能在界面上看到
      // "原创已勾选"还是"未找到控件"，不再需要靠猜。
      const declarationNotes: string[] = [];
      if (draft.declareOriginal && builtin.capabilities.declareOriginal) {
        if (account.platform === "douyin") {
          // 实测（2026-10-26 多轮多 frame 扫描）：抖音网页版创作者中心
          // 发布页没有任何"声明原创"开关——抖音的原创标识由平台根据内容
          // 自动判定打标，不提供网页端手动声明入口
          declarationNotes.push(
            "抖音网页版发布页无声明原创开关（原创标识由平台自动判定，可在抖音App作品页查看）",
          );
        } else {
          const result = await this.ensureCheckboxByText(
            wc,
            account.platform,
            getKeywords(account.platform, "originalCheckboxWords"),
            "declare-original " + account.platform,
          );
          if (result.ok && result.checked)
            declarationNotes.push("已勾选声明原创");
          else if (result.ok)
            declarationNotes.push("声明原创开关已处于勾选状态");
          else
            declarationNotes.push(
              "未找到声明原创控件（账号可能无原创声明权益）",
            );
          if (account.platform === "xiaohongshu") {
            // 原创声明的权威生效方式：发布请求体注入。2026-10-28 取证：
            // 手动勾选原创的发布请求 common.business_binds 内含
            // optionRelationList=[{type:"ORIGINAL_STATEMENT",...}]，而自动
            // 勾选即使开关 DOM 已 checked，React 受控状态也不进 payload。
            // 因此拦截 v2/note 请求改写 business_binds（同视频号标题补丁
            // 模式），不依赖任何 UI 控件。bizId 取自用户手动发布的真实请求。
            const originalPatch =
              "((flag)=>{try{if(window.__multipublishOriginalPatch)return 'already';" +
              "const patchBody=(flag)=>(body)=>{if(!flag||typeof body!=='string')return body;" +
              "try{const data=JSON.parse(body);const binds=data&&data.common&&data.common.business_binds;" +
              "if(typeof binds!=='string')return body;const parsed=JSON.parse(binds);" +
              "if(!Array.isArray(parsed.optionRelationList))parsed.optionRelationList=[];" +
              "if(!parsed.optionRelationList.some(o=>o&&o.type==='ORIGINAL_STATEMENT')){" +
              "parsed.optionRelationList.push({type:'ORIGINAL_STATEMENT',relationList:[{bizType:'ORIGINAL_STATEMENT',bizId:'62b2da320000000019022923',extraInfo:'{}'}]})}" +
              "data.common.business_binds=JSON.stringify(parsed);return JSON.stringify(data)}catch{return body}};" +
              "const patch=patchBody(flag);" +
              "const fetch0=window.fetch;window.fetch=(input,init)=>{const url=typeof input==='string'?input:input&&input.url||'';" +
              "if(/web_api\\/sns\\/v2\\/note(\\?|$)/.test(url)&&init&&typeof init.body==='string')init={...init,body:patch(init.body)};" +
              "return fetch0.call(window,input,init)};" +
              "const open0=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(method,url){this.__mpUrl=String(url);return open0.apply(this,arguments)};" +
              "const send0=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.send=function(body){if(/web_api\\/sns\\/v2\\/note(\\?|$)/.test(this.__mpUrl||''))body=patch(body);return send0.call(this,body)};" +
              "window.__multipublishOriginalPatch=true;return 'installed'}catch(error){return String(error)}})(true)";
            const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
            const patchResults = await Promise.all(
              frames.map((frame) =>
                frame
                  .executeJavaScript(originalPatch)
                  .catch((error) => String(error)),
              ),
            );
            await writeBrowserLog(
              "xhs-original-patch frames=" +
                frames.length +
                " " +
                JSON.stringify(patchResults),
            );
            declarationNotes.push("已注入原创声明到发布请求");
          }
        }
      }
      // 抖音同步发布（头条/番茄/懂车帝）已整体移除（2026-10-28 用户确认）：
      // 头条由应用直发，同步会重复发布；旧草稿残留的 douyinSyncTargets
      // 一律忽略，不再执行任何同步勾选。
      if (account.platform === "weixin") {
        // Install the request patch before the trusted mouse event. The page
        // builds post_create asynchronously after the click, so installing it
        // afterwards races the platform and can leave the editor unchanged.
        const titlePatch =
          "((fullTitle)=>{try{if(window.__multipublishPostPatch)return true;const shortTitle=Array.from(fullTitle).slice(0,12).join('');const patchBody=body=>{if(typeof body!=='string')return body;try{const data=JSON.parse(body);if(data?.objectDesc){data.objectDesc.mpTitle=shortTitle;data.objectDesc.shortTitle=[{shortTitle}];}return JSON.stringify(data)}catch{return body}};const fetch0=window.fetch;window.fetch=(input,init)=>{const url=typeof input==='string'?input:input?.url||'';if(/post\\/post_create/.test(url)&&init?.body)init={...init,body:patchBody(init.body)};return fetch0.call(window,input,init)};const open0=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(method,url){this.__multipublishUrl=String(url);return open0.apply(this,arguments)};const send0=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.send=function(body){if(/post\\/post_create/.test(this.__multipublishUrl||''))body=patchBody(body);return send0.call(this,body)};window.__multipublishPostPatch=true;return true}catch(error){return String(error)}})(" +
          JSON.stringify(draft.title) +
          ")";
        const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
        await Promise.all(
          frames.map((frame) => frame.executeJavaScript(titlePatch).catch(() => undefined)),
        );
        await writeBrowserLog(
          "weixin-post-request-patch frames=" + String(frames.length),
        );
      }
      await progress("publishing", "正在提交发布");
      let clicked = false,
        clickDiagnostics = "";
      if (account.platform === "xiaohongshu") {
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await wc.debugger.sendCommand("DOM.enable");
        const flattened = await wc.debugger.sendCommand(
          "DOM.getFlattenedDocument",
          { depth: -1, pierce: true },
        );
        const nodes = flattened.nodes as Array<{
          nodeId: number;
          parentId?: number;
          nodeName: string;
          nodeValue?: string;
          attributes?: string[];
          backendNodeId?: number;
        }>;
        const byId = new Map(nodes.map((node) => [node.nodeId, node]));
        const buttonIds = new Set<number>();
        // 定时发布时按钮文本变成"定时发布"/"预约发布"，只匹配"发布"
        // 会导致 buttonPoints=[] → mouse-fallback 盲点坐标、平台从未收到
        // 提交（2026-11-24 用户批次实证）。扩展匹配集合。
        const xhsSubmitTexts = scheduleSetOk
          ? getKeywords("xiaohongshu", "xhsScheduleSubmitButtons")
          : getKeywords("xiaohongshu", "publishButtons");
        for (const textNode of nodes.filter(
          (node) =>
            node.nodeName === "#text" &&
            xhsSubmitTexts.includes((node.nodeValue || "").trim()),
        )) {
          let current: typeof textNode | undefined = textNode;
          while (
            current &&
            !/^(BUTTON|DIV|SPAN|A)$/.test(current.nodeName) &&
            current.parentId
          )
            current = byId.get(current.parentId);
          // 定时开关本身也是"定时发布"文本，排除 switch/radio/label 容器
          let excluded = false;
          if (current) {
            let p: typeof current | undefined = current;
            for (let d = 0; d < 5 && p; d++) {
              const cls = (p.attributes || []).join(" ");
              if (/custom-switch|d-switch|ant-radio-wrapper|role=switch|<label/.test(cls)) {
                excluded = true;
                break;
              }
              p = p.parentId ? byId.get(p.parentId) : undefined;
            }
          }
          if (current && !excluded) buttonIds.add(current.nodeId);
        }
        const buttonPoints: Array<{
          nodeId: number;
          x: number;
          y: number;
          width: number;
          height: number;
        }> = [];
        for (const nodeId of buttonIds) {
          try {
            const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
              nodeId,
            });
            const quad = (model.model.border ||
              model.model.content) as number[];
            const xs = [quad[0], quad[2], quad[4], quad[6]],
              ys = [quad[1], quad[3], quad[5], quad[7]];
            buttonPoints.push({
              nodeId,
              x: xs.reduce((sum, value) => sum + value, 0) / 4,
              y: ys.reduce((sum, value) => sum + value, 0) / 4,
              width: Math.max(...xs) - Math.min(...xs),
              height: Math.max(...ys) - Math.min(...ys),
            });
          } catch {}
        }
        buttonPoints.sort((a, b) => b.y - a.y || b.x - a.x);
        const chosenButton = buttonPoints.find(
          (candidate) => candidate.width > 40 && candidate.height > 20,
        );
        let point: { x: number; y: number } | undefined = chosenButton;
        if (!point)
          point = await wc.executeJavaScript(
            "(()=>{const target=document.querySelector('xhs-publish-btn');if(!target)return null;const rect=target.getBoundingClientRect();return{x:Math.round(rect.left+rect.width*0.61),y:Math.round(rect.top+rect.height/2)}})()",
          );
        clickDiagnostics = JSON.stringify({
          buttonPoints,
          chosenPoint: point,
          activation: chosenButton ? "focus-enter" : "mouse-fallback",
        });
        if (chosenButton) {
          const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
            nodeId: chosenButton.nodeId,
          });
          const objectId = resolved.object?.objectId;
          if (!objectId) throw new Error("无法解析小红书发布按钮对象");
          const invoked = await wc.debugger.sendCommand(
            "Runtime.callFunctionOn",
            {
              objectId,
              functionDeclaration:
                'function(){const before={disabled:!!this.disabled,ariaDisabled:this.getAttribute?.(\"aria-disabled\"),outerHTML:(this.outerHTML||\"\").slice(0,500)};this.click();return before}',
              returnByValue: true,
              awaitPromise: true,
            },
          );
          clickDiagnostics = JSON.stringify({
            buttonPoints,
            chosenPoint: point,
            activation: "runtime-click",
            button: invoked.result?.value,
          });
          clicked = true;
        } else if (
          point &&
          Number.isFinite(point.x) &&
          Number.isFinite(point.y)
        ) {
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: point.x,
            y: point.y,
          });
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: point.x,
            y: point.y,
            button: "left",
            buttons: 1,
            clickCount: 1,
          });
          await sleep(120);
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: point.x,
            y: point.y,
            button: "left",
            buttons: 0,
            clickCount: 1,
          });
          clicked = true;
        }
      } else if (account.platform === "douyin") {
        const douyinPublishWords = kwJson("douyin", "publishButtons");
        clicked = await wc.executeJavaScript(
          "(()=>{const words=" +
            douyinPublishWords +
            ";const buttons=[...document.querySelectorAll('button')].filter(button=>words.includes((button.textContent||'').trim())&&!button.disabled&&button.getAttribute('aria-disabled')!=='true');const target=buttons.at(-1);if(!target)return false;target.scrollIntoView({block:'center'});target.focus();target.click();return true})()",
        );
        clickDiagnostics = await wc
          .executeJavaScript(
            "(()=>{const words=" +
              douyinPublishWords +
              ";return JSON.stringify({url:location.href,publishButtons:[...document.querySelectorAll('button')].filter(button=>words.includes((button.textContent||'').trim())).map(button=>({disabled:!!button.disabled,ariaDisabled:button.getAttribute('aria-disabled'),visible:!!button.offsetParent,html:(button.outerHTML||'').slice(0,800)}))})})()",
          )
          .catch((error) => String(error));
        // 点击现场落盘：跳转成功与否、按钮状态、平台拦截提示都要可追溯。
        await writeBrowserLog(
          "douyin-publish-click " +
            JSON.stringify({ clicked, url: wc.getURL() }) +
            (clickDiagnostics ? " " + clickDiagnostics.slice(0, 6000) : ""),
        );
        // 点击后必须出现跳转（成功页/管理页）或"发布成功"文本，否则视为
        // 未提交：抖音在上传未完成时会静默忽略发布点击（2026-11-04 两批
        // 实证：clicked=true 但发布 POST 从未发出）。未跳转时抓现场并用
        // CDP 真实鼠标事件重试一次。
        if (clicked) {
          // 判定"发布是否真的被平台接收"。
          //
          // 2026-11-10 全日志 44 批实证（原实现两处假阳性）：
          //  1) `if (!/\/content\/post\/video/.test(wc.getURL())) return true;`
          //     —— URL 离开投稿页不等于作品入库。失败批 11-10 11:42 点击后
          //     同样跳到内容管理页，但作品数 430→430 从未增长。
          //  2) `/发布成功|上传成功|作品已发布/` —— "上传成功"是**文件上传
          //     完成**文案（视频传完后常驻页面），"作品已发布"从不出现在
          //     投稿页。两者都不是发布成功证据。
          // 后果：published() 在 43/44 批立即返回 true，stuck 检测与 CDP
          // 真实鼠标点击兜底（douyin-publish-retry-mouse）几乎从未执行。
          // 全日志唯一触发兜底的 11-10 11:25 批（stuck 现场：文件解析中
          // 0%，封面弹窗未关）经 retry-mouse x=326,y=765 后成功落库 ——
          // 说明 CDP 真实鼠标点击是实证有效的落库路径。
          //
          // 现在只认两类正向证据：
          //  A) 页面出现真正的发布成功提示（排除"上传成功"这种文件文案）
          //  B) 跳转后内容管理页出现目标标题（由后台列表证实作品入库）
          const published = async () => {
            const text = await wc
              .executeJavaScript(
                "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0;const t=[...document.querySelectorAll('div,span,p,strong,h1,h2,h3')].filter(visible).map(e=>(e.textContent||'').trim()).filter(x=>x&&x.length<60).slice(0,400).join('\\n');return{body:(document.body?.innerText||'').slice(0,3000),tips:t}})()",
              )
              .catch(() => ({ body: "", tips: "" }));
            // A) 真正的发布成功提示。必须排除"上传成功"（文件上传完成）
            //    与"上传完成"，它们在上传结束后的投稿页上长期存在。
            const successTip = new RegExp(
              kwSrcJson("douyin", "douyinSuccessTips"),
            ).test(text.body);
            if (successTip) return true;
            // B) 已经跳到内容管理页：只有在后台列表里看到目标标题才算落库。
            //    标题由外层注入（draft.title 前 30 字）。
            if (/\/content\/manage/.test(wc.getURL())) {
              const expected = Array.from(draft.title).slice(0, 30).join("");
              const found = await wc
                .executeJavaScript(
                  "(()=>{const t=document.body?.innerText||'';const v=t.replace(/[^\\p{L}\\p{N}]+/gu,'');return v})()",
                )
                .catch(() => "");
              if (
                found.includes(
                  expected.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase(),
                )
              )
                return true;
            }
            return false;
          };
          // 轮询提交证据。必须区分两种"未提交"，处置方式完全不同：
          //  1) 页面**仍在投稿页** → 平台静默忽略了这次点击（视频解析未完
          //     被忽略）。此时页面上"发布"按钮还在，可以用 CDP 真实鼠标
          //     点击重试 —— 11-10 11:25 批实证该路径有效（retry-mouse
          //     x=326,y=765 后成功落库）。
          //  2) 页面**已跳内容管理页**但目标标题还没出现 → 平台已经接收
          //     请求，作品在服务端转码后才会入列表（实证：作品卡片状态
          //     先是"审核中"）。此时页面已无"发布"按钮，CDP 兜底形同
          //     虚设，只能等入库。
          const onManagePage = () => /\/content\/manage/.test(wc.getURL());
          const waitForSubmit = async () => {
            // 阶段一：20s 快速判定（仍在投稿页时这 20s 足够暴露静默忽略）
            for (let wait = 0; wait < 8; wait++) {
              await sleep(2500);
              if (await published()) return true;
            }
            // 阶段二：已跳管理页 → 平台已接收，等作品入库（抖音转码耗时
            // 可达数分钟）。这里给 160s。
            if (onManagePage()) {
              for (let wait = 0; wait < 64; wait++) {
                await sleep(2500);
                if (await published()) return true;
              }
              await writeBrowserLog(
                "douyin-submit-accepted-not-listed url=" +
                  wc.getURL(),
              );
            }
            return false;
          };
          let submitted = await waitForSubmit();
          // 防重复发布护栏：若探针已看到"发布类 POST"发出，说明平台已经
          // 受理了本次提交 —— 此时再补一次点击会把同一条作品发两遍。
          // 只有"平台完全没受理"（无发布 POST + 页面仍在投稿页）才允许
          // 用 CDP 真实鼠标事件补点一次。
          const platformAccepted = this.douyinPublishPosted.has(wc.id);
          if (!submitted && !onManagePage() && !platformAccepted) {
            const stuckDiag = await wc
              .executeJavaScript(
                "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0;return JSON.stringify({url:location.href,videos:[...document.querySelectorAll('video')].map(v=>({rs:v.readyState,dur:Number.isFinite(v.duration)?Math.round(v.duration):-1})),buttons:[...document.querySelectorAll('button')].filter(e=>visible(e)&&(e.textContent||'').trim().length<10).map(e=>({text:(e.textContent||'').trim(),disabled:!!e.disabled})).slice(-20),hints:[...document.querySelectorAll('div,span,p')].filter(visible).map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<120&&/上传|发布|请|必填|失败|错误|稍候|稍后|审核/.test(t)).slice(-15),body:(document.body?.innerText||'').slice(0,2500)})})()",
              )
              .catch((error) => String(error));
            await writeBrowserLog(
              "douyin-publish-stuck " +
                String(stuckDiag).slice(0, 6000),
            );
            const rect = await wc
              .executeJavaScript(
                "(()=>{const words=" +
                  douyinPublishWords +
                  ";const buttons=[...document.querySelectorAll('button')].filter(button=>words.includes((button.textContent||'').trim())&&!button.disabled);const target=buttons.at(-1);if(!target)return null;target.scrollIntoView({block:'center'});const r=target.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()",
              )
              .catch(() => null);
            if (rect && Number.isFinite(rect.x)) {
              if (!wc.debugger.isAttached()) await wc.debugger.attach("1.3");
              await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
                type: "mouseMoved",
                x: rect.x,
                y: rect.y,
              });
              await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
                type: "mousePressed",
                x: rect.x,
                y: rect.y,
                button: "left",
                buttons: 1,
                clickCount: 1,
              });
              await sleep(120);
              await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
                type: "mouseReleased",
                x: rect.x,
                y: rect.y,
                button: "left",
                buttons: 0,
                clickCount: 1,
              });
              await writeBrowserLog(
                "douyin-publish-retry-mouse " + JSON.stringify(rect),
              );
              submitted = await waitForSubmit();
            }
            if (!submitted)
              await writeBrowserLog(
                "douyin-publish-no-submit url=" + wc.getURL(),
              );
          } else if (!submitted) {
            // 已跳管理页但列表里没有目标标题，或平台已受理（发布 POST
            // 已发出）但页面仍在投稿页：平台可能已接收但还在转码，
            // 也可能整批被丢弃。交给后面的 verifyPublishedTitle 裁决，
            // 这里只留痕，不做任何点击。
            await writeBrowserLog(
              "douyin-publish-not-listed url=" +
                wc.getURL() +
                " accepted=" +
                String(platformAccepted),
            );
          }
        }
        await sleep(4000);
        const douyinToasts = await wc
          .executeJavaScript(
            "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0;return [...document.querySelectorAll('div,span,p')].filter(visible).map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<80&&/失败|错误|审核|违规|频繁|请先|不能|稍后/.test(t)).slice(-12)})()",
          )
          .catch(() => []);
        await writeBrowserLog(
          "douyin-post-click-toasts " + JSON.stringify(douyinToasts),
        );
        // 平台在点击后弹「上传失败，重新上传」toast：说明上传通道根本
        // 没成功（2026-11-26 08:26 批实证：0 个分片 POST，点击发布后
        // toast 连发 5 条「xxx.mp4上传失败，重新上传」），此时必须立即
        // 报真实原因，不能再走下去让验真环节报一个含糊的失败
        const douyinUploadFailedTips = getKeywords(
          "douyin",
          "douyinUploadFailedTips",
        );
        if (
          douyinToasts.some((t: string) =>
            douyinUploadFailedTips.some((word) => t.includes(word)),
          )
        )
          throw new Error(
            "抖音视频上传失败（平台提示「上传失败，重新上传」），上传通道未成功，多为网络波动；请检查网络后点重新发布重试",
          );
      } else if (account.platform === "bilibili") {
        await sleep(15000);
        clickDiagnostics = await wc
          .executeJavaScript(
            "(()=>JSON.stringify({url:location.href,textareas:[...document.querySelectorAll('textarea')].map(e=>({visible:!!e.offsetParent,value:e.value,placeholder:e.placeholder})),buttons:[...document.querySelectorAll('button')].filter(e=>e.offsetParent!==null).map(e=>({text:(e.textContent||'').trim(),disabled:!!e.disabled,className:String(e.className)})).slice(-40),body:(document.body?.innerText||'').slice(0,16000)}))()",
          )
          .catch((error) => String(error));
        clicked = await this.clickButtonByText(
          wc,
          getKeywords("bilibili", "submitButtons"),
          true,
        );
        if (clicked) {
          await sleep(1200);
          await this.clickButtonByText(
            wc,
            getKeywords("bilibili", "submitConfirmButtons"),
            true,
          );
        }
        // 提交确认：必须等到投稿成功页/成功文本，否则视为未提交。
        // （2026-11-04 MIT 实证：点了立即投稿但稿件从未落库，验真时
        // 还停留在投稿页误匹配标题表单，报了假成功）
        const bilibiliSubmitted = async () => {
          if (/upload\/success|group=pubed/.test(wc.getURL())) return true;
          return await wc
            .executeJavaScript(
              "(()=>{const re=new RegExp(" +
                kwSrcJson("bilibili", "submitSuccessWords") +
                ");return re.test(document.body?.innerText||'')})()",
            )
            .catch(() => false);
        };
        let submittedOk = false;
        // 封面 16:9 同步确认弹窗：自动设置封面后点立即投稿，B 站必弹
        // "检测到个人空间封面（16:9）未修改…是否同步"，不处理会永远
        // 挡住提交（2026-11-04 Strata/MIT 两批实证）
        const handleBilibiliCoverSyncDialog = async () => {
          const confirmed = await this.clickButtonByText(
            wc,
            getKeywords("bilibili", "coverSyncConfirmButtons"),
            false,
            false,
          );
          if (confirmed) {
            await writeBrowserLog("bilibili-cover-sync-confirmed");
            await sleep(2500);
          }
          return confirmed;
        };
        // 封面制作弹窗：同步确认后会链式弹出封面编辑器，不点"完成"
        // 会挡住整页（2026-11-04 Strata 实证：鼠标重试全打在弹窗上）。
        // 新版弹窗按钮是 div.button.submit（文本"完成"/"制作中..."）。
        const handleBilibiliCoverEditor = async () => {
          const doneWordsJson = kwJson("bilibili", "coverEditorDoneButtons");
          const editorTitleRe = kwSrcJson("bilibili", "coverEditorTitleWords");
          const done = await wc
            .executeJavaScript(
              `(() => {
                const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
                const editor = [...document.querySelectorAll(".cover-editor")].find(vis);
                if (!editor && !new RegExp(${editorTitleRe}).test(document.body?.innerText || "")) return false;
                const root = editor || document;
                const doneWords = ${doneWordsJson};
                const btns = [...root.querySelectorAll(".button.submit, button, [role=button]")]
                  .filter((e) => vis(e) && doneWords.includes((e.textContent || "").trim()));
                const t = btns.at(-1);
                if (!t) return false;
                if (t.classList?.contains("submit-disabled") || t.disabled || /disabled/i.test(String(t.className || ""))) return false;
                if (editor && editor.querySelector(".cover-editor-panel-canvas-empty")) return false;
                t.click();
                return true;
              })()`,
            )
            .catch(() => false);
          if (done) {
            await writeBrowserLog("bilibili-cover-editor-completed");
            await sleep(2500);
          }
          return done;
        };
        // 投稿被平台校验拦截（如封面未生效时的「请先上传封面」toast）：
        // 之前只会在 30 秒后打快照并继续无效重试，这里直接识别并快速失败
        const bilibiliCoverBlockingToast = async () => {
          const hits = await wc
            .executeJavaScript(
              `(() => {
                const vis = (e) => !!e && e.getClientRects && e.getClientRects().length > 0;
                const re = new RegExp(${kwSrcJson("bilibili", "coverBlockedToastWords")});
                return [...new Set(
                  [...document.querySelectorAll("div,span,p")]
                    .filter(vis)
                    .map((e) => (e.textContent || "").trim())
                    .filter((t) => t && t.length < 160 && re.test(t)),
                )].slice(-6);
              })()`,
            )
            .catch(() => []);
          return Array.isArray(hits) ? (hits as string[]) : [];
        };
        const clearBilibiliSubmitDialogs = async () => {
          for (let round = 0; round < 4; round++) {
            const a = await handleBilibiliCoverSyncDialog();
            const b = await handleBilibiliCoverEditor();
            if (!a && !b) break;
          }
        };
        let blockedToast = "";
        if (clicked) {
          for (let wait = 0; wait < 30 && !submittedOk; wait++) {
            await sleep(1000);
            await clearBilibiliSubmitDialogs();
            submittedOk = await bilibiliSubmitted();
            if (submittedOk) break;
            const hits = await bilibiliCoverBlockingToast();
            if (hits.length) {
              blockedToast = hits[hits.length - 1]!;
              await writeBrowserLog(
                "bilibili-submit-blocked " +
                  JSON.stringify({ toasts: hits, url: wc.getURL() }),
              );
              break;
            }
          }
        }
        if (!submittedOk && blockedToast)
          throw new Error(
            "B站投稿被平台拦截：" +
              blockedToast +
              "（自动设置的封面未生效，请重新发布或在发布页手动设置封面）",
          );
        if (!submittedOk && clicked) {
          // 2026-11-07 Ripple 批次实证：点击后按钮变"提交中..."并
          // 11 分钟不返回，稿件最终没落库（次日预检仍 miss）。此时
          // 反复坐标/JS 点击毫无意义，还可能造成重复投稿。先等平台
          // 处理完（最多 3 分钟），按钮恢复"立即投稿"则重投一次
          const submitting = async () =>
            (await wc
              .executeJavaScript(
                "(()=>{const re=new RegExp(" +
                  kwSrcJson("bilibili", "submitPendingWords") +
                  ");return re.test(document.body?.innerText||'')})()",
              )
              .catch(() => false)) as boolean;
          if (await submitting()) {
            await writeBrowserLog("bilibili-submit-pending start");
            for (let i = 0; i < 18; i++) {
              await sleep(10000);
              if (!(await submitting())) break;
              submittedOk = await bilibiliSubmitted();
              if (submittedOk) break;
            }
            await writeBrowserLog(
              "bilibili-submit-pending done " +
                JSON.stringify({
                  submittedOk,
                  stillSubmitting: await submitting(),
                }),
            );
            if (!submittedOk) {
              await this.clickButtonByText(
                wc,
                getKeywords("bilibili", "submitButtons"),
                true,
                false,
              );
              for (let w = 0; w < 10 && !submittedOk; w++) {
                await sleep(3000);
                submittedOk = await bilibiliSubmitted();
              }
            }
          }
          const submitDiag = await wc
            .executeJavaScript(
              "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0;return JSON.stringify({url:location.href,buttons:[...document.querySelectorAll('button,[role=button]')].filter(e=>visible(e)&&(e.textContent||'').trim().length<12).map(e=>({text:(e.textContent||'').trim(),disabled:!!e.disabled})).slice(-25),hints:[...document.querySelectorAll('div,span,p')].filter(visible).map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<100&&/投稿|封面|分区|标签|失败|错误|必填|请/.test(t)).slice(-15),body:(document.body?.innerText||'').slice(0,2000)})})()",
            )
            .catch((error) => String(error));
          await writeBrowserLog(
            "bilibili-submit-stuck " + String(submitDiag).slice(0, 6000),
          );
          // 先清掉可能存在的封面同步/封面制作弹窗，再重试提交。
          // 注意：提交期不做分P删除——恢复稿清理只在上传前做，此时
          // 分不清僵尸稿和我们刚上传的分P，误删会清空稿件并丢失分区
          // （2026-11-04 MIT 终验实证：误删后"请选择分区"）
          await clearBilibiliSubmitDialogs();
          // 创作声明未选是"点击无反应"的真实原因（2026-11-06 Gemini 批次
          // 页面文本实证："请添加创作声明"）。先补选再重投，避免把校验
          // 失败当成"稿件列表延迟"去反复验真，白等 6.5 分钟
          const declaration = await this.selectBilibiliDeclaration(wc);
          if (declaration.fixed) {
            await this.clickButtonByText(
              wc,
              getKeywords("bilibili", "submitButtons"),
              true,
              false,
            );
            for (let wait = 0; wait < 10 && !submittedOk; wait++) {
              await sleep(3000);
              await clearBilibiliSubmitDialogs();
              submittedOk = await bilibiliSubmitted();
            }
          }
          if (!submittedOk)
            await this.clickButtonByText(
              wc,
              getKeywords("bilibili", "submitConfirmButtons"),
              true,
              false,
            );
          const submitButtonWords = kwJson("bilibili", "submitButtons");
          const rect = await wc
            .executeJavaScript(
              "(()=>{const words=" +
                submitButtonWords +
                ";const btns=[...document.querySelectorAll('button,[role=button],div,span')].filter(e=>e.getClientRects?.().length>0&&words.includes((e.textContent||'').trim())&&!e.disabled);const t=btns.at(-1);if(!t)return null;t.scrollIntoView({block:'center'});const r=t.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()",
            )
            .catch(() => null);
          if (rect && Number.isFinite(rect.x)) {
            if (!wc.debugger.isAttached()) await wc.debugger.attach("1.3");
            await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
              type: "mouseMoved",
              x: rect.x,
              y: rect.y,
            });
            await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
              type: "mousePressed",
              x: rect.x,
              y: rect.y,
              button: "left",
              buttons: 1,
              clickCount: 1,
            });
            await sleep(120);
            await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
              type: "mouseReleased",
              x: rect.x,
              y: rect.y,
              button: "left",
              buttons: 0,
              clickCount: 1,
            });
            await writeBrowserLog(
              "bilibili-submit-retry-mouse " + JSON.stringify(rect),
            );
            for (let wait = 0; wait < 10 && !submittedOk; wait++) {
              await sleep(3000);
              submittedOk = await bilibiliSubmitted();
            }
          }
          if (!submittedOk) {
            // 坐标点击两次都未确认：JS 直点按钮元素本身（页面滚动/浮层
            // 会让 CDP 坐标落空；React onClick 对程序化 click 同样响应，
            // 封面弹窗处理器已验证此路径有效）
            const jsSubmit = await wc
              .executeJavaScript(
                "(()=>{const words=" +
                  submitButtonWords +
                  ";const btns=[...document.querySelectorAll('button,[role=button],div,span')].filter(e=>e.getClientRects?.().length>0&&words.includes((e.textContent||'').trim())&&!e.disabled);const t=btns.at(-1);if(!t)return false;(t.closest('button,[role=button]')||t).click();return true})()",
              )
              .catch(() => false);
            await writeBrowserLog(
              "bilibili-submit-js-click " + String(jsSubmit),
            );
            if (jsSubmit) {
              for (let wait = 0; wait < 10 && !submittedOk; wait++) {
                await sleep(3000);
                await clearBilibiliSubmitDialogs();
                submittedOk = await bilibiliSubmitted();
              }
            }
          }
          if (!submittedOk)
            await writeBrowserLog(
              "bilibili-submit-no-confirm url=" + wc.getURL(),
            );
        }
      } else {
        // 定时发布时按钮文本会变成"定时发布"/"预约发布"等，而定时开关
        // 本身也叫"定时发布"——普通 clickButtonByText 靠文本节点找，会
        // 误点开关或找不到（2026-11-24 用户批次实证：小红书
        // buttonPoints=[]、mouse-fallback 盲点坐标，平台从未收到提交）。
        // 定时场景用专用方法：只认 button 且排除 switch/radio 容器。
        if (scheduleSetOk) {
          clicked = await this.clickScheduleSubmit(wc, account.platform);
          if (!clicked) {
            // 专用方法没找到 → 退回普通候选（排除误点开关的风险由
            // 上面的容器过滤承担，这里仍带上常规文本兜底）
            clicked = await this.clickButtonByText(
              wc,
              getKeywords(account.platform, "publishButtons"),
              true,
              false,
            );
          }
          await writeBrowserLog(
            "publish-button-click platform=" +
              account.platform +
              " scheduled=true clicked=" +
              String(clicked),
          );
        } else {
          clicked = await this.clickButtonByText(
            wc,
            getKeywords(account.platform, "publishButtons"),
            true,
            account.platform === "weixin",
          );
        }
      }
      if (!clicked) throw new Error("没有找到可用的发布按钮");
      if (account.platform === "weixin") {
        // A stale coordinate can hit the editor after a late layout shift. If
        // no submit request or navigation appears, reacquire the live button
        // and issue one trusted retry instead of declaring success.
        await sleep(6000);
        if (!this.weixinPostCreateRequested.has(wc.id) && /platform\/post\/create/.test(wc.getURL())) {
          await writeBrowserLog("weixin-publish-retry reason=no-post-create");
          await this.clickButtonByText(
            wc,
            getKeywords("weixin", "weixinPublishButtons"),
            true,
            true,
          );
        }
      }
      if (account.platform === "toutiao") {
        await sleep(5000);
        const current = await wc.getURL();
        if (/xigua\/upload-video/.test(current)) {
          const retry = await this.clickButtonByText(
            wc,
            getKeywords("toutiao", "publishButtons"),
            true,
            false,
          );
          await writeBrowserLog("toutiao-publish-retry " + String(retry));
          // Surface the platform validation toast (e.g. 请上传封面) so a
          // blocked submit is diagnosable instead of a silent timeout.
          await sleep(1500);
          const toasts = await wc
            .executeJavaScript(
              "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';return [...document.querySelectorAll('div,span,p')].filter(visible).map(e=>(e.textContent||'').trim()).filter(t=>t&&t.length<80&&/请|必须|不能|失败|错误|再试/.test(t)).slice(-12)})()",
            )
            .catch(() => []);
          await writeBrowserLog(
            "toutiao-post-click-toasts " + JSON.stringify(toasts),
          );
        }
      }
      if (
        account.platform === "kuaishou" ||
        account.platform === "xiaohongshu"
      ) {
        for (let attempt = 0; attempt < 8; attempt++) {
          await sleep(750);
          const confirmed = await this.clickButtonByText(
            wc,
            getKeywords(account.platform, "confirmPublishButtons"),
            true,
          );
          if (confirmed) break;
        }
      }
      const result = await this.waitForResult(
        wc,
        account.platform,
        account.platform === "xiaohongshu"
          ? 15000
          : account.platform === "bilibili"
            ? 30000
            : account.platform === "douyin"
              ? 600000
              : account.platform === "toutiao"
                ? 120000
                : 120000,
        (status, message) => progress(status, message),
      );
      if (result.challenge)
        return { status: "manual_required" as const, message: result.message };
      if (!result.success && result.message)
        return { status: "failed" as const, message: result.message };
      const verified = await this.verifyPublishedTitle(
        wc,
        account.platform,
        draft.title,
        // 抖音：点击发布后平台还要转码处理，作品要几分钟后才出现在
        // 内容管理列表（2026-11-03 实证：180 秒窗口内列表一直没有
        // 目标作品，任务被误判失败而实际发布成功）。5 分钟窗口仍不够
        // （2026-11-06 文心批次实证：发布点击正常、5 分钟到期时平台
        // 仍在转码），放宽到 10 分钟
        account.platform === "douyin" ? 600000 : 180000,
      );
      const declarationSuffix = [...declarationNotes, ...scheduleNotes].length
        ? "；" + [...declarationNotes, ...scheduleNotes].join("、")
        : "";
      // 定时发布的作品不会立即进"已发布"列表（在"待发布/定时任务"里），
      // 用列表标题验真必然 miss（2026-11-24 用户批次实证：小红书/快手
      // 定时设置 ok=true、平台已跳管理页，却被验真误判失败）。
      // 定时场景：设置成功 + 平台确认提交（跳到管理页或出现成功提示）
      // 即视为成功；消息明确告诉用户"由平台到点发布"。
      if (scheduleSetOk) {
        const url = wc.getURL();
        // 注意：**不能**把"跳到 /manage"算作提交证据 —— 那是
        // verifyPublishedTitle 为了查列表**自己 navigate 过去的**
        // （2026-11-24 用户批次实证：小红书跳 note-manager 但平台
        // 从未收到发布请求）。只认 result.success 或明确的成功提示。
        // 2026-11-24 事故：快手 result.success 因跳到 /manage 为 true，
        // 但平台根本没有这条作品。定时场景**不认 URL 跳转**，只认页面
        // 明确的成功提示；宁可报失败让用户重试，绝不虚报成功。
        const submitted = await wc
          .executeJavaScript(
            "(()=>{const re=new RegExp(" +
              kwSrcJson(account.platform, "scheduleSuccessWords") +
              ");return re.test(document.body?.innerText||'')})()",
          )
          .catch(() => false);
        await writeBrowserLog(
          "schedule-submit-check " +
            JSON.stringify({ platform: account.platform, submitted, url }),
        );
        if (submitted) {
          return {
            status: "success" as const,
            message:
              builtin.meta.name +
              "定时发布已提交（" +
              (draft.scheduledAt || "") +
              "），由平台到点自动发布；" +
              scheduleNotes.join("、") +
              declarationSuffix,
          };
        }
        // 没确认提交：不能判成功，交给下方常规验真/失败处理
      }
      if (verified.ok) {
        // 自测模式兜底：测试内容绝不允许公开挂在用户账号上过夜
        // （2026-11-13 事故：11-11 两轮自测把"自测验证 MP20261111…"
        // 公开发布到用户真实抖音账号，公开挂一晚被真实观众看到）。
        // 验真通过后立即删除刚发的测试作品。四重护栏防误删：
        //  a) 仅在 MULTIPUBLISH_PUBLISH_SELF_TEST_PLATFORM 存在时进入
        //     （日常发布永远不带此环境变量）；
        //  b) 卡片必须同时包含规范化后的完整 30 字自测标题 —— 用户
        //     真实作品不可能同题；
        //  c) 只点文本恰好为"删除作品"的元素；
        //  d) 确认弹窗只点 确认/确定/删除，绝不点取消，且每步截图留证。
        // 抖音的卡片结构与删除入口有 155 条后台快照实证；其他平台
        // 删除 DOM 未取证，不盲写 —— 结果消息里强制提醒手动删除。
        let testWorkNote = "";
        if (process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_PLATFORM) {
          if (account.platform === "douyin") {
            const deleted = await this.deleteTestWork(
              wc,
              draft.title,
            ).catch((error) => ({ ok: false, note: String(error) }));
            testWorkNote = deleted.ok
              ? "；自测作品已删除（不留公开痕迹）"
              : "；⚠自测作品删除失败，请到抖音创作者中心手动删除：" +
                draft.title;
          } else {
            testWorkNote =
              "；⚠自测模式：请到平台后台手动删除测试作品：" + draft.title;
          }
        }
        return {
          status: "success" as const,
          message:
            builtin.meta.name +
            "作品管理已找到目标标题，发布成功：" +
            verified.url +
            declarationSuffix +
            testWorkNote,
        };
      }
      if (result.success) {
        if (account.platform === "douyin") {
          // 抖音点击发布后平台要转码处理，作品管理列表可能长时间不出现
          // 目标作品（11-03/11-04 两批实证：点击与跳转正常、5 分钟窗口
          // 内列表缺失）。此时结果不确定：不能判成功，也不该直接判失败
          // （11-03 批次误判失败而实际成功）——转为需人工核对
          const evidence = await this.captureFailure(wc, account.platform).catch(
            () => undefined,
          );
          return {
            status: "manual_required" as const,
            message:
              "抖音发布点击已完成，但作品管理 10 分钟内未出现目标标题（平台可能仍在转码）。请稍后在抖音 App/创作者中心核对：已发布可忽略本任务，未发布请点重新发布" +
              declarationSuffix +
              (evidence ? "；现场截图：" + evidence : ""),
          };
        }
        const evidence = await this.captureFailure(wc, account.platform).catch(
          () => undefined,
        );
        return {
          status: "failed" as const,
          message:
            (verified.reason || "平台后台未找到目标作品") +
            declarationSuffix +
            (evidence ? "；现场截图：" + evidence : ""),
        };
      }
      if (clicked) {
        // The submit click was issued but the platform gave neither a success
        // URL nor a success banner inside the wait window (e.g. Toutiao
        // redirects to its manage page tens of seconds after the click).
        // Settle the outcome by checking the creator backend for the target
        // title instead of bouncing the task straight to manual_required.
        const lateVerified = await this.verifyPublishedTitle(
          wc,
          account.platform,
          draft.title,
          180000,
        );
        if (lateVerified.ok) {
          let testWorkNote = "";
          if (process.env.MULTIPUBLISH_PUBLISH_SELF_TEST_PLATFORM) {
            if (account.platform === "douyin") {
              const deleted = await this.deleteTestWork(
                wc,
                draft.title,
              ).catch((error) => ({ ok: false, note: String(error) }));
              testWorkNote = deleted.ok
                ? "；自测作品已删除（不留公开痕迹）"
                : "；⚠自测作品删除失败，请到抖音创作者中心手动删除：" +
                  draft.title;
            } else {
              testWorkNote =
                "；⚠自测模式：请到平台后台手动删除测试作品：" + draft.title;
            }
          }
          return {
            status: "success" as const,
            message:
              builtin.meta.name +
              "作品管理已找到目标标题，发布成功：" +
              lateVerified.url +
              declarationSuffix +
              testWorkNote,
          };
        }
      }
      const diagnostics =
        account.platform === "xiaohongshu"
          ? await wc
              .executeJavaScript(
                "(()=>JSON.stringify({viewport:{width:innerWidth,height:innerHeight},customButtons:[...document.querySelectorAll('xhs-publish-btn')].map(e=>{const r=e.getBoundingClientRect();return{rect:{left:r.left,top:r.top,width:r.width,height:r.height},attributes:[...e.attributes].map(a=>[a.name,a.value]),shadowText:e.shadowRoot?.textContent||'',shadowHtml:(e.shadowRoot?.innerHTML||'').slice(0,1200)}}),publishElements:[...document.querySelectorAll('button,[role=button],div,span')].filter(e=>(e.textContent||'').trim()==='发布').map(e=>{const r=e.getBoundingClientRect(),style=getComputedStyle(e);return{tag:e.tagName,className:String(e.className),disabled:!!e.disabled,ariaDisabled:e.getAttribute('aria-disabled'),pointerEvents:style.pointerEvents,visible:!!e.offsetParent,rect:{left:r.left,top:r.top,width:r.width,height:r.height},parent:e.parentElement?{tag:e.parentElement.tagName,className:String(e.parentElement.className)}:null}}),bottomHit:[...document.elementsFromPoint(innerWidth*.535,innerHeight-46)].slice(0,8).map(e=>({tag:e.tagName,className:String(e.className),text:(e.textContent||'').trim().slice(0,80)})),alerts:[...document.querySelectorAll('[role=alert],.error,.error-message,.ant-message,.toast')].filter(e=>e.offsetParent!==null).map(e=>(e.textContent||'').trim()).filter(Boolean)}))()",
              )
              .catch((error) => "诊断失败：" + String(error))
          : "";
      const genericDiagnostics = await wc
        .executeJavaScript(
          "(()=>JSON.stringify({alerts:[...document.querySelectorAll('[role=alert],.error,.error-message,[class*=error],[class*=tip],[class*=message]')].filter(e=>e.offsetParent!==null).map(e=>(e.textContent||'').trim()).filter(Boolean).slice(-30),body:(document.body?.innerText||'').slice(-4000)}))()",
        )
        .catch(() => "");
      const unconfirmedEvidence = await this.captureFailure(
        wc,
        account.platform,
      ).catch(() => undefined);
      if (account.platform === "bilibili") {
        // B站稿件列表有延迟，且存在未完成草稿时稿件管理页会重定向回
        // 投稿页，验真窗口内可能看不到已落库的稿件（2026-11-04 Strata
        // 实证：重试提交 15 秒后落库，验真却 miss，下次发布的防重复
        // 预检才确认"已存在"）。
        // 迟到验真自愈：投稿点击已正常发出（含 js-click 兜底）时，
        // 稿件大概率已投递，只是列表落库慢（2026-11-06 文心批次实证：
        // js-click true 后连续 6.5 分钟验真窗口全 miss，稿件实际已
        // 投递，靠下次发布的防重复预检才确认）。再等 90 秒让列表落库，
        // 进后台核对 90 秒，命中即判成功，避免把已成功的稿件留给人工
        await writeBrowserLog("bilibili-late-verify start");
        await sleep(30000);
        const lateVerify = await this.verifyPublishedTitle(
          wc,
          "bilibili",
          draft.title,
          60000,
        ).catch(() => ({ ok: false, url: wc.getURL(), reason: "error" }));
        await writeBrowserLog(
          "bilibili-late-verify ok=" + String(lateVerify.ok),
        );
        if (lateVerify.ok)
          return {
            status: "success" as const,
            message:
              builtin.meta.name +
              "迟到验真：作品管理已找到目标标题，发布成功：" +
              lateVerify.url +
              declarationSuffix,
          };
        return {
          status: "manual_required" as const,
          message:
            "B站已点击立即投稿，平台未在等待窗口内确认结果（稿件列表有延迟）。请稍后在内容管理-稿件管理核对：已发布可忽略本任务；未发布请点重新发布（发布前会自动检查后台是否已存在，不会重复发布）" +
            declarationSuffix +
            (unconfirmedEvidence ? "；现场截图：" + unconfirmedEvidence : ""),
        };
      }
      return {
        status: "manual_required" as const,
        message:
          "已点击发布但平台未确认结果；当前页面：" +
          wc.getURL() +
          (clickDiagnostics ? "；点击诊断：" + clickDiagnostics : "") +
          (diagnostics ? "；页面诊断：" + diagnostics : "") +
          (unconfirmedEvidence ? "；现场截图：" + unconfirmedEvidence : ""),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (
        account.platform === "kuaishou" &&
        kuaishouProbeState &&
        !kuaishouNetSummaryLogged
      ) {
        const summary = JSON.stringify({
          pending: [...kuaishouProbeState.pending.values()].map((item) => ({
            method: item.method,
            url: item.url,
            elapsedMs: Date.now() - item.startedAt,
            status: item.status,
          })),
          events: kuaishouProbeState.events.slice(-40),
        });
        await writeBrowserLog("kuaishou-net-summary " + summary.slice(0, 9000));
      }
      const evidence = await this.captureFailure(wc, account.platform).catch(
        () => undefined,
      );
      return {
        status: "failed" as const,
        message: reason + (evidence ? "；现场截图：" + evidence : ""),
      };
    } finally {
      this.weixinRemoteUploadAt.delete(wc.id);
      this.weixinUploadActivityAt.delete(wc.id);
      this.weixinUploadFailures.delete(wc.id);
      this.weixinPublishPoints.delete(wc.id);
      this.weixinPostCreateResults.delete(wc.id);
      this.weixinPostCreateRequested.delete(wc.id);
      this.weixinPostListTitles.delete(wc.id);
      if (weixinDiagnosticListener)
        wc.debugger.removeListener("message", weixinDiagnosticListener);
      if (douyinNetworkListener) {
        wc.debugger.removeListener("message", douyinNetworkListener);
        await wc.debugger
          .sendCommand("Network.disable")
          .catch(() => undefined);
      }
      this.douyinPublishPosted.delete(wc.id);
      if (xhsNetworkListener)
        wc.debugger.removeListener("message", xhsNetworkListener);
      if (kuaishouNetworkListener) {
        wc.debugger.removeListener("message", kuaishouNetworkListener);
        await wc.debugger
          .sendCommand("Network.disable")
          .catch(() => undefined);
      }
      this.automationWindows.delete(account.id);
      await this.flushAccountSession(account.id, "publish-finished");
      if (!automationWindow.isDestroyed()) automationWindow.destroy();
    }
  }
  /** 执行用户插件目录中的 JSON 配置插件：打开发布页后交给通用配方引擎 */
  private async autoPublishByConfigPlugin(
    account: Account,
    draft: PublishDraft,
    progress: PublishProgress,
    plugin: PlatformPluginConfig,
  ) {
    const log = async (message: string) => {
      await writeBrowserLog(`plugin[${plugin.id}] ${message}`);
    };
    await progress("opening", "正在准备" + plugin.name + "发布任务…");
    const supportsSchedule = Boolean(
      plugin.manifestV2?.capabilities.schedule,
    );
    if (draft.scheduledAt && !supportsSchedule)
      return {
        status: "failed" as const,
        message:
          "[" +
          plugin.name +
          "] 插件配置暂不支持定时发布，请取消定时时间后重新发布",
      };
    if (draft.type === "video") {
      const videoPath = draft.mediaPaths[0];
      if (!videoPath)
        return { status: "failed" as const, message: "草稿没有选择视频文件" };
      const videoStat = await fs.stat(videoPath).catch(() => undefined);
      if (!videoStat?.isFile() || videoStat.size < 1024)
        return {
          status: "failed" as const,
          message: "视频文件不存在或为空：" + videoPath,
        };
    }
    const automationWindow = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      autoHideMenuBar: true,
      title: "MultiPublish",
      x: -10000,
      y: -10000,
      width: 1280,
      height: 900,
      webPreferences: {
        session: this.accountSession(account.id),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    automationWindow.setOpacity(0.01);
    if (process.env.MULTIPUBLISH_PUBLISH_WINDOW_VISIBLE === "1") {
      const area = screen.getPrimaryDisplay().workAreaSize;
      const w = Math.min(1280, area.width - 40);
      const h = Math.min(900, area.height - 40);
      automationWindow.setBounds({
        x: Math.max(0, Math.round((area.width - w) / 2)),
        y: Math.max(0, Math.round((area.height - h) / 2)),
        width: w,
        height: h,
      });
      automationWindow.setOpacity(1);
    }
    automationWindow.showInactive();
    this.automationWindows.set(account.id, automationWindow);
    const wc = automationWindow.webContents;
    wc.setUserAgent(chromeUserAgent);
    wc.setAudioMuted(true);
    try {
      await progress("opening", "正在进入" + plugin.name + "发布页面");
      for (let loadAttempt = 1; loadAttempt <= 3; loadAttempt++) {
        const loadError = await wc
          .loadURL(plugin.publishUrl)
          .then(() => undefined)
          .catch((error) => {
            const message = String(error);
            void writeBrowserLog(
              "plugin-load-error account=" +
                account.id +
                " url=" +
                wc.getURL() +
                " error=" +
                message,
            );
            if (/ERR_ABORTED/.test(message)) return undefined;
            return error;
          });
        if (!loadError) break;
        const transient =
          /ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_NETWORK_CHANGED|ERR_TIMED_OUT|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_HTTP2_PROTOCOL_ERROR/.test(
            String(loadError),
          );
        if (!transient || loadAttempt >= 3) throw loadError;
        await log("load-retry account=" + account.id + " attempt=" + loadAttempt);
        await sleep(5000);
      }
      const stepCount = plugin.manifestV2
        ? plugin.manifestV2.publish.steps.length
        : plugin.publish.steps.length;
      await log(
        `recipe-start account=${account.id} schema=${plugin.schemaVersion ?? 1} steps=${stepCount}`,
      );
      const result = plugin.manifestV2
        ? await runPluginManifestV2(
            wc,
            plugin,
            plugin.manifestV2,
            draft,
            progress,
            log,
            {
              revealWindow: (title) =>
                this.surfaceAutomationWindowForVerification(wc, title),
              restoreWindow: () =>
                this.restoreAutomationWindowAfterVerification(wc),
            },
          )
        : await runPluginRecipe(wc, plugin, draft, progress, log);
      await log(`recipe-done account=${account.id} status=${result.status}`);
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const evidence = await this.captureFailure(wc, account.platform).catch(
        () => undefined,
      );
      await log("recipe-failed account=" + account.id + " reason=" + reason);
      return {
        status: "failed" as const,
        message:
          "[" +
          plugin.name +
          "] " +
          reason +
          (evidence ? "；现场截图：" + evidence : ""),
      };
    } finally {
      this.automationWindows.delete(account.id);
      await this.flushAccountSession(account.id, "publish-finished");
      if (!automationWindow.isDestroyed()) automationWindow.destroy();
    }
  }
  private async captureFailure(
    wc: Electron.WebContents,
    platform: Account["platform"],
  ) {
    const dir = path.join(app.getPath("userData"), "task-artifacts");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, platform + "-" + Date.now() + ".png");
    await fs.writeFile(
      file,
      await wc.capturePage().then((image) => image.toPNG()),
    );
    return file;
  }
  private async waitForEditor(
    wc: Electron.WebContents,
    platform: Account["platform"],
    timeout: number,
  ) {
    const start = Date.now();
    const plugin = getBuiltinPlatformPlugin(platform);
    while (Date.now() - start < timeout) {
      if (plugin?.editorReady) {
        const ready = await plugin.editorReady(wc, {
          uploadFailure: this.weixinUploadFailures.get(wc.id),
        });
        if (ready) return true;
      }
      if (!plugin || plugin.capabilities.editorCheck !== "exclusive") {
        const hints = kwJson(platform, "titleHints");
        const ready = await wc.executeJavaScript(
          "(()=>{const hints=" +
            hints +
            ";return !!document.querySelector('textarea,[contenteditable=true]')||[...document.querySelectorAll('input')].some(e=>hints.some(w=>(e.getAttribute('placeholder')||'').includes(w)))})()",
        );
        if (ready) return true;
      }
      await sleep(1500);
    }
    return false;
  }
  private async findFileInputNearText(
    wc: Electron.WebContents,
    text: string | string[],
    kind?: "image" | "video",
  ) {
    const words = Array.isArray(text) ? text : [text];
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("DOM.enable");
    const flattened = await wc.debugger.sendCommand(
      "DOM.getFlattenedDocument",
      { depth: -1, pierce: true },
    );
    const nodes = flattened.nodes as Array<{
      nodeId: number;
      backendNodeId?: number;
      parentId?: number;
      nodeName: string;
      nodeValue?: string;
      attributes?: string[];
    }>;
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const children = new Map<number, typeof nodes>();
    for (const node of nodes) {
      if (!node.parentId) continue;
      const list = children.get(node.parentId) || [];
      list.push(node);
      children.set(node.parentId, list);
    }
    const readInput = (node: (typeof nodes)[number]) => {
      if (node.nodeName !== "INPUT") return undefined;
      const attrs = node.attributes || [];
      const values = new Map<string, string>();
      for (let index = 0; index < attrs.length; index += 2)
        values.set(attrs[index], attrs[index + 1] || "");
      const type = (values.get("type") || "").toLowerCase(),
        accept = values.get("accept") || "";
      return type === "file" || accept
        ? { nodeId: node.backendNodeId || node.nodeId, accept }
        : undefined;
    };
    const descendantInputs = (root: number) => {
      const queue = (children.get(root) || []).map((node) => ({
        node,
        depth: 1,
      }));
      const found: Array<{
        input: { nodeId: number; accept: string };
        depth: number;
      }> = [];
      while (queue.length) {
        const current = queue.shift()!;
        const input = readInput(current.node);
        if (input) found.push({ input, depth: current.depth });
        for (const child of children.get(current.node.nodeId) || [])
          queue.push({ node: child, depth: current.depth + 1 });
      }
      return found;
    };
    const joinedText = words.join(" ");
    const wantsImage =
      kind === "image" ||
      (kind !== "video" &&
        getKeywords("douyin", "imageWords").some((word) =>
          joinedText.includes(word),
        )),
      wantsVideo =
        kind === "video" ||
        (!wantsImage &&
          getKeywords("douyin", "videoWords").some((word) =>
            joinedText.includes(word),
          ));
    const candidates = new Map<
      number,
      {
        input: { nodeId: number; accept: string };
        score: number;
        y: number;
        area: number;
      }
    >();
    for (const textNode of nodes.filter(
      (node) =>
        node.nodeName === "#text" &&
        words.includes((node.nodeValue || "").trim()),
    )) {
      let textY = -1,
        textArea = Number.MAX_SAFE_INTEGER;
      try {
        const parentId = textNode.parentId || textNode.nodeId;
        const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
          nodeId: parentId,
        });
        const quad = (model.model.border || model.model.content) as number[];
        const xs = [quad[0], quad[2], quad[4], quad[6]],
          ys = [quad[1], quad[3], quad[5], quad[7]];
        textY = ys.reduce((sum, value) => sum + value, 0) / 4;
        textArea =
          (Math.max(...xs) - Math.min(...xs)) *
          (Math.max(...ys) - Math.min(...ys));
      } catch {
        continue;
      }
      let current = textNode.parentId ? byId.get(textNode.parentId) : undefined;
      for (
        let ancestorDepth = 0;
        current && ancestorDepth < 12;
        ancestorDepth++,
          current = current.parentId ? byId.get(current.parentId) : undefined
      ) {
        for (const found of descendantInputs(current.nodeId)) {
          const accept = found.input.accept;
          const typePenalty = wantsImage
            ? /image/i.test(accept)
              ? 0
              : 10000
            : wantsVideo
              ? /video/i.test(accept)
                ? 0
                : /image/i.test(accept)
                  ? 10000
                  : 50
              : 0;
          const score = ancestorDepth * 100 + found.depth + typePenalty;
          const previous = candidates.get(found.input.nodeId);
          if (!previous || score < previous.score)
            candidates.set(found.input.nodeId, {
              input: found.input,
              score,
              y: textY,
              area: textArea,
            });
        }
      }
    }
    return [...candidates.values()].sort(
      (a, b) => a.score - b.score || b.y - a.y || a.area - b.area,
    )[0]?.input;
  }
  private async clickSmallestByText(
    wc: Electron.WebContents,
    text: string | string[],
  ) {
    const words = Array.isArray(text) ? text : [text];
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("DOM.enable");
    const flattened = await wc.debugger.sendCommand(
      "DOM.getFlattenedDocument",
      { depth: -1, pierce: true },
    );
    const nodes = flattened.nodes as Array<{
      nodeId: number;
      parentId?: number;
      nodeName: string;
      nodeValue?: string;
      attributes?: string[];
    }>;
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const candidates: Array<{
      x: number;
      y: number;
      area: number;
      rank: number;
    }> = [];
    for (const textNode of nodes.filter(
      (node) =>
        node.nodeName === "#text" &&
        words.includes((node.nodeValue || "").trim()),
    )) {
      let current: typeof textNode | undefined = textNode.parentId
        ? byId.get(textNode.parentId)
        : undefined;
      let hidden = false;
      let visibilityNode = current;
      for (
        let depth = 0;
        visibilityNode && depth < 8;
        depth++,
          visibilityNode = visibilityNode.parentId
            ? byId.get(visibilityNode.parentId)
            : undefined
      ) {
        const attrs = (visibilityNode.attributes || []).join(" ");
        if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs))
          hidden = true;
      }
      for (
        let depth = 0;
        current && !hidden && depth < 6;
        depth++,
          current = current.parentId ? byId.get(current.parentId) : undefined
      ) {
        try {
          const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
            nodeId: current.nodeId,
          });
          const quad = (model.model.border || model.model.content) as number[];
          const xs = [quad[0], quad[2], quad[4], quad[6]],
            ys = [quad[1], quad[3], quad[5], quad[7]],
            width = Math.max(...xs) - Math.min(...xs),
            height = Math.max(...ys) - Math.min(...ys),
            area = width * height,
            attrs = (current.attributes || []).join(" ");
          if (width > 3 && height > 3)
            candidates.push({
              x: xs.reduce((sum, value) => sum + value, 0) / 4,
              y: ys.reduce((sum, value) => sum + value, 0) / 4,
              area,
              rank:
                current.nodeName === "LI" && /bcc-option/i.test(attrs)
                  ? 0
                  : current.nodeName === "ARTICLE"
                    ? 1
                    : 2,
            });
        } catch {}
      }
    }
    candidates.sort((a, b) => a.rank - b.rank || a.area - b.area);
    const target = candidates[0];
    if (!target) return false;
    const x = target.x,
      y = target.y;
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
    });
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sleep(120);
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    return true;
  }
  /**
   * 定时场景的提交按钮：定时开关本身文本也是"定时发布"，普通
   * clickButtonByText 会误点开关（2026-11-24 用户批次实证）。
   * 只认 button/role=button 且不在 switch/radio 容器内的可见元素，
   * 用 CDP 可信鼠标点击，并回读点击后是否离开编辑页。
   */
  private async clickScheduleSubmit(
    wc: Electron.WebContents,
    platform: string,
  ): Promise<boolean> {
    const submitReSrc = kwExactSrcJson(platform, "scheduleSubmitButtons");
    const point = (await wc
      .executeJavaScript(
        "(()=>{const vis=e=>{const r=e.getBoundingClientRect();return r.width>8&&r.height>8&&getComputedStyle(e).visibility!=='hidden'};const bad=e=>!!e.closest('.custom-switch-wrapper,.ant-radio-wrapper,.d-switch,[role=switch],label');const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const re=new RegExp(" +
          submitReSrc +
          ");const c=all(document).filter(e=>vis(e)&&e.matches('button,[role=button]')&&!bad(e)&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&re.test((e.textContent||'').trim()));c.sort((a,b)=>b.getBoundingClientRect().bottom-a.getBoundingClientRect().bottom);const e=c[0];if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),text:(e.textContent||'').trim(),tag:e.tagName}})()",
      )
      .catch(() => null)) as { x: number; y: number; text: string } | null;
    if (!point) return false;
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseMoved", x: point.x, y: point.y,
    });
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed", x: point.x, y: point.y, button: "left", buttons: 1, clickCount: 1,
    });
    await sleep(120);
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: point.x, y: point.y, button: "left", buttons: 0, clickCount: 1,
    });
    await writeBrowserLog(
      "schedule-submit-click " + JSON.stringify(point),
    );
    return true;
  }
  private async clickButtonByText(
    wc: Electron.WebContents,
    texts: string[],
    preferBottom = true,
    trustedOnly = false,
  ) {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const weixinPoint = this.weixinPublishPoints.get(wc.id);
    const weixinPublishWords = getKeywords("weixin", "weixinPublishButtons");
    if (
      trustedOnly &&
      weixinPublishWords.some((word) =>
        texts.some((text) => text.includes(word)),
      )
    ) {
      // 视频号编辑器由 Wujie 挂载在子 frame 中。主文档坐标有时只命中
      // 宿主包装层，因此先在每个实际 frame 内触发对应按钮。
      const frameClicks = await Promise.all(
        [wc.mainFrame, ...wc.mainFrame.framesInSubtree].map((frame) =>
          frame
            .executeJavaScript(
              "((texts,preferBottom)=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const c=all(document).filter(e=>e.matches?.('button,[role=button]')&&visible(e)&&texts.includes((e.textContent||'').trim())&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!String(e.className||'').includes('disabled'));c.sort((a,b)=>(preferBottom?b.getBoundingClientRect().bottom-a.getBoundingClientRect().bottom:a.getBoundingClientRect().bottom-b.getBoundingClientRect().bottom));const e=c[0];if(!e)return{clicked:false};e.scrollIntoView({block:'center'});e.focus?.();e.click();return{clicked:true,text:(e.textContent||'').trim(),url:location.href}})(" +
                JSON.stringify(texts) +
                "," +
                JSON.stringify(preferBottom) +
                ")",
            )
            .then((value) => ({ frame: frame.url, value }))
            .catch(() => ({ frame: frame.url, value: { clicked: false } })),
        ),
      );
      const clickedInFrame = frameClicks.filter(
        (item) => (item.value as { clicked?: boolean } | undefined)?.clicked,
      );
      if (clickedInFrame.length) {
        await writeBrowserLog(
          "weixin-publish-dom-click " +
            JSON.stringify(clickedInFrame).slice(0, 12000),
        );
        await sleep(1200);
        if (this.weixinPostCreateRequested.has(wc.id)) return true;
      }
      // Re-read the button immediately before dispatching the trusted event.
      // The editor can reflow after upload processing, making the point saved
      // by waitForPublishReady stale even though the button is still enabled.
      const livePoint = await wc
        .executeJavaScript(
          "((texts,preferBottom)=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const candidates=all(document).filter(e=>e.matches?.('button,[role=button]')&&visible(e)&&texts.includes((e.textContent||'').trim())&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!String(e.className||'').includes('disabled')).map(e=>{const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,area:r.width*r.height,bottom:r.bottom}}).sort((a,b)=>(preferBottom?b.bottom-a.bottom:a.bottom-b.bottom)||a.area-b.area);return candidates[0]||null})(" +
            JSON.stringify(texts) +
            "," +
            JSON.stringify(preferBottom) +
            ")",
        )
        .catch(() => null);
      const point = livePoint || weixinPoint;
      if (!point) return false;
      this.weixinPublishPoints.set(wc.id, { x: point.x, y: point.y });
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: point.x,
        y: point.y,
      });
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await sleep(120);
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      await writeBrowserLog(
        "weixin-publish-click " + JSON.stringify(point),
      );
      return true;
    }
    const script =
      "((texts,preferBottom)=>{const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const candidates=all(document).filter(e=>e.matches?.('button,[role=button],a,div,span')&&visible(e)&&texts.includes((e.textContent||'').trim())&&!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!String(e.className||'').includes('disabled'));candidates.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return(preferBottom?br.top-ar.top:ar.top-br.top)||((ar.width*ar.height)-(br.width*br.height))});const target=candidates[0];if(!target)return false;target.scrollIntoView({block:'center',inline:'center'});target.focus?.();target.click();return true})(" +
      JSON.stringify(texts) +
      "," +
      JSON.stringify(preferBottom) +
      ")";
    const clicked = trustedOnly
      ? false
      : await wc.executeJavaScript(script).catch(() => false);
    if (clicked) return true;
    await wc.debugger.sendCommand("DOM.enable");
    const flattened = await wc.debugger.sendCommand(
      "DOM.getFlattenedDocument",
      { depth: -1, pierce: true },
    );
    const nodes = flattened.nodes as Array<{
      nodeId: number;
      parentId?: number;
      nodeName: string;
      nodeValue?: string;
    }>;
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const candidates: Array<{ x: number; y: number; area: number }> = [];
    for (const textNode of nodes.filter(
      (node) =>
        node.nodeName === "#text" &&
        texts.includes((node.nodeValue || "").trim()),
    )) {
      let current = textNode.parentId ? byId.get(textNode.parentId) : undefined;
      for (
        let depth = 0;
        current && depth < 6;
        depth++,
          current = current.parentId ? byId.get(current.parentId) : undefined
      ) {
        try {
          const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
            nodeId: current.nodeId,
          });
          const quad = (model.model.border || model.model.content) as number[];
          const xs = [quad[0], quad[2], quad[4], quad[6]],
            ys = [quad[1], quad[3], quad[5], quad[7]],
            width = Math.max(...xs) - Math.min(...xs),
            height = Math.max(...ys) - Math.min(...ys);
          if (width > 3 && height > 3 && width < 700 && height < 180)
            candidates.push({
              x: xs.reduce((sum, value) => sum + value, 0) / 4,
              y: ys.reduce((sum, value) => sum + value, 0) / 4,
              area: width * height,
            });
        } catch {}
      }
    }
    candidates.sort((a, b) =>
      preferBottom
        ? b.y - a.y || a.area - b.area
        : a.y - b.y || a.area - b.area,
    );
    const target = candidates[0];
    if (!target) return false;
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: target.x,
      y: target.y,
    });
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: target.x,
      y: target.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sleep(120);
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: target.x,
      y: target.y,
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    return true;
  }
  private async chooseFileFromButton(
    wc: Electron.WebContents,
    selector: string | string[],
    file: string,
    options?: { insideDialog?: boolean },
  ) {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    const labels = Array.isArray(selector)
      ? selector
      : selector === "toutiao-cover"
        ? getKeywords("toutiao", "uploadButtonToutiaoCover")
        : selector === "douyin"
          ? getKeywords("douyin", "uploadButtonDouyin")
          : getKeywords("douyin", "uploadButtonDefault");
    const imageWords = getKeywords("douyin", "imageWords");
    const imageMode =
      selector === "toutiao-cover" ||
      (Array.isArray(selector) &&
        selector.some((value) =>
          imageWords.some((word) => value.includes(word)),
        ));
    const before = (await this.getFileInputs(wc).catch(() => [])).map(
      (input) => input.nodeId,
    );
    let chooserNodeId: number | undefined;
    const listener = (_event: Electron.Event, method: string, params: any) => {
      if (method === "Page.fileChooserOpened")
        chooserNodeId = params.backendNodeId;
    };
    wc.debugger.on("message", listener);
    // Page.fileChooserOpened 属于 Page domain，必须先 enable 才会派发
    // （B站 chooser 路径有，头条封面路径此前漏掉——2026-11-07 Ripple
    // 批次实证 local-chooser false、从未收到 chooser 事件）
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Page.enable").catch(() => undefined);
    await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", {
      enabled: true,
    });
    try {
      // 文件选择器必须由真实用户手势触发：clickButtonByText 的 trusted
      // 坐标分支只对"发布/发表"文本启用，程序化 element.click() 不算
      // 用户激活，浏览器不会打开 chooser、也不会派发
      // Page.fileChooserOpened（2026-11-07 Ling 批次实证
      // chooser-js-input-click 0 / local-chooser false）。这里用 CDP
      // Input.dispatchMouseEvent 做可信点击。
      const point = (await wc
        .executeJavaScript(
          "((labels,insideDialog)=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const inDialog=e=>{for(let p=e.parentElement;p;p=p.parentElement){const c=String(p.className||'')+' '+(p.id||'')+' '+(p.tagName||'');if(/modal|Modal|dialog|Dialog|popup|Popup/.test(c)||p.getAttribute?.('role')==='dialog')return true}return false};for(const label of labels){const c=all(document).filter(e=>visible(e)&&(e.textContent||'').trim()===label&&e.children.length<5&&(!insideDialog||inDialog(e)));c.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});const t=c[0];if(!t)continue;t.scrollIntoView({block:'center'});const r=t.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),label}}return null})(" +
            JSON.stringify(labels) +
            "," +
            String(options?.insideDialog === true) +
            ")",
        )
        .catch(() => null)) as {
        x: number;
        y: number;
        label: string;
      } | null;
      let clicked = false;
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: point.x,
          y: point.y,
        });
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: point.x,
          y: point.y,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await sleep(120);
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: point.x,
          y: point.y,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        clicked = true;
        await writeBrowserLog(
          "chooser-trusted-click " + JSON.stringify(point),
        );
      } else {
        clicked = await this.clickButtonByText(wc, labels, true, true);
      }
      if (!clicked) throw new Error(labels.join("/") + "上传按钮不存在");
      // 兜底预备：真实 CDP 点击可能被浮层遮挡/坐标偏移而未唤起 chooser
      // （2026-11-05 头条封面本地上传页签实证：按钮点了但 30s 无 chooser、
      // 无新 input）。等待 6s 后程序化 click 匹配类型的 file input，
      // 拦截模式下页面会收到真实 chooser 事件链。
      const acceptRe = imageMode
        ? "/(image\\/|\\.(jpg|jpeg|png|webp|gif|bmp))/i"
        : "/(video\\/|\\.(mp4|flv|avi|wmv|mov|webm|mkv|m4v|mpg|mpeg|ts|rm|rmvb|3gp|f4v))/i";
      let jsInputClicked = false;
      const start = Date.now();
      while (Date.now() - start < 15000) {
        if (chooserNodeId) {
          await wc.debugger.sendCommand("DOM.setFileInputFiles", {
            backendNodeId: chooserNodeId,
            files: [file],
          });
          await writeBrowserLog("chooser-event-node " + String(chooserNodeId));
          return;
        }
        const inputs = await this.getFileInputs(wc).catch(() => []);
        // 图片模式：平台动态创建的封面 input 常无 accept 或用
        // ".jpg,.png" 扩展名列表，旧逻辑只认 /image/i 会把刚出现的
        // 控件整个漏掉（2026-11-07 Ripple 批次实证 local-input false
        // 后 chooser 也失败）。改为排除视频 input，其余都算候选，
        // 优先本次新出现的节点
        const candidates = inputs.filter((input) =>
          imageMode
            ? !/video/i.test(input.accept)
            : /video/i.test(input.accept) || !/image/i.test(input.accept),
        );
        const fresh = candidates.filter(
          (input) => !before.includes(input.nodeId),
        );
        const target = fresh.at(-1) || candidates.at(-1);
        if (target && Date.now() - start > 800) {
          await this.setFileInput(wc, target.nodeId, [file]);
          await writeBrowserLog(
            "chooser-input-node " +
              JSON.stringify({ nodeId: target.nodeId, accept: target.accept }),
          );
          return;
        }
        if (!jsInputClicked && Date.now() - start > 4000) {
          jsInputClicked = true;
          const jsClicked = await wc
            .executeJavaScript(
              "((re,imageMode)=>{const all=root=>{const r=[];for(const e of root.querySelectorAll('input[type=file]'))r.push(e);for(const e of root.querySelectorAll('*'))if(e.shadowRoot)r.push(...all(e.shadowRoot));return r};const matched=all(document).filter(e=>imageMode?!/video/i.test(e.accept||''):re.test(e.accept||''));const ordered=matched.sort((a,b)=>((b.getClientRects?.().length>0)?1:0)-((a.getClientRects?.().length>0)?1:0));let n=0;for(const t of ordered){try{t.click();n++}catch(e){}}return n})(" +
                acceptRe +
                "," +
                JSON.stringify(imageMode) +
                ")",
            )
            .catch(() => 0);
          await writeBrowserLog(
            "chooser-js-input-click " + String(jsClicked),
          );
        }
        await sleep(400);
      }
      throw new Error(labels.join("/") + "未产生可用文件控件");
    } finally {
      wc.debugger.removeListener("message", listener);
      await wc.debugger
        .sendCommand("Page.setInterceptFileChooserDialog", { enabled: false })
        .catch(() => undefined);
    }
  }
  private async chooseFileFromInput(
    wc: Electron.WebContents,
    backendNodeId: number,
    file: string,
  ) {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("Page.enable");
    await wc.debugger.sendCommand("DOM.enable");
    const flattened = await wc.debugger.sendCommand(
      "DOM.getFlattenedDocument",
      { depth: -1, pierce: true },
    );
    const nodes = flattened.nodes as Array<{
      nodeId: number;
      backendNodeId?: number;
      parentId?: number;
      nodeName: string;
    }>;
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    let current = nodes.find(
      (node) => (node.backendNodeId || node.nodeId) === backendNodeId,
    );
    const points: Array<{
      nodeId: number;
      x: number;
      y: number;
      width: number;
      height: number;
      depth: number;
    }> = [];
    for (let depth = 0; current && depth < 10; depth++) {
      try {
        const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
          nodeId: current.nodeId,
        });
        const quad = (model.model.border || model.model.content) as number[];
        const xs = [quad[0], quad[2], quad[4], quad[6]],
          ys = [quad[1], quad[3], quad[5], quad[7]],
          width = Math.max(...xs) - Math.min(...xs),
          height = Math.max(...ys) - Math.min(...ys);
        if (width > 20 && height > 20 && width < 1200 && height < 800)
          points.push({
            nodeId: current.nodeId,
            x: xs.reduce((sum, value) => sum + value, 0) / 4,
            y: ys.reduce((sum, value) => sum + value, 0) / 4,
            width,
            height,
            depth,
          });
      } catch {}
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    points.sort(
      (a, b) => a.depth - b.depth || a.width * a.height - b.width * b.height,
    );
    const target = points[0];
    if (!target) throw new Error("无法定位视频号上传控件的可点击区域");
    const inputNode = nodes.find(
      (node) => (node.backendNodeId || node.nodeId) === backendNodeId,
    );
    const ancestry: Array<Record<string, unknown>> = [];
    current = inputNode;
    for (let depth = 0; current && depth < 10; depth++) {
      const outerHTML = await wc.debugger
        .sendCommand("DOM.getOuterHTML", { nodeId: current.nodeId })
        .then((result) => String(result.outerHTML || "").slice(0, 4000))
        .catch(() => "");
      const objectId = await wc.debugger
        .sendCommand("DOM.resolveNode", { nodeId: current.nodeId })
        .then((result) => result.object?.objectId as string | undefined)
        .catch(() => undefined);
      const listeners = objectId
        ? await wc.debugger
            .sendCommand("DOMDebugger.getEventListeners", { objectId })
            .then((result) =>
              (result.listeners || []).map((listener: any) => ({
                type: listener.type,
                useCapture: listener.useCapture,
                passive: listener.passive,
                scriptId: listener.scriptId,
                lineNumber: listener.lineNumber,
              })),
            )
            .catch(() => [])
        : [];
      ancestry.push({
        depth,
        nodeId: current.nodeId,
        nodeName: current.nodeName,
        outerHTML,
        listeners,
      });
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    let chooserNodeId: number | undefined;
    let chooserOpened = false;
    const listener = (_event: Electron.Event, method: string, params: any) => {
      if (method !== "Page.fileChooserOpened") return;
      chooserOpened = true;
      chooserNodeId = params.backendNodeId || backendNodeId;
      void writeBrowserLog(
        "weixin-file-chooser-opened " + JSON.stringify(params),
      );
    };
    wc.debugger.on("message", listener);
    await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", {
      enabled: true,
    });
    try {
      await writeBrowserLog(
        "weixin-upload-click " +
          JSON.stringify({ backendNodeId, target, points, ancestry }).slice(
            0,
            30000,
          ),
      );
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: target.x,
        y: target.y,
      });
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: target.x,
        y: target.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await sleep(120);
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: target.x,
        y: target.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      const startedAt = Date.now();
      while (!chooserOpened && Date.now() - startedAt < 10000) await sleep(100);
      if (!chooserOpened)
        throw new Error("点击视频号上传区域后未打开文件选择器");
      await wc.debugger.sendCommand("DOM.setFileInputFiles", {
        backendNodeId: chooserNodeId || backendNodeId,
        files: [file],
      });
    } finally {
      wc.debugger.removeListener("message", listener);
      await wc.debugger
        .sendCommand("Page.setInterceptFileChooserDialog", { enabled: false })
        .catch(() => undefined);
    }
  }
  private async waitForFileInputNearTexts(
    wc: Electron.WebContents,
    texts: string[],
    timeout: number,
  ) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      for (const text of texts) {
        try {
          const input = await this.findFileInputNearText(wc, text);
          if (input) return input;
        } catch {}
      }
      await sleep(500);
    }
    return undefined;
  }
  /**
   * 挂载快手上传链路网络探针：记录上传前置（pre/config/domain）、分片上传
   * （api/upload*）、发布提交与身份验证请求的状态、失败原因与挂起项。
   * 2026-12-23 实证：快手任务停在 0%「上传中」直至超时，页面已进入上传态，
   * 需要区分是请求挂起、身份验证弹窗还是服务端拒绝。
   */
  private async installKuaishouNetworkProbe(
    wc: Electron.WebContents,
  ): Promise<
    | {
        listener: (_event: Electron.Event, method: string, params: any) => void;
        state: KuaishouNetworkProbeState;
      }
    | undefined
  > {
    const state: KuaishouNetworkProbeState = {
      events: [],
      pending: new Map(),
    };
    const pushEvent = (text: string) => {
      state.events.push(new Date().toISOString().slice(11, 23) + " " + text);
      if (state.events.length > 120)
        state.events.splice(0, state.events.length - 120);
    };
    const relevantUrl = (url: string) =>
      /(?:api\/upload|rest\/cp\/works|forward\/cp|upload\/|upload\?|publish|submit|verify|identity|captcha)/i.test(
        url,
      ) &&
      !/\.(?:js|css|png|jpe?g|webp|gif|svg|woff2?|ttf|map)(?:\?|$)/i.test(url);
    try {
      if (!wc.debugger.isAttached()) {
        try {
          wc.debugger.attach("1.3");
        } catch (error) {
          await writeBrowserLog(
            "kuaishou-debugger-attach-failed " + String(error),
          );
          return undefined;
        }
      }
      await cdpWithTimeout(
        wc.debugger.sendCommand("Network.enable"),
        10000,
        "kuaishou-network-enable",
      );
      const listener = (_event: Electron.Event, method: string, params: any) => {
        if (method === "Network.requestWillBeSent") {
          const { requestId, request, type } = params as {
            requestId?: string;
            type?: string;
            request?: { url?: string; method?: string; postData?: string };
          };
          if (!requestId || !request?.url || !relevantUrl(request.url)) return;
          if (type && /^(Script|Stylesheet|Image|Font|Media)$/.test(type))
            return;
          const methodName = request.method || "GET";
          const url = request.url.split("?")[0].slice(0, 220);
          state.pending.set(requestId, {
            method: methodName,
            url,
            startedAt: Date.now(),
          });
          pushEvent(
            "req " +
              methodName +
              " " +
              url +
              " len=" +
              (request.postData || "").length,
          );
          void writeBrowserLog(
            "kuaishou-net-request " +
              JSON.stringify({
                method: methodName,
                url,
                bodyLength: (request.postData || "").length,
              }),
          );
          return;
        }
        if (method === "Network.responseReceived") {
          const { requestId, response } = params as {
            requestId?: string;
            response?: { url?: string; status?: number };
          };
          const pending = requestId ? state.pending.get(requestId) : undefined;
          if (!pending) return;
          pending.status = response?.status ?? 0;
          const elapsedMs = Date.now() - pending.startedAt;
          pushEvent(
            "res " +
              pending.status +
              " " +
              pending.url +
              " (" +
              elapsedMs +
              "ms)",
          );
          void writeBrowserLog(
            "kuaishou-net-response " +
              JSON.stringify({
                status: pending.status,
                url: pending.url,
                elapsedMs,
              }),
          );
          return;
        }
        if (method === "Network.loadingFailed") {
          const { requestId, errorText, canceled } = params as {
            requestId?: string;
            errorText?: string;
            canceled?: boolean;
          };
          const pending = requestId ? state.pending.get(requestId) : undefined;
          if (!requestId || !pending) return;
          state.pending.delete(requestId);
          const elapsedMs = Date.now() - pending.startedAt;
          pushEvent(
            "fail " +
              (errorText || "unknown") +
              " canceled=" +
              String(Boolean(canceled)) +
              " " +
              pending.url,
          );
          void writeBrowserLog(
            "kuaishou-net-failed " +
              JSON.stringify({
                url: pending.url,
                errorText: errorText || "",
                canceled: Boolean(canceled),
                elapsedMs,
              }),
          );
          return;
        }
        if (method === "Network.loadingFinished") {
          const { requestId, encodedDataLength } = params as {
            requestId?: string;
            encodedDataLength?: number;
          };
          const pending = requestId ? state.pending.get(requestId) : undefined;
          if (!requestId || !pending) return;
          state.pending.delete(requestId);
          pushEvent(
            "done " +
              pending.url +
              " " +
              (encodedDataLength ?? 0) +
              "B (" +
              (Date.now() - pending.startedAt) +
              "ms)",
          );
        }
      };
      wc.debugger.on("message", listener);
      void writeBrowserLog("kuaishou-network-probe-installed");
      return { listener, state };
    } catch (error) {
      await writeBrowserLog("kuaishou-network-probe-failed " + String(error));
      return undefined;
    }
  }
  /**
   * 挂载抖音发布 API 响应监听。必须在页面加载完成后调用：about:blank 上
   * 的 debugger.attach / Network.enable 会永久挂起（2026-10-26 抖音任务
   * 卡在"等待自动发布"实证）。所有 CDP 调用都带超时护栏。
   */
  private async installDouyinNetworkProbe(
    wc: Electron.WebContents,
  ): Promise<
    ((_event: Electron.Event, method: string, params: any) => void) | undefined
  > {
    return this.installPublishRequestProbe(wc, "douyin");
  }
  /**
   * 挂载发布请求探针：抓取平台**发布接口的请求体**，从中提取原创声明标记。
   * 这是"原创到底有没有随发布请求提交"的权威证据——比看页面控件状态更可靠，
   * 因为服务端只认请求体里的字段。
   */
  private async installPublishRequestProbe(
    wc: Electron.WebContents,
    platform: string,
  ): Promise<
    ((_event: Electron.Event, method: string, params: any) => void) | undefined
  > {
    try {
      if (!wc.debugger.isAttached()) {
        // attach 是同步方法，失败会直接抛错，不能当 Promise 用超时护栏包。
        try {
          wc.debugger.attach("1.3");
        } catch (error) {
          await writeBrowserLog(
            platform + "-debugger-attach-failed " + String(error),
          );
          return undefined;
        }
      }
      await cdpWithTimeout(
        wc.debugger.sendCommand("Network.enable"),
        10000,
        platform + "-network-enable",
      );
      const publishUrl =
        platform === "douyin"
          ? /(aweme\/v1\/(video|post)\/publish|publish\/video|aweme\/v1\/create)/i
          : /(publish|note|create|upload)/i;
      // 抖音发布请求探针（2026-11-10 补）：原 publishUrl 正则漏掉了真实
      // 发布接口，导致"点了发布但请求没发出"无法取证。改为记录
      // creator.douyin.com / aweme 域下的**所有 POST**（只记 path +
      // method + body 长度，不记 body，避免日志爆炸），这样下次失败能
      // 直接看到：发布请求到底发没发、发了哪个接口。
      const listener = (_event: Electron.Event, method: string, params: any) => {
        if (method === "Network.requestWillBeSent") {
          const request = (
            params as {
              request?: { url?: string; method?: string; postData?: string };
            }
          ).request;
          if (!request?.url || request.method !== "POST") return;
          const isDouyinPost =
            platform === "douyin" &&
            /^https:\/\/[^/]*douyin\.com\//.test(request.url);
          if (!publishUrl.test(request.url)) {
            if (!isDouyinPost) return;
            // 抖音：非"已知发布接口"的 POST 也留一条 path 摘要
            const postPath = request.url.split("?")[0].slice(0, 200);
            const bodyLength = (request.postData || "").length;
            // 发布受理证据：抖音真实发布接口路径已由 2026-11-11 实测
            // 自测确认 —— 点击"发布"后 245ms 发出
            //   POST https://creator.douyin.com/web/api/media/aweme/create_v2/
            // （旧探针的正则漏掉了它，导致"点了发布但请求没发出"无法取证）。
            // 判据必须**精确**：不能只看 bodyLength —— 视频分片上传
            // （tos-d-x-lf.../upload/v1/...，bodyLength 24KB~266KB）与封面
            // 生成（/aweme/v1/cover/gen/post/）都会超过阈值，若误判成
            // "已受理"，护栏就会阻止必要的重试点击。
            // 命中发布接口 → 平台已受理本次提交，此时**绝不能再点一次**
            // （否则同一条作品发两遍）。
            const isPublishApi =
              /^https:\/\/creator\.douyin\.com\/web\/api\/media\/aweme\/create/.test(
                postPath,
              ) ||
              /^https:\/\/creator\.douyin\.com\/aweme\/v1\/web\/aweme\/post/.test(
                postPath,
              );
            if (isPublishApi) {
              this.douyinPublishPosted.add(wc.id);
              void writeBrowserLog(
                "douyin-publish-request " +
                  JSON.stringify({ path: postPath, bodyLength }),
              );
            }
            void writeBrowserLog(
              "douyin-post-request " +
                JSON.stringify({
                  path: postPath,
                  bodyLength,
                  publishLike: isPublishApi,
                }),
            );
            return;
          }
          const body = request.postData || "";
          const urlShort = request.url.slice(0, 200);
          // 从请求体里找原创/声明相关字段（不同平台字段名不同）
          const originalMatch = body.match(
            /"[^"]*(original|declare|declaration|statement|is_original|original_flag)[^"]*"\s*:\s*[^,}&]{1,40}/gi,
          );
          void writeBrowserLog(
            platform +
              "-publish-original-field " +
              JSON.stringify({
                url: urlShort,
                bodyLength: body.length,
                fields: originalMatch ? originalMatch.slice(0, 8) : [],
                // 完整落盘请求体（截断）：字段名匹配不到时也能人工核验，
                // 例如小红书 v2/note 里若平台剥离了原创字段，这里一目了然
                body: body.slice(0, 3500),
              }),
          );
          return;
        }
        if (method !== "Network.responseReceived") return;
        const response = (
          params as { response?: { url?: string; status?: number } }
        ).response;
        if (!response?.url) return;
        // 抖音：2026-11-10 全日志实证，原探针两处正则都漏掉真实发布
        // 接口 —— 请求侧只认 aweme/v1/(video|post)/publish，响应侧只认
        // publish|aweme/v1/(video|post)|creator/content，实际抖音的发布
        // 接口路径不在其中，导致"点击发布后到底有没有发请求"无法取证。
        // 这里放宽为：creator.douyin.com 上的所有接口响应都留痕（只记
        // path + status，不记 body，量可控）。
        const isDouyinApi =
          platform === "douyin" &&
          /^https:\/\/[^/]*douyin\.com\/aweme\/|^https:\/\/creator\.douyin\.com\//.test(
            response.url,
          );
        if (
          !isDouyinApi &&
          !/(publish|aweme\/v1\/(video|post)|creator\/content)/i.test(
            response.url,
          )
        )
          return;
        void writeBrowserLog(
          platform +
            "-network " +
            JSON.stringify({
              status: response.status,
              url: response.url.slice(0, 300),
            }),
        );
      };
      wc.debugger.on("message", listener);
      return listener;
    } catch (error) {
      await writeBrowserLog(
        platform + "-network-listener-failed " + String(error),
      );
      return undefined;
    }
  }
  /**
   * 在页面上按文本定位一个复选/开关控件并确保其被勾选。
   *
   * 三段式（探测 → 点击 → 复验），2026-10-26 取证驱动：
   * 1) 逐 frame 扫描（主 frame + 子 frame）：抖音/小红书发布页是微前端，
   *    声明控件可能在 iframe 内，只查主 frame 会全部落空。
   * 2) 状态读不到（null）时**照样点击**：小红书的"原创声明"是自定义
   *    switch（标签 class="custom-switch-text-desc"，无 checked/aria-checked），
   *    旧逻辑 `before===false 才点` 导致永远不点（19:11 批次实证：
   *    找到控件 before=null after=null，从未点击）。
   * 3) 点击后复验并记录控件身份（label/HTML/所在 frame/状态变化），
   *    才能证明勾中的是"声明原创"而不是页面上别的复选框。
   */
  private async ensureCheckboxByText(
    wc: Electron.WebContents,
    platform: string,
    words: string[],
    logTag: string,
    attempts = 3,
  ): Promise<{
    ok: boolean;
    checked?: boolean | null;
    label?: string;
    frame?: string;
  }> {
    const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
    const attemptsLog: Array<Record<string, unknown>> = [];
    const mark = "data-multipublish-probe";
    const publishButtonWords = kwJson(platform, "publishButtons");
    const expanderReSrc = kwExactSrcJson(platform, "originalExpanderWords");
    const matchWords = JSON.stringify(words);
    for (let round = 0; round < attempts; round++) {
      if (round > 0) {
        // 平台发布表单是异步渲染的：抖音 content/upload 会自动跳到
        // content/post/video（发布设置页），新页面上的声明/同步控件要过
        // 几秒才出现（19:11 批次实证：首扫时新页尚未渲染，四个目标全部落空）。
        await sleep(3000);
      }
      // 等待页面出现"发布"按钮，确保表单主体已渲染完毕
      await wc
        .executeJavaScript(
          "(()=>{const words=" +
            publishButtonWords +
            ";const b=[...document.querySelectorAll('button')].find(x=>words.includes((x.textContent||'').trim()));if(b){b.scrollIntoView({block:'center'});return true}return false})()",
        )
        .catch(() => false);
      for (const frame of frames) {
      // 阶段一：探测候选控件（只标记，不点击）
      const probe = `(()=>{
        const visible=el=>!!el&&!!el.getClientRects&&el.getClientRects().length>0;
        const matchWords=${matchWords};
        const expandRe=new RegExp(${expanderReSrc});
        // 展开折叠区：只点真正的折叠入口。严禁把目标开关自己的文案
        // （声明原创/原创声明）当折叠入口——那会先把开关拨乱
        // （22:53 批次实证：expander 点击与后续点击相互抵消，最终停在未勾选）
        for(const ex of [...document.querySelectorAll('button,div,span,label,a')]
          .filter(e=>visible(e)&&expandRe.test((e.textContent||'').trim()))
          .slice(0,5)){try{(ex.closest('button')||ex).click()}catch{}}
        const isControl=el=>{
          if(!el||el.tagName==='INPUT')return false;
          const cls=String(el.className||'');
          if(/text|desc|label|icon|arrow|tip|title/i.test(cls))return false;
          return /switch|checkbox|toggle/i.test(cls)||el.getAttribute('role')==='switch';
        };
        const stateOf=el=>{
          if(!el)return null;
          if(el.checked!==undefined)return !!el.checked;
          const aria=el.getAttribute&&el.getAttribute('aria-checked');
          if(aria==='true'||aria==='false')return aria==='true';
          const cls=String(el.className||'');
          // 注意："unchecked" 包含 "checked" 子串，必须先排除
          // （22:16 批次实证：d-switch-simulator unchecked 被误读为已勾选）
          if(/(^|[\s-])unchecked([\s-]|$)/i.test(cls))return false;
          if(/checked|switched|is-on|is-active|active|selected|opened/i.test(cls))return true;
          const inner=el.querySelector&&el.querySelector('[class*=checked]:not([class*=unchecked])');
          if(inner)return true;
          return null;
        };
        const texts=[...document.querySelectorAll('*')].filter(e=>{
          if(e.children&&e.children.length)return false;
          const t=(e.textContent||'').trim();
          return t&&t.length<=40&&matchWords.some(w=>t.includes(w));
        });
        for(const t of texts){
          const label=(t.textContent||'').trim();
          const containers=[];
          let scope=t;
          for(let i=0;i<6&&scope;i++){containers.push(scope);scope=scope.parentElement;}
          for(const root of containers){
            const real=root.querySelector&&root.querySelector('input[type=checkbox],input[type=radio],[role=switch],[role=checkbox]');
            if(real){
              const r=real.getBoundingClientRect();
              // 隐藏 input（0 尺寸）是自定义 switch 的数据载体，真实用户点的是
              // 可视开关容器。React 受控组件通常把 onChange 绑在容器上，
              // 直接 click 隐藏 input 可能不触发框架状态更新
              // （2026-10-26 23:07 实证：input checked 变 true 但发布请求体无原创字段）。
              if(r.width>0&&r.height>0&&visible(real)){
                real.setAttribute('${mark}','1');
                return{ok:true,kind:'control',label,tag:real.tagName,cls:String(real.className||'').slice(0,140),html:(real.outerHTML||'').slice(0,320),state:stateOf(real),disabled:!!real.disabled,scopeText:((root.innerText||root.textContent)||'').trim().slice(0,120),rootHtml:(root.outerHTML||'').slice(0,600)};
              }
              // 找隐藏 input 的可视宿主：先向上找带 switch/checkbox 样式的容器，
              // 再退回"包含 input 的最小可见祖先"
              let host=real.parentElement;
              let hostEl=null;
              for(let i=0;i<4&&host;i++){
                if(/switch|checkbox|toggle/i.test(String(host.className||''))&&visible(host)){hostEl=host;break}
                const hr=host.getBoundingClientRect();
                if(hr.width>0&&hr.height>0&&visible(host)&&hr.width<420&&hr.height<90){hostEl=host}
                host=host.parentElement;
              }
              const target=hostEl||real;
              target.setAttribute('${mark}','1');
              return{ok:true,kind:'control-hidden-input',label,tag:target.tagName,cls:String(target.className||'').slice(0,140),html:(target.outerHTML||'').slice(0,320),state:stateOf(target),disabled:!!real.disabled,inputVisible:false,scopeText:((root.innerText||root.textContent)||'').trim().slice(0,120),rootHtml:(root.outerHTML||'').slice(0,600)};
            }
            const cands=[...(root.querySelectorAll?root.querySelectorAll('[class*=switch],[class*=checkbox],[class*=toggle],[role=switch]'):[])].filter(isControl);
            for(const c of cands){
              const rect=c.getBoundingClientRect();
              if(rect.width<=0||rect.width>420||rect.height<=0||rect.height>90||!visible(c))continue;
              c.setAttribute('${mark}','1');
              return{ok:true,kind:'switch',label,tag:c.tagName,cls:String(c.className||'').slice(0,140),html:(c.outerHTML||'').slice(0,320),state:stateOf(c),scopeText:((root.innerText||root.textContent)||'').trim().slice(0,120),rootHtml:(root.outerHTML||'').slice(0,600)};
            }
            // 卡片式控件：抖音"同步发布"的平台项是图标卡片，没有
            // input/switch class，只能按文本命中元素的祖先卡片来点。
            // 命中文本的最近可点击祖先（带 cursor/role 或本身就是可点 div）
            if(root!==t&&root.tagName!=='SPAN'&&root.tagName!=='B'&&root.tagName!=='I'){
              const rect=root.getBoundingClientRect();
              const txt=((root.innerText||root.textContent)||'').trim();
              if(rect.width>0&&rect.width<360&&rect.height>0&&rect.height<220&&visible(root)&&txt.length<=24){
                const clickable=root.getAttribute('role')==='button'||root.tagName==='BUTTON'||root.tagName==='A'||/cursor-pointer|clickable|selectable|platform-item|sync-item|item/i.test(String(root.className||''));
                if(clickable){
                  root.setAttribute('${mark}','1');
                  return{ok:true,kind:'card',label,tag:root.tagName,cls:String(root.className||'').slice(0,140),html:(root.outerHTML||'').slice(0,320),state:stateOf(root),scopeText:txt.slice(0,120),rootHtml:(root.outerHTML||'').slice(0,600)};
                }
              }
            }
          }
        }
        return{ok:false};
      })()`;
      const found = (await frame
        .executeJavaScript(probe)
        .catch(() => undefined)) as
        | ({ ok: boolean } & Record<string, unknown>)
        | undefined;
      if (!found?.ok) {
        if (found) attemptsLog.push({ round, frame: frame.url, ...found });
        continue;
      }
      // 阶段二：点击。优先用真实鼠标事件（Input.dispatchMouseEvent），
      // 平台自绘的 switch/卡片只响应 trusted 事件，el.click() 会被忽略。
      // 必须先 scrollIntoView：声明开关常在视口之外（22:16 批次实证：
      // 开关 y≈1108 超出视口高度，未滚动时 CDP 点击坐标落空，class
      // 点击后依然是 unchecked）。
      await frame
        .executeJavaScript(
          `(()=>{const el=document.querySelector('[${mark}="1"]');if(!el)return false;el.scrollIntoView({block:'center'});return true})()`,
        )
        .catch(() => false);
      await sleep(600);
      // 子 frame 的元素坐标是 frame 内坐标系，CDP 鼠标事件用主视口坐标，
      // 需要加上 iframe 在主页面里的偏移（抖音声明控件在 iframe 内）
      let frameOffset = { ox: 0, oy: 0 };
      if (frame !== wc.mainFrame) {
        const offset = (await wc.mainFrame
          .executeJavaScript(
            `(()=>{const url=${JSON.stringify(frame.url.slice(0, 120))};
              const ifr=[...document.querySelectorAll('iframe')].find(f=>(f.src||'')===url||(f.src||'').split('?')[0]===url.split('?')[0]);
              if(!ifr)return null;const r=ifr.getBoundingClientRect();return{ox:Math.round(r.left),oy:Math.round(r.top)};})()`,
          )
          .catch(() => undefined)) as { ox: number; oy: number } | undefined;
        if (offset) frameOffset = offset;
      }
      const clickInfo = (await frame
        .executeJavaScript(
          `(()=>{const el=document.querySelector('[${mark}="1"]');if(!el)return null;
            const r=el.getBoundingClientRect();
            return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),w:Math.round(r.width),h:Math.round(r.height),tag:el.tagName};})()`,
        )
        .catch(() => undefined)) as
        | { x: number; y: number; w: number; h: number; tag: string }
        | undefined;
      // 阶段二+三：点击与复验的自纠错循环。平台自绘 switch 对点击方式很
      // 挑剔：真实鼠标事件、JS click、原生 setter+change 各有生效场景，
      // 每试一种就读一次真实状态，勾上为止（最多三种策略）。
      const verifyScript = `(()=>{const el=document.querySelector('[${mark}="1"]');if(!el)return null;
            const stateOf=el=>{
              if(el.checked!==undefined)return !!el.checked;
              const aria=el.getAttribute&&el.getAttribute('aria-checked');
              if(aria==='true'||aria==='false')return aria==='true';
              const cls=String(el.className||'');
              if(/(^|[\\s-])unchecked([\\s-]|$)/i.test(cls))return false;
              if(/checked|switched|is-on|is-active|active|selected|opened/i.test(cls))return true;
              const inner=el.querySelector&&el.querySelector('[class*=checked]:not([class*=unchecked])');
              if(inner)return true;
              return null;
            };
            const input=el.matches('input')?el:(el.closest('label')?.querySelector('input[type=checkbox]')||el);
            return{state:stateOf(el),inputState:stateOf(input),html:(el.outerHTML||'').slice(0,320),cls:String(el.className||'').slice(0,140)};})()`;
      const readState = async () => {
        const v = (await frame
          .executeJavaScript(verifyScript)
          .catch(() => undefined)) as Record<string, unknown> | undefined;
        verify = v;
        const state = (v?.state ?? null) as boolean | null;
        const inputState = (v?.inputState ?? null) as boolean | null;
        after = state ?? inputState;
        return after;
      };
      const strategyLog: Array<Record<string, unknown>> = [];
      let clicked = false;
      let after: boolean | null = null;
      let verify: Record<string, unknown> | undefined;
      // 策略1：CDP 真实鼠标事件（trusted 事件，自绘组件的首选）
      if (clickInfo && clickInfo.w > 0 && clickInfo.h > 0) {
        try {
          if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: clickInfo.x + frameOffset.ox,
            y: clickInfo.y + frameOffset.oy,
          });
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mousePressed",
            x: clickInfo.x + frameOffset.ox,
            y: clickInfo.y + frameOffset.oy,
            button: "left",
            buttons: 1,
            clickCount: 1,
          });
          await sleep(120);
          await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
            type: "mouseReleased",
            x: clickInfo.x + frameOffset.ox,
            y: clickInfo.y + frameOffset.oy,
            button: "left",
            buttons: 0,
            clickCount: 1,
          });
          clicked = true;
        } catch {}
      }
      await sleep(700);
      after = await readState();
      strategyLog.push({ strategy: "cdp-click", clicked, after, cls: verify?.cls });
      // 策略2：JS click（点击 label 或 input 本体）
      if (after !== true) {
        clicked = (
          await frame
            .executeJavaScript(
              `(()=>{const el=document.querySelector('[${mark}="1"]');if(!el)return false;
              const input=el.matches('input')?el:(el.closest('label')?.querySelector('input[type=checkbox]')||el);
              try{(input.closest('label')||input).click()}catch{}
              return true;})()`,
            )
            .catch(() => false)
        ) === true;
        await sleep(700);
        after = await readState();
        strategyLog.push({ strategy: "js-click", clicked, after, cls: verify?.cls });
      }
      // 策略3：原生 setter + change 事件——React 受控组件的标准驱动方式，
      // 直接绕过 DOM 点击的事件转发链路
      if (after !== true) {
        clicked = (
          await frame
            .executeJavaScript(
              `(()=>{const el=document.querySelector('[${mark}="1"]');if(!el)return false;
              const input=el.matches('input')?el:(el.querySelector('input[type=checkbox]')||el.closest('label')?.querySelector('input[type=checkbox]'));
              if(!input)return false;
              const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked').set;
              setter.call(input,true);
              input.dispatchEvent(new Event('click',{bubbles:true}));
              input.dispatchEvent(new Event('change',{bubbles:true}));
              return true;})()`,
            )
            .catch(() => false)
        ) === true;
        await sleep(700);
        after = await readState();
        strategyLog.push({ strategy: "native-setter", clicked, after, cls: verify?.cls });
      }
      const record = {
        frame: frame.url ? frame.url.slice(0, 160) : "",
        kind: found.kind,
        label: found.label,
        controlTag: found.tag,
        controlCls: found.cls,
        controlHtml: found.html,
        scopeText: found.scopeText,
        before: found.state ?? null,
        after,
        clicked,
        stateReadable: after !== null,
        strategies: strategyLog,
        verifyHtml: verify?.html,
      };
      attemptsLog.push(record);
      await writeBrowserLog(logTag + " " + JSON.stringify(record));
      if (!clicked) continue;
      return {
        ok: true,
        checked: after === true,
        label: typeof found.label === "string" ? found.label : undefined,
        frame: record.frame,
      };
      }
    }
    await writeBrowserLog(
      logTag + " no-visible-control " + JSON.stringify(attemptsLog),
    );
    return { ok: false };
  }


  private async waitAndClickButton(
    wc: Electron.WebContents,
    texts: string[],
    timeout: number,
    preferBottom = true,
  ) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await this.clickButtonByText(wc, texts, preferBottom)) return true;
      } catch {}
      await sleep(500);
    }
    return false;
  }
  private async waitForMatchingFileInput(
    wc: Electron.WebContents,
    kind: "video" | "image",
    timeout: number,
    excluded: number[] = [],
  ) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const inputs = await this.getFileInputs(wc);
        const candidates = inputs.filter(
          (input) =>
            !excluded.includes(input.nodeId) &&
            (kind === "image"
              ? /image/i.test(input.accept)
              : /video/i.test(input.accept) || !/image/i.test(input.accept)),
        );
        if (candidates.length) return candidates[0];
      } catch {}
      await sleep(500);
    }
    return undefined;
  }
  private async uploadFileByActions(
    wc: Electron.WebContents,
    file: string,
    kind: "video" | "image",
    actions: string[],
    excluded: number[] = [],
    timeout = 30000,
  ) {
    const before = (await this.getFileInputs(wc).catch(() => [])).map(
      (input) => input.nodeId,
    );
    const clicked = await this.waitAndClickButton(
      wc,
      actions,
      Math.min(timeout, 15000),
      false,
    );
    if (!clicked) return false;
    const fresh = await this.waitForMatchingFileInput(
      wc,
      kind,
      Math.min(timeout, 15000),
      [...excluded, ...before],
    );
    if (fresh) {
      await this.setFileInput(wc, fresh.nodeId, [file]);
      return true;
    }
    try {
      await this.chooseFileFromButton(wc, actions, file);
      return true;
    } catch {}
    const existing = await this.waitForMatchingFileInput(
      wc,
      kind,
      Math.min(timeout, 5000),
      excluded,
    );
    if (existing) {
      await this.setFileInput(wc, existing.nodeId, [file]);
      return true;
    }
    return false;
  }
  private async waitForFileInputs(wc: Electron.WebContents, timeout: number) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const inputs = await this.getFileInputs(wc);
        if (inputs.length) return inputs;
      } catch {}
      // 被重定向到登录页时立即退出，不再空等整个超时窗口
      // （2026-11-10 头条实证：登录页找控件白等 3 分钟）
      const currentUrl = wc.getURL();
      try {
        if (
          /^\/(login|passport|signin|auth)(\/|$)/i.test(
            new URL(currentUrl).pathname,
          )
        ) {
          await writeBrowserLog(
            "file-input-login-redirect " + currentUrl.slice(0, 220),
          );
          return [];
        }
      } catch {}
      await sleep(1500);
    }
    const frames = await Promise.all(
      [wc.mainFrame, ...wc.mainFrame.framesInSubtree].map(async (frame) => {
        const snapshot = await frame
          .executeJavaScript(
            "(()=>({url:location.href,readyState:document.readyState,visibility:document.visibilityState,hidden:document.hidden,inputs:document.querySelectorAll('input[type=file],input[accept]').length,text:(document.body?.innerText||'').slice(0,1200)}))()",
          )
          .catch((error) => ({ error: String(error) }));
        return snapshot;
      }),
    );
    await writeBrowserLog(
      "file-input-timeout " +
        redactWeixinDiagnostic(
          JSON.stringify({ url: wc.getURL(), frames }),
          12000,
        ),
    );
    return [];
  }
  private async getFileInputs(wc: Electron.WebContents) {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("DOM.enable");
    const flattened = await wc.debugger.sendCommand(
      "DOM.getFlattenedDocument",
      { depth: -1, pierce: true },
    );
    const result: {
      nodeId: number;
      accept: string;
      attributes: Record<string, string>;
    }[] = [];
    for (const node of flattened.nodes as Array<{
      nodeId: number;
      nodeName: string;
      attributes?: string[];
      backendNodeId?: number;
    }>) {
      if (node.nodeName !== "INPUT") continue;
      const attributes = node.attributes || [];
      const values = new Map<string, string>();
      for (let index = 0; index < attributes.length; index += 2)
        values.set(attributes[index], attributes[index + 1] || "");
      const type = (values.get("type") || "").toLowerCase(),
        accept = values.get("accept") || "";
      if (type === "file" || accept)
        result.push({
          nodeId: node.backendNodeId || node.nodeId,
          accept,
          attributes: Object.fromEntries(values),
        });
    }
    return result;
  }
  private async setFileInput(
    wc: Electron.WebContents,
    nodeId: number,
    files: string[],
  ) {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    await wc.debugger.sendCommand("DOM.setFileInputFiles", {
      backendNodeId: nodeId,
      files,
    });
  }
  private async fillContent(
    wc: Electron.WebContents,
    draft: PublishDraft,
    platform: Account["platform"],
    options: { toutiaoStrict?: boolean } = {},
  ) {
    if (platform === "bilibili" || platform === "kuaishou") await sleep(3000);
    const titleLimit =
      platform === "xiaohongshu"
        ? 20
        : platform === "douyin" || platform === "toutiao"
          ? 30
          : platform === "weixin"
            ? 20
          : undefined;
    const title = titleLimit
      ? Array.from(draft.title).slice(0, titleLimit).join("")
      : draft.title;
    if (platform === "weixin") {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("DOM.enable");
      const flattened = await wc.debugger.sendCommand(
        "DOM.getFlattenedDocument",
        { depth: -1, pierce: true },
      );
      const nodes = flattened.nodes as Array<{
        nodeName: string;
        backendNodeId?: number;
        attributes?: string[];
      }>;
      const readAttributes = (node: (typeof nodes)[number]) => {
        const attributes = node.attributes || [];
        const result = new Map<string, string>();
        for (let index = 0; index < attributes.length; index += 2)
          result.set(attributes[index], attributes[index + 1] || "");
        return result;
      };
      const visible = async (node: (typeof nodes)[number]) => {
        if (!node.backendNodeId) return undefined;
        try {
          const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
            backendNodeId: node.backendNodeId,
          });
          const quad = (model.model.border || model.model.content) as number[];
          const width = Math.max(quad[0], quad[2], quad[4], quad[6]) -
            Math.min(quad[0], quad[2], quad[4], quad[6]);
          const height = Math.max(quad[1], quad[3], quad[5], quad[7]) -
            Math.min(quad[1], quad[3], quad[5], quad[7]);
          return width * height > 100 ? width * height : undefined;
        } catch {
          return undefined;
        }
      };
      const candidates = [] as Array<{
        backendNodeId: number;
        area: number;
        kind: "title" | "description";
        score: number;
      }>;
      const weixinTitleHints = getKeywords("weixin", "titleHints");
      const weixinShortTitleHints = getKeywords("weixin", "shortTitleHints");
      for (const node of nodes) {
        const attrs = readAttributes(node);
        const placeholder =
          attrs.get("placeholder") || attrs.get("data-placeholder") || "";
        const isDescription = attrs.has("contenteditable");
        const isTitle =
          node.nodeName === "INPUT" &&
          !/file|hidden/i.test(attrs.get("type") || "") &&
          weixinTitleHints.some((word) => placeholder.includes(word));
        if (!isDescription && !isTitle) continue;
        const area = await visible(node);
        if (!area || !node.backendNodeId) continue;
        candidates.push({
          backendNodeId: node.backendNodeId,
          area,
          kind: isDescription ? "description" : "title",
          score:
            (isDescription ? 0 : 100) +
            (weixinShortTitleHints.some((word) => placeholder.includes(word))
              ? -50
              : 0) -
            Math.min(area / 100000, 10),
        });
      }
      const titleCandidate = candidates
        .filter((candidate) => candidate.kind === "title")
        .sort((a, b) => a.score - b.score || b.area - a.area)[0];
      const descriptionCandidate = candidates
        .filter((candidate) => candidate.kind === "description")
        .sort((a, b) => b.area - a.area)[0];
      const typeInto = async (backendNodeId: number, value: string) => {
        await wc.debugger.sendCommand("DOM.focus", { backendNodeId });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          modifiers: 2,
        });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
        });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
        });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "a",
          code: "KeyA",
          windowsVirtualKeyCode: 65,
          modifiers: 2,
        });
        await wc.debugger.sendCommand("Input.insertText", { text: value });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        await sleep(700);
      };
      if (!titleCandidate || !descriptionCandidate)
        throw new Error(
          "未找到视频号真实短标题或描述控件：" +
            JSON.stringify({
              title: !!titleCandidate,
              description: !!descriptionCandidate,
              candidates: candidates.map(({ kind, area, score }) => ({
                kind,
                area,
                score,
              })),
            }),
        );
      await typeInto(titleCandidate.backendNodeId, title);
      // The title control is an `mp-input` Vue component.  In some Electron
      // builds the native input receives the CDP keystrokes but the component
      // listener does not receive the composed input event, leaving
      // postObjDesc.mpTitle empty even though the textbox visibly contains
      // the title.  Replay the component event as a fallback so the request
      // is built from the same state as a normal user edit.
      let titleComponentResult: unknown = { found: false };
      try {
        const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
          backendNodeId: titleCandidate.backendNodeId,
        });
        const objectId = resolved.object?.objectId;
        if (!objectId) throw new Error("title input object missing");
        const invoked = await wc.debugger.sendCommand(
          "Runtime.callFunctionOn",
          {
            objectId,
            functionDeclaration:
              "function(value){try{this.focus();const proto=Object.getPrototypeOf(this);const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(!setter)throw new Error('value setter missing');setter.call(this,value);this.dispatchEvent(new Event('input',{bubbles:true,composed:true}));this.dispatchEvent(new Event('change',{bubbles:true,composed:true}));this.blur();return{found:true,value:this.value,placeholder:this.getAttribute('placeholder')||''}}catch(error){return{found:false,error:String(error)}}}",
            arguments: [{ value: title }],
            returnByValue: true,
          },
        );
        titleComponentResult = invoked.result?.value || { found: false };
      } catch (error) {
        titleComponentResult = { found: false, error: String(error) };
      }
      await Promise.resolve(titleComponentResult)
        .then((result) =>
          writeBrowserLog(
            "weixin-title-component-input " + JSON.stringify(result),
          ),
        )
        .catch((error) =>
          writeBrowserLog(
            "weixin-title-component-input-error " + String(error),
          ),
        );
      await sleep(800);
      await typeInto(descriptionCandidate.backendNodeId, draft.description);
      const weixinReadHints = JSON.stringify([
        ...weixinTitleHints,
        ...weixinShortTitleHints,
      ]);
      const weixinFilled = await wc.executeJavaScript(
        "(()=>{const titleHints=" +
          weixinReadHints +
          ";const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const visible=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const fields=all(document).filter(e=>visible(e)&&(e.matches?.('input,textarea,[contenteditable]')||e.getAttribute?.('contenteditable')!==null));const title=fields.find(e=>e.tagName==='INPUT'&&titleHints.some(w=>(e.getAttribute('placeholder')||'').includes(w)));const description=fields.find(e=>e.getAttribute('contenteditable')!==null);return{title:typeof title?.value==='string'?title.value:title?.textContent||'',description:description?.textContent||''}})()",
      );
      if (
        weixinFilled.title !== title ||
        !weixinFilled.description.includes(draft.description)
      )
        throw new Error(
          "视频号真实输入未生效：" +
            JSON.stringify({ ...weixinFilled, expectedTitle: title }),
        );
      await writeBrowserLog(
        "weixin-content-typed " + JSON.stringify(weixinFilled).slice(0, 5000),
      );
      return;
    }
    const payload = JSON.stringify({
      title,
      description: draft.description,
      tags: draft.topics,
      platform,
    });
    const genericHints =
      ";const titleHints=" +
      kwJson(platform, "titleHints") +
      ";const descHints=" +
      kwJson(platform, "descriptionHints") +
      ";const tagHints=" +
      kwJson(platform, "tagHints") +
      ";";
    const genericFilled = await wc.executeJavaScript(
      "(()=>{const data=" +
        payload +
        genericHints +
        "const visible=e=>e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const set=(el,value)=>{if(!el)return false;el.focus();if(el.isContentEditable||el.hasAttribute?.('contenteditable')){el.textContent=value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));el.dispatchEvent(new Event('change',{bubbles:true}))}else{let proto=el;let setter;while(proto&&!setter){setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;proto=Object.getPrototypeOf(proto)}setter?setter.call(el,value):el.value=value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));el.dispatchEvent(new Event('change',{bubbles:true}))}el.blur?.();return true};const fields=all(document).filter(e=>visible(e)&&e.matches?.('input,textarea,[contenteditable]'));const hint=e=>(e.getAttribute('placeholder')||e.getAttribute('data-placeholder')||'');const title=fields.find(e=>titleHints.some(w=>hint(e).includes(w)))||fields.find(e=>e.tagName==='INPUT'&&e.type==='text');const description=data.platform==='bilibili'?fields.find(e=>e.tagName==='TEXTAREA'&&descHints.some(w=>hint(e).includes(w)))||fields.find(e=>e.tagName==='TEXTAREA'):fields.find(e=>descHints.some(w=>hint(e).includes(w)))||fields.find(e=>e.tagName==='TEXTAREA')||fields.find(e=>(e.isContentEditable||e.hasAttribute?.('contenteditable'))&&e!==title);const titleSet=set(title,data.title);const descriptionSet=set(description,data.description);const tagField=fields.find(e=>tagHints.some(w=>hint(e).includes(w)));if(tagField&&data.tags.length)set(tagField,data.tags.map(t=>'#'+t).join(' '));return{titleSet,descriptionSet,title:typeof title?.value==='string'?title.value:title?.textContent||'',description:typeof description?.value==='string'?description.value:description?.textContent||'',fieldCount:fields.length}})()",
    );
    if (platform === "toutiao") {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("DOM.enable");
      const flat = await wc.debugger.sendCommand("DOM.getFlattenedDocument", {
        depth: -1,
        pierce: true,
      });
      const toutiaoTitleHints = getKeywords("toutiao", "titleHints");
      const titleNodes = (flat.nodes as Array<{
        nodeName: string;
        backendNodeId?: number;
        attributes?: string[];
      }>).filter((node) => {
        if (node.nodeName !== "INPUT" || !node.backendNodeId) return false;
        const attrs = node.attributes || [];
        for (let i = 0; i < attrs.length; i += 2)
          if (
            attrs[i] === "placeholder" &&
            toutiaoTitleHints.some((word) => (attrs[i + 1] || "").includes(word))
          )
            return true;
        return false;
      });
      const titleNode = titleNodes.at(-1);
      if (titleNode?.backendNodeId) {
        const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
          backendNodeId: titleNode.backendNodeId,
        });
        const objectId = resolved.object?.objectId;
        if (objectId)
          await wc.debugger.sendCommand("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration:
              'function(value){const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set;setter?setter.call(this,value):this.value=value;this.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:value}));this.dispatchEvent(new Event("change",{bubbles:true}));this.dispatchEvent(new Event("blur",{bubbles:true}));return this.value}',
            arguments: [{ value: title }],
            returnByValue: true,
          });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyDown",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Tab",
          code: "Tab",
          windowsVirtualKeyCode: 9,
        });
        await sleep(700);
      }
      // The form re-renders while the video uploads, so the verify query can
      // race a remount and momentarily see zero inputs even though the typed
      // title persists. The editor can also live in a child iframe, where the
      // main document query finds nothing, so poll every frame before
      // declaring the input ineffective.
      const titleQuery =
        "((value)=>{const titleHints=" +
        kwJson("toutiao", "titleHints") +
        ";const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const hint=e=>(e.placeholder||'')+(e.getAttribute('data-placeholder')||'');const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;const inputs=all(document).filter(e=>visible(e)&&e.matches?.('input')&&titleHints.some(w=>hint(e).includes(w)));for(const e of inputs){e.focus();setter?setter.call(e,''):e.value='';e.dispatchEvent(new InputEvent('input',{bubbles:true}));setter?setter.call(e,value):e.value=value;e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));e.dispatchEvent(new Event('change',{bubbles:true}));e.blur?.()}return{values:inputs.map(e=>e.value),placeholders:inputs.map(e=>hint(e)),value:inputs.at(-1)?.value||'',placeholder:inputs.at(-1)?hint(inputs.at(-1))||inputs.at(-1).placeholder||'':''}})(" +
        JSON.stringify(title) +
        ")";
      let titleState: { value: string; placeholder: string } = {
        value: "",
        placeholder: "",
      };
      const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
      for (let attempt = 0; attempt < 8; attempt++) {
        const frameStates: Array<{
          url: string;
          value: string;
          placeholder: string;
        }> = await Promise.all(
          frames.map((frame) =>
            frame
              .executeJavaScript(titleQuery)
              .then((raw) => {
                const state = raw as { value: string; placeholder: string };
                return {
                  url: frame.url,
                  value: state.value,
                  placeholder: state.placeholder,
                };
              })
              .catch(() => ({ url: frame.url, value: "", placeholder: "" })),
          ),
        );
        const matched = frameStates.find((state) => state.value === title);
        if (matched) {
          titleState = {
            value: matched.value,
            placeholder: matched.placeholder,
          };
          break;
        }
        titleState = {
          value: frameStates.at(-1)?.value || "",
          placeholder: frameStates.at(-1)?.placeholder || "",
        };
        await sleep(1200);
      }
      const inputInventoryQuery =
        "(()=>{const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};return{url:location.href,inputs:all(document).filter(e=>visible(e)&&e.matches?.('input,textarea,[contenteditable=true]')).slice(0,30).map(e=>({tag:e.tagName,type:e.type||'',placeholder:e.placeholder||'',dataPlaceholder:e.getAttribute('data-placeholder')||'',aria:e.getAttribute('aria-label')||'',cls:String(e.className||'').slice(0,80),value:typeof e.value==='string'?e.value.slice(0,60):(e.textContent||'').slice(0,60)}))}})()";
      const frameInventories = await Promise.all(
        frames.map((frame) =>
          frame
            .executeJavaScript(inputInventoryQuery)
            .catch(() => ({ url: frame.url, inputs: [] })),
        ),
      );
      await writeBrowserLog(
        "toutiao-content-typed " +
          JSON.stringify({
            genericFilled,
            titleState,
            expectedTitle: title,
            frameCount: frames.length,
            inventories: frameInventories,
          }).slice(0, 16000),
      );
      if (titleState.value !== title) {
        if (options.toutiaoStrict)
          throw new Error(
            "头条标题输入未生效：" +
              JSON.stringify({ titleState, expectedTitle: title }),
          );
        // The first fill runs while the video is still uploading; Toutiao
        // resets the form (title from filename) once processing completes,
        // so only the strict post-upload re-fill may abort the task here.
        await writeBrowserLog(
          "toutiao-title-lenient-mismatch " +
            JSON.stringify({ titleState, expectedTitle: title }),
        );
      }
    }
  }
  private async kuaishouIdentityVerificationPending(
    wc: Electron.WebContents,
  ): Promise<boolean> {
    return (await wc
      .executeJavaScript(
        "(()=>{const vis=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const frame=[...document.querySelectorAll('iframe')].find(f=>vis(f)&&/(?:verify-sms|ztUnionVerify|unified\\/tools\\/verification|identity-verification)/i.test(f.src||''));return !!frame})()",
      )
      .catch(() => false)) as boolean;
  }
  private async setKuaishouVerificationNotice(
    wc: Electron.WebContents,
    visible: boolean,
  ) {
    const script = visible
      ? "(()=>{const id='multipublish-kuaishou-verify-notice';let el=document.getElementById(id);if(!el){el=document.createElement('div');el.id=id;el.style.cssText='position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:12px 20px;background:#d46b08;color:#fff;font:600 15px/1.5 sans-serif;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.3)';el.textContent='快手要求手机号验证：请在下方完成短信验证（需本人操作），验证通过后会自动继续发布，请勿关闭本窗口';(document.body||document.documentElement).appendChild(el);}return true})()"
      : "(()=>{const el=document.getElementById('multipublish-kuaishou-verify-notice');if(el)el.remove();return true})()";
    await wc.executeJavaScript(script).catch(() => false);
  }
  private async flushVerificationSession(wc: Electron.WebContents) {
    try {
      await wc.session.cookies.flushStore();
      wc.session.flushStorageData();
      await writeBrowserLog("kuaishou-verification-session-flushed");
    } catch (error) {
      await writeBrowserLog(
        "kuaishou-verification-session-flush-failed " + String(error),
      );
    }
  }
  private surfaceAutomationWindowForVerification(
    wc: Electron.WebContents,
    title: string,
    onlyIfUnfocused = false,
  ) {
    const win = BrowserWindow.fromWebContents(wc);
    if (!win || win.isDestroyed()) return;
    if (
      onlyIfUnfocused &&
      win.isVisible() &&
      win.isFocused() &&
      !win.isMinimized()
    )
      return;
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.min(1100, Math.max(720, area.width - 80));
    const height = Math.min(820, Math.max(560, area.height - 80));
    win.setTitle(title);
    win.setSkipTaskbar(false);
    win.setBounds({
      x: area.x + Math.max(0, Math.round((area.width - width) / 2)),
      y: area.y + Math.max(0, Math.round((area.height - height) / 2)),
      width,
      height,
    });
    win.setOpacity(1);
    win.setAlwaysOnTop(true);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.setAlwaysOnTop(false);
  }
  private restoreAutomationWindowAfterVerification(
    wc: Electron.WebContents,
  ) {
    const win = BrowserWindow.fromWebContents(wc);
    if (!win || win.isDestroyed()) return;
    win.setTitle("MultiPublish");
    win.setSkipTaskbar(true);
    win.setOpacity(0.01);
    win.setBounds({ x: -10000, y: -10000, width: 1280, height: 900 });
  }
  private async waitForPublishReady(
    wc: Electron.WebContents,
    platform: Account["platform"],
    timeout: number,
    options?: PublishReadyWaitOptions,
  ) {
    const tracker =
      options?.tracker ??
      new PublishUploadTracker({
        platform,
        baseTimeoutMs: timeout,
        fileSizeBytes: options?.fileSizeBytes,
        hardDeadline: options?.hardDeadline,
      });
    const onNotice = options?.onNotice;
    const start = Date.now();
    let lastDiagnosticAt = 0;
    // 快手风控手机号/短信验证：2026-12-23 实证，上传接口 upload/isolation/pre
    // 返回 400011 后页面会在跨域 iframe 里弹出「手机号码验证」，验证完成前
    // 上传停在 0%。验证码必须由用户本人输入，检测到后把离屏发布窗口显示到
    // 屏幕交给用户操作，验证通过自动继续；验证等待单独计时（不占用上传
    // 超时），最长 10 分钟，避免用户取验证码稍慢就被判定失败。
    let kuaishouVerifySince = 0;
    let kuaishouVerifySurfaceAt = 0;
    const kuaishouVerifyWaitLimit = 10 * 60 * 1000;
    // 抖音"仍在解析"状态的起始时刻：用于 180 秒宽限（文案残留时不卡死）
    let douyinBusySince = 0;
    // 抖音"无 video 元素"宽限的起始时刻：必须放在 while 循环外。此前
    // 声明在循环内的 douyin 分支里，每轮都被重置为 0，90 秒宽限永远
    // 不到期（2026-11-25 Ling 批次实证：上传失败后页面无 video 元素，
    // 宽限失效导致死等 600 秒才超时）
    let douyinNoVideoSince = 0;
    // 抖音"上传失败"持续计时：上传失败文案可能在上传重试期间一闪而过，
    // 持续 15 秒仍在才判定真失败，避免误杀正在自动重试的上传
    let douyinFailSince = 0;
    const readyStateScript =
      "(()=>{const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const roots=[document],nodes=[];for(let i=0;i<roots.length;i++){for(const e of roots[i].querySelectorAll('*')){nodes.push(e);if(e.shadowRoot)roots.push(e.shadowRoot)}}const text=roots.map(root=>root===document?(document.body?.innerText||''):(root.textContent||'')).join(' ');const buttons=nodes.filter(e=>e.matches?.('button,[role=button],div,span')&&visible(e));const videos=nodes.filter(e=>e.tagName==='VIDEO');const challenge=new RegExp(" +
      kwSrcJson(platform, "readyChallengeWords") +
      ").test(text);const uploading=new RegExp(" +
      kwSrcJson(platform, "uploadingWords") +
      ").test(text);const failed=new RegExp(" +
      kwSrcJson(platform, "uploadFailedWords") +
      ").test(text)&&!new RegExp(" +
      kwSrcJson(platform, "uploadSuccessWords") +
      ").test(text);const publishRe=new RegExp(" +
      kwExactSrcJson(platform, "publishButtons") +
      ");const publish=buttons.some(b=>publishRe.test((b.textContent||'').trim())&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&!String(b.className||'').includes('disabled'));const videoReady=videos.some(v=>(v.currentSrc||v.src||'').includes('finder.video.qq.com')||(Number.isFinite(v.duration)&&v.duration>0&&v.readyState>=1));const uploaded=!failed&&(videoReady||new RegExp(" +
      kwSrcJson(platform, "uploadDoneWords") +
      ").test(text));const douyinBusy=new RegExp(" +
      kwSrcJson(platform, "douyinBusyWords") +
      ").test(text);return{challenge,uploading,failed,publish,uploaded,videoReady,douyinBusy,text:text.slice(-20000),url:location.href}})()";
    const weixinUploadingRe = getKeywordRegex("weixin", "weixinUploadingWords");
    const xhsReadyRe = getKeywordRegex("xiaohongshu", "xhsReadyWords");
    const toutiaoRetryWords = getKeywords("toutiao", "toutiaoUploadRetryButtons");
    const toutiaoSuccessRe = getKeywordRegex(
      "toutiao",
      "toutiaoUploadSuccessWords",
    );
    let weixinLastObservedActivityAt = 0;
    const observeProgress = async (sample: UploadProgressSample) => {
      const result = tracker.observe(sample);
      if (result.notice) await onNotice?.("uploading", result.notice);
      if (!result.keepWaiting) {
        await writeBrowserLog(
          "publish-upload-watchdog-stop " +
            JSON.stringify({
              platform,
              reason: result.reason,
              detail: tracker.failureDetail(),
            }),
        );
      }
      return result;
    };
    while (
      Date.now() < tracker.currentDeadline() ||
      (platform === "kuaishou" && kuaishouVerifySince > 0)
    ) {
      if (wc.isDestroyed()) throw new Error("发布窗口已关闭");
      const uploadFailure = this.weixinUploadFailures.get(wc.id);
      if (platform === "weixin" && uploadFailure) throw new Error(uploadFailure);
      if (platform === "weixin") {
        const weixinPublishTexts = getKeywords("weixin", "weixinPublishButtons");
        const remoteUploadAt = this.weixinRemoteUploadAt.get(wc.id) || 0;
        const remoteUploadAge = remoteUploadAt
          ? Date.now() - remoteUploadAt
          : 0;
        const weixinPartAt = this.weixinUploadActivityAt.get(wc.id) || 0;
        const partActivity = weixinPartAt > weixinLastObservedActivityAt;
        if (partActivity) weixinLastObservedActivityAt = weixinPartAt;
        if (!remoteUploadAt || remoteUploadAge < 8000) {
          if (Date.now() - lastDiagnosticAt >= 10000) {
            lastDiagnosticAt = Date.now();
            await writeBrowserLog(
              "weixin-upload-wait " + JSON.stringify({
                elapsed: Date.now() - start, remoteUploadAt, remoteUploadAge,
              }),
            );
          }
          if (partActivity) {
            const watch = await observeProgress({
              activity: true,
              phase: "uploading",
            });
            if (!watch.keepWaiting) return false;
          }
          await sleep(1000);
          continue;
        }
        try {
          if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
          await wc.debugger.sendCommand("DOM.enable");
          const tree = await wc.debugger.sendCommand(
            "DOM.getFlattenedDocument",
            {
              depth: -1,
              pierce: true,
            },
          );
          const nodes = (tree.nodes || []) as Array<{
            nodeId: number;
            parentId?: number;
            nodeName?: string;
            nodeValue?: string;
            attributes?: string[];
          }>;
          const byId = new Map(nodes.map((node) => [node.nodeId, node]));
          const readAttributes = (node: (typeof nodes)[number]) => {
            const attributes = node.attributes || [];
            const result = new Map<string, string>();
            for (let index = 0; index < attributes.length; index += 2)
              result.set(attributes[index], attributes[index + 1] || "");
            return result;
          };
          let text = "";
          let publish = false;
          let publishNodeId = 0;
          let publishButton = "";
          for (const textNode of nodes.filter(
            (node) =>
              node.nodeName === "#text" &&
              weixinPublishTexts.includes((node.nodeValue || "").trim()),
          )) {
            let current: (typeof nodes)[number] | undefined = textNode;
            for (let depth = 0; current && depth < 8; depth++) {
              const attributes = readAttributes(current);
              if (
                current.nodeName === "BUTTON" ||
                attributes.get("role") === "button"
              ) {
                const className = attributes.get("class") || "";
                const enabled =
                  !attributes.has("disabled") &&
                  attributes.get("aria-disabled") !== "true" &&
                  !/disabled/.test(className);
                publishButton = JSON.stringify({
                  text: textNode.nodeValue,
                  enabled,
                  className,
                  ariaDisabled: attributes.get("aria-disabled"),
                });
                if (enabled) {
                  const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
                    nodeId: current.nodeId,
                  });
                  const objectId = resolved.object?.objectId;
                  if (objectId) {
                    try {
                      const state = await wc.debugger.sendCommand("Runtime.callFunctionOn", {
                        objectId,
                        functionDeclaration: 'function(){return{visible:this.getClientRects().length>0&&getComputedStyle(this).visibility!=="hidden",text:this.ownerDocument.body?.innerText||""}}',
                        returnByValue: true,
                      });
                      if (state.result?.value?.visible) {
                        text = state.result.value.text;
                        publish = true;
                        publishNodeId = current.nodeId;
                      }
                    } finally {
                      await wc.debugger.sendCommand("Runtime.releaseObject", { objectId }).catch(() => undefined);
                    }
                  }
                }
                break;
              }
              current = current.parentId
                ? byId.get(current.parentId)
                : undefined;
            }
            if (publish) break;
          }
          const skippedParents = new Set([
            "SCRIPT",
            "STYLE",
            "NOSCRIPT",
            "TEMPLATE",
            "HEAD",
          ]);
          const flattenedText = nodes
            .filter((node) => node.nodeName === "#text" && node.nodeValue)
            .filter((node) => {
              let current: (typeof nodes)[number] | undefined = node;
              for (let depth = 0; current && depth < 30; depth++) {
                if (skippedParents.has((current.nodeName || "").toUpperCase()))
                  return false;
                current = current.parentId
                  ? byId.get(current.parentId)
                  : undefined;
              }
              return true;
            })
            .map((node) => (node.nodeValue || "").trim())
            .filter(Boolean)
            .join("\n")
            .slice(-20000);
          if (!text) {
            const pageText = await wc
              .executeJavaScript("document.body?.innerText || ''")
              .catch(() => "");
            text = String(pageText || "");
          }
          if (!text) text = flattenedText;
          if (publishNodeId) {
            await wc.debugger.sendCommand("DOM.scrollIntoViewIfNeeded", {
              nodeId: publishNodeId,
            });
            const model = await wc.debugger.sendCommand("DOM.getBoxModel", {
              nodeId: publishNodeId,
            });
            const quad = (model.model.border ||
              model.model.content) as number[];
            this.weixinPublishPoints.set(wc.id, {
              x: [quad[0], quad[2], quad[4], quad[6]].reduce(
                (sum, value) => sum + value / 4,
                0,
              ),
              y: [quad[1], quad[3], quad[5], quad[7]].reduce(
                (sum, value) => sum + value / 4,
                0,
              ),
            });
          }
          const uploading = weixinUploadingRe.test(text);
          const uploaded = true;
          if (Date.now() - lastDiagnosticAt >= 10000) {
            lastDiagnosticAt = Date.now();
            await writeBrowserLog(
              "weixin-cdp-publish-ready " +
                JSON.stringify({
                  uploading,
                  publish,
                  uploaded,
                  publishButton,
                  remoteUploadAge,
                  text: text.slice(-5000),
                }),
            );
          }
          if (
            !uploading &&
            publish &&
            uploaded &&
            this.weixinPublishPoints.has(wc.id)
          )
            return true;
          const progressSample = parseUploadProgressSample(
            [text, flattenedText].filter(Boolean).join("\n").slice(-40000),
          );
          if (partActivity) {
            progressSample.activity = true;
            progressSample.phase =
              progressSample.phase === "processing" ? "processing" : "uploading";
          }
          const watch = await observeProgress(progressSample);
          if (!watch.keepWaiting) return false;
        } catch (error) {
          await writeBrowserLog("weixin-publish-ready-error " + String(error));
          if (partActivity) {
            const watch = await observeProgress({
              activity: true,
              phase: "uploading",
            });
            if (!watch.keepWaiting) return false;
          }
        }
        await sleep(1500);
        continue;
      }
      if (platform === "kuaishou") {
        const verifyPending =
          await this.kuaishouIdentityVerificationPending(wc);
        if (verifyPending) {
          if (!kuaishouVerifySince) {
            kuaishouVerifySince = Date.now();
            kuaishouVerifySurfaceAt = Date.now();
            await writeBrowserLog("kuaishou-identity-verification-required");
            await this.setKuaishouVerificationNotice(wc, true);
            this.surfaceAutomationWindowForVerification(
              wc,
              "MultiPublish - 快手手机号验证",
            );
            await onNotice?.(
              "manual_required",
              "快手要求手机号验证：请在弹出的窗口中完成短信验证（需本人操作），验证通过后会自动继续上传",
            );
          } else if (Date.now() - kuaishouVerifySurfaceAt >= 30000) {
            kuaishouVerifySurfaceAt = Date.now();
            this.surfaceAutomationWindowForVerification(
              wc,
              "MultiPublish - 快手手机号验证",
              true,
            );
          }
          if (Date.now() - kuaishouVerifySince >= kuaishouVerifyWaitLimit)
            throw new Error(
              "快手要求手机号验证，等待完成验证超时（需本人输入短信验证码；请点重新发布并在弹出的窗口中完成验证）",
            );
          await sleep(1500);
          continue;
        }
        if (kuaishouVerifySince) {
          const verifyElapsed = Date.now() - kuaishouVerifySince;
          tracker.extendForVerification(verifyElapsed);
          await writeBrowserLog(
            "kuaishou-identity-verification-cleared elapsed=" +
              String(verifyElapsed),
          );
          kuaishouVerifySince = 0;
          kuaishouVerifySurfaceAt = 0;
          await this.setKuaishouVerificationNotice(wc, false);
          this.restoreAutomationWindowAfterVerification(wc);
          await this.flushVerificationSession(wc);
          await onNotice?.(
            "uploading",
            "快手手机号验证已完成，继续上传视频…",
          );
        }
      }
      const state = await wc.executeJavaScript(readyStateScript);
      if (state.challenge) throw new Error("平台要求登录或安全验证");
      if (
        platform === "xiaohongshu" &&
        state.publish &&
        xhsReadyRe.test(state.text)
      )
        return true;
      const parsedProgress = parseUploadProgressSample(String(state.text || ""));
      const reachedFullUpload =
        (typeof parsedProgress.percent === "number" &&
          parsedProgress.percent >= 100) ||
        (tracker.latest?.percent !== undefined &&
          tracker.latest.percent >= 100);
      const progressSample: UploadProgressSample = {
        ...parsedProgress,
        phase:
          parsedProgress.phase === "processing" ||
          (reachedFullUpload &&
            state.uploaded &&
            !state.uploading &&
            !state.douyinBusy)
            ? "processing"
            : "uploading",
      };
      // 抖音：必须同时满足 无"上传中"字样 才能点发布。预览视频元素在
      // 本地渲染后就有 duration，uploaded 会提前为 true；若不等上传完成
      // 就点发布，平台会静默忽略（2026-11-04 两批实证：clicked=true 但
      // 发布 POST 从未发出，页面也不跳转）
      //
      // 2026-11-10 全日志实证补强（原判定漏掉了抖音真实文案）：
      // 唯一一条 douyin-publish-stuck 现场（11-10 11:25 批点击瞬间）body
      // 明确写着：
      //   "上传过程中请不要删除/移动文件 / 0% / 文件解析中，请稍等... /
      //    取消上传"
      // 注意两点：
      //  1) "上传过程中"**不含**连续子串"上传中"（上-传-过-程-中），
      //     "文件解析中"也不在旧正则词表里 —— 旧 uploading 判定完全漏判。
      //  2) "重新上传"在解析未完成时就常驻页面，uploaded 因此恒为 true。
      // 结果：视频仅解析到 0% 就点了发布，平台静默忽略 → 作品不入库。
      // 这解释了 44 批里 5 批真失败（works 增量恒为 +0）。
      //
      // 现在抖音必须同时满足：
      //  a) 页面无抖音的真实进行中文案（douyinBusy）—— 这是"解析未完成"
      //     的权威信号（2026-11-10 全日志实证：点击瞬间 stuck 现场
      //     videos:[] 且 body 写着"上传过程中请不要删除/移动文件 / 0% /
      //     文件解析中，请稍等..."，而该批 +25 秒后经 CDP 可信点击即
      //     成功入库；5 批真失败批与之完全吻合）。
      //  b) 真实 <video> 元素就绪（videoReady）—— 解析中时 videos 为空。
      // 宽限机制（两路，避免把任务卡死，也避免误点）：
      //  1) 文案残留：douyinBusy 持续 >180 秒但 videoReady → 放行
      //     （文案未撤但视频其实已就绪）。
      //  2) 无 video 元素：douyinBusy 已消失但 videoReady 恒 false
      //     持续 >90 秒 → 放行（抖音可能用非 <video> 渲染预览，
      //     此时若死等 videoReady 会一路卡到 600 秒超时）。
      if (platform === "douyin") {
        // 上传真失败（页面出现"上传失败"且无"上传成功"）持续 15 秒：
        // 快速失败并明确告知原因，不再死等整个超时窗口。2026-11-25
        // Ling 批次实证：分片重传失败后页面停在"上传失败，重新上传"，
        // 旧逻辑不识别失败态，白等 600 秒才报"等待视频上传完成超时"，
        // 真实原因被掩盖
        if (state.failed && !state.videoReady) {
          if (!douyinFailSince) douyinFailSince = Date.now();
          if (Date.now() - douyinFailSince >= 15000)
            throw new Error(
              "抖音视频上传失败（页面显示「上传失败，重新上传」），多为网络波动或平台限流；请稍后点重新发布重试",
            );
        } else {
          douyinFailSince = 0;
        }
        let busyGraceOver = false;
        if (state.douyinBusy && state.videoReady) {
          if (!douyinBusySince) douyinBusySince = Date.now();
          if (Date.now() - douyinBusySince < 180000) {
            const watch = await observeProgress(progressSample);
            if (!watch.keepWaiting) return false;
            await sleep(1500);
            continue;
          }
          // 宽限到期：文案残留但 video 已就绪，放行（并留痕）
          busyGraceOver = true;
          await writeBrowserLog(
            "douyin-publish-ready-busy-grace-expired elapsed=" +
              String(Date.now() - douyinBusySince),
          );
        } else {
          douyinBusySince = 0;
        }
        if (!state.videoReady) {
          if (!douyinNoVideoSince) douyinNoVideoSince = Date.now();
        } else {
          douyinNoVideoSince = 0;
        }
        const noVideoGraceOver =
          !state.videoReady &&
          !state.douyinBusy &&
          Date.now() - douyinNoVideoSince >= 90000;
        if (noVideoGraceOver)
          await writeBrowserLog(
            "douyin-publish-ready-no-video-grace-expired elapsed=" +
              String(Date.now() - douyinNoVideoSince),
          );
        if (
          state.publish &&
          (!state.douyinBusy || busyGraceOver) &&
          (state.videoReady || noVideoGraceOver)
        )
          return true;
        const douyinWatch = await observeProgress(progressSample);
        if (!douyinWatch.keepWaiting) return false;
        await sleep(1500);
        continue;
      }
      if (
        platform !== "toutiao" &&
        state.publish &&
        state.uploaded &&
        !state.uploading
      )
        return true;
      if (platform === "toutiao") {
        // 头条上传失败时页面会显示"上传失败 + 继续上传/重新上传"，此时
        // "重新上传"字样会让通用 uploaded 误判为已就绪（2026-11-04 实证：
        // 8B 视频上传失败后封面流程照常启动）。这里必须等到真正的
        // "上传成功"，检测到失败就点恢复按钮继续等。
        if (state.failed) {
          const recovered = await this.clickButtonByText(
            wc,
            toutiaoRetryWords,
            false,
            true,
          );
          await writeBrowserLog(
            "toutiao-upload-retry " +
              JSON.stringify({ recovered, elapsed: Date.now() - start }),
          );
          if (recovered) tracker.markRetry({ freshBase: false });
          else {
            const watch = await observeProgress(progressSample);
            if (!watch.keepWaiting) return false;
          }
          await sleep(3000);
          continue;
        }
        if (
          state.publish &&
          !state.uploading &&
          toutiaoSuccessRe.test(state.text)
        )
          return true;
      }
      const watch = await observeProgress(progressSample);
      if (!watch.keepWaiting) return false;
      await sleep(1500);
    }
    await observeProgress({});
    return false;
  }
  private async verifyPublishedTitle(
    wc: Electron.WebContents,
    platform: Account["platform"],
    title: string,
    timeout: number,
  ) {
    const plugin = getBuiltinPlatformPlugin(platform);
    const platformName = plugin?.meta.name ?? platformMap[platform]?.name ?? platform;
    const managerUrl = plugin?.capabilities.verifyManagerUrl?.(wc.getURL());
    if (!plugin || !managerUrl)
      return {
        ok: false,
        url: wc.getURL(),
        reason: platformName + "尚未配置后台标题验真",
      };
    const verifyPostList = plugin.capabilities.verifyPostList === true;
    const verifyManagerUrl = plugin.capabilities.verifyManagerUrl!;
    if (verifyPostList) {
      try {
        if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
        await cdpWithTimeout(
          wc.debugger.sendCommand("Page.enable"),
          10000,
          "weixin-page-enable",
        );
        await cdpWithTimeout(
          wc.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
            source: weixinPostListRecorder,
          }),
          10000,
          "weixin-post-list-recorder",
        );
      } catch (error) {
        await writeBrowserLog(
          "weixin-post-list-recorder-install-failed " + String(error),
        );
      }
    }
    const limit = plugin.capabilities.verifyTitleTrimLength;
    const platformTitle = limit
      ? Array.from(title).slice(0, limit).join("")
      : title;
    const normalize = (value: string) =>
      value
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "");
    const normalizedTitle = normalize(platformTitle);
    const rawExpected = backendTitleCandidates(platform, platformTitle);
    const expected = rawExpected.map(normalize).filter((value) => value.length >= 2);
    const start = Date.now();
    let lastUrl = "";
    let lastSnapshot = "";
    while (Date.now() - start < timeout) {
      // 小红书必须直接进入笔记管理页：停留在创作者首页时，页面上的
      // “最新笔记”卡片只是历史作品，会把旧作误判成新发布
      // （2026-10-26 claude-seo 实证：快照 URL 是 /new/home，命中的是
      // 首页里的 microdu 旧笔记）。
      const targetUrl =
        platform === "xiaohongshu"
          ? verifyManagerUrl(wc.getURL())
          : managerUrl;
      await wc.loadURL(targetUrl).catch((error) => {
        if (!/ERR_ABORTED/.test(String(error))) throw error;
      });
      await sleep(7000);
      if (platform === "xiaohongshu" && !/note-manager/.test(wc.getURL())) {
        const opened = await this.clickSmallestByText(
          wc,
          getKeywords("xiaohongshu", "verifyNotesEntries"),
        );
        if (!opened) {
          const href = await wc
            .executeJavaScript(
              "(()=>{const entries=" +
                kwJson("xiaohongshu", "verifyNotesEntries") +
                ";const link=[...document.querySelectorAll('a')].find(e=>entries.includes((e.textContent||'').trim()));return link?.href||''})()",
            )
            .catch(() => "");
          if (href) await wc.loadURL(href);
        }
        await sleep(5000);
      }
      if (platform === "kuaishou" || platform === "douyin") {
        await this.clickSmallestByText(
          wc,
          getKeywords(platform, "verifyPublishedTabs"),
        );
        await sleep(4000);
      }
      const pollUntil = Math.min(start + timeout, Date.now() + 45000);
      while (Date.now() < pollUntil) {
        if (verifyPostList) {
          const evidence = (await Promise.all(
            [wc.mainFrame, ...wc.mainFrame.framesInSubtree].map((frame) =>
              frame
                .executeJavaScript(
                  "(()=>({url:location.href,entries:Array.isArray(window.__multipublishPostListEvidence)?window.__multipublishPostListEvidence:[]}))()",
                )
                .catch(() => ({ url: "", entries: [] })),
            ),
          )) as Array<{ url: string; entries: any[] }>;
          const exactEvidence = [
            ...(this.weixinPostListTitles.get(wc.id) || []),
            ...evidence
              .flatMap((item) => item.entries || [])
              .flatMap((entry: any) => entry.titles || []),
          ];
          await writeBrowserLog(
            "weixin-post-list-evidence " +
              JSON.stringify({
                entries: exactEvidence.length,
                titles: exactEvidence.slice(0, 80),
              }).slice(0, 12000),
          );
          if (exactEvidence.some((value: unknown) => value === title)) {
            await writeBrowserLog("backend-title-verified " + JSON.stringify({
              platform, title, url: wc.getURL(), source: "post_list",
            }));
            return { ok: true, url: wc.getURL() };
          }
        }
        const snapshotScript =
          "(()=>{const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const text=((document.body?.innerText||'')+' '+all(document).map(e=>e.shadowRoot?(e.shadowRoot.innerText||e.shadowRoot.textContent||''):'').join(' ')).slice(0,120000);return{url:location.href,text,login:new RegExp(" +
          kwSrcJson(platform, "verifyLoginWords") +
          ").test(text)||location.pathname.includes('/login')||location.pathname.includes('/auth')}})()";
        const snapshot = await wc
          .executeJavaScript(snapshotScript)
          .catch(() => ({ url: wc.getURL(), text: "", login: false }));
        lastUrl = snapshot.url;
        lastSnapshot = snapshot.text;
        if (snapshot.login)
          return {
            ok: false,
            url: snapshot.url,
            reason: platformName + "作品管理要求重新登录",
          };
        const normalizedText = normalize(snapshot.text);
        const matchedRaw = rawExpected.find((value) =>
          snapshot.text.includes(value),
        );
        const matchedNormalized = matchedRaw
          ? undefined
          : expected.find((value) => normalizedText.includes(value));
        // URL 守卫：标题必须出现在作品管理页才算发布成功。投稿页本身
        // 就含标题表单，loadURL 失败/被重定向时会把表单标题误判成已
        // 发布（2026-11-04 B站 MIT 实证：verify 停在 upload/video/frame
        // 却报了"已找到目标标题"的假成功）
        const manageUrlPattern = plugin.capabilities.verifyManageUrlPattern;
        const manageUrlOk = manageUrlPattern
          ? manageUrlPattern.test(snapshot.url)
          : true;
        if ((matchedRaw || matchedNormalized) && manageUrlOk) {
          await writeBrowserLog("backend-title-verified " + JSON.stringify({
            platform, title: platformTitle, url: snapshot.url,
            source: "manager-dom",
            matched: matchedRaw
              ? { kind: "raw", value: matchedRaw }
              : { kind: "normalized", value: matchedNormalized },
            text: snapshot.text.slice(0, 16000),
          }));
          if (plugin.capabilities.verifyOriginalDeclaration) {
            // 原创声明取证：抖音内容管理页/小红书笔记管理页都不展示"原创"
            // 字样（2026-10-26 实测两页"原创"均 0 次命中），靠列表判断无效。
            // 真正的声明状态在作品/笔记编辑页的"声明原创"开关上，因此进
            // 编辑页读取该开关的 checked 状态作为权威证据（只读，不保存）。
            const original = await this.readOriginalDeclaration(
              wc,
              platform,
              platformTitle,
            );
            await writeBrowserLog(
              "original-declaration " + JSON.stringify(original),
            );
          }
          return { ok: true, url: snapshot.url };
        }
        await sleep(3000);
      }
    }
    await writeBrowserLog(
      "backend-title-miss " +
        JSON.stringify({
          platform,
          title: platformTitle,
          url: lastUrl || wc.getURL(),
          text: (lastSnapshot || "").slice(0, 16000),
        }),
    );
    return {
      ok: false,
      url: lastUrl || wc.getURL(),
      reason: platformName + "作品管理未找到目标标题",
    };
  }
  /**
   * 自测专用：删除刚发布的测试作品（仅抖音）。
   *
   * 2026-11-13 事故驱动：11-11 两轮自测把"自测验证 MP20261111…"公开发布
   * 到用户真实抖音账号，公开挂一晚被真实观众看到。自测模式验真通过后
   * 必须立即删除，测试内容绝不允许公开挂在用户账号上过夜。
   *
   * 护栏（任何一条不满足就放弃，绝不误删）：
   *  1. 仅当 MULTIPUBLISH_PUBLISH_SELF_TEST_PLATFORM 存在时被调用
   *     （调用点已保证）；
   *  2. 卡片规范化文本必须包含完整 30 字自测标题 —— 用户真实作品不可能
   *     同题；
   *  3. 只点文本恰好为"删除作品"的可见元素（155 条后台快照实证该入口）；
   *  4. 确认弹窗只点 确认/确定/删除/确认删除（文本精确匹配，长度≤6），
   *     绝不碰"取消"；点不进确认弹窗就放弃并留证。
   * 每步 writeBrowserLog 留痕 + 关键节点截图。
   */
  private async deleteTestWork(
    wc: Electron.WebContents,
    title: string,
  ): Promise<{ ok: boolean; note?: string }> {
    const expected = Array.from(title).slice(0, 30).join("");
    const norm = (value: string) =>
      (value || "")
        .normalize("NFKC")
        .replace(/[\s\u200b\u200c\u200d\ufeff]+/g, "")
        .toLowerCase();
    const want = norm(expected);
    const manageUrl = "https://creator.douyin.com/creator-micro/content/manage";
    await writeBrowserLog("testwork-delete begin title=" + title);
    await wc.loadURL(manageUrl).catch((error) => {
      if (!/ERR_ABORTED/.test(String(error))) throw error;
    });
    await sleep(7000);
    // 定位并点击目标卡片的"删除作品"入口（轮询 6 次，列表渲染慢时重试）
    for (let attempt = 0; attempt < 6; attempt++) {
      const located = await wc
        .executeJavaScript(
          "(()=>{const norm=s=>(s||'').normalize('NFKC').replace(/[\\s\\u200b\\u200c\\u200d\\ufeff]+/g,'').toLowerCase();const want=norm(" +
            JSON.stringify(expected) +
            ");const deleteWords=" +
            kwJson("douyin", "deleteEntryWords") +
            ";const vis=e=>!!e&&e.getClientRects?.().length>0;const links=[...document.querySelectorAll('div,span,p,a,button')].filter(vis).filter(e=>e.childElementCount<=1&&deleteWords.includes((e.textContent||'').trim()));for(const el of links){let card=null;let cur=el;for(let i=0;i<14&&cur;i++){cur=cur.parentElement;if(cur&&norm(cur.innerText).includes(want)){card=cur;break}}if(card){const r=el.getBoundingClientRect();return{found:true,x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),card:(card.innerText||'').slice(0,120),works:(document.body.innerText.match(/作品 \\((\\d+)\\)/)||[])[1]||''}}}return{found:false,works:(document.body.innerText.match(/作品 \\((\\d+)\\)/)||[])[1]||''}})()",
        )
        .catch(() => ({ found: false, works: "" }));
      if (!located?.found) {
        await writeBrowserLog(
          "testwork-delete locate-miss attempt=" +
            attempt +
            " works=" +
            String(located?.works ?? ""),
        );
        await sleep(4000);
        continue;
      }
      await writeBrowserLog(
        "testwork-delete located works=" +
          String(located.works) +
          " card=" +
          String(located.card).slice(0, 100),
      );
      const shotBefore = await this.captureFailure(wc, "douyin").catch(
        () => undefined,
      );
      // CDP 可信鼠标点击（抖音对 JS click 有静默忽略先例，2026-11-10 实证）
      if (!wc.debugger.isAttached()) await wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: located.x,
        y: located.y,
      });
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: located.x,
        y: located.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await sleep(120);
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: located.x,
        y: located.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      await writeBrowserLog(
        "testwork-delete clicked x=" + located.x + " y=" + located.y,
      );
      // 等确认弹窗（轮询 5 次），只点 确认/确定/删除/确认删除
      let confirmed = false;
      for (let dlg = 0; dlg < 5 && !confirmed; dlg++) {
        await sleep(1500);
        const button = await wc
          .executeJavaScript(
            "(()=>{const confirmRe=new RegExp(" +
              kwExactSrcJson("douyin", "deleteConfirmButtons") +
              ");const vis=e=>!!e&&e.getClientRects?.().length>0;const candidates=[...document.querySelectorAll('button,[role=button],div,span')].filter(vis).filter(e=>{const t=(e.textContent||'').trim();return t.length<=6&&confirmRe.test(t)});if(!candidates.length)return null;const el=candidates[candidates.length-1];const r=el.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),text:(el.textContent||'').trim()}})()",
          )
          .catch(() => null);
        if (!button) continue;
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: button.x,
          y: button.y,
        });
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: button.x,
          y: button.y,
          button: "left",
          buttons: 1,
          clickCount: 1,
        });
        await sleep(120);
        await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: button.x,
          y: button.y,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
        confirmed = true;
        await writeBrowserLog(
          "testwork-delete confirm-clicked text=" + button.text,
        );
      }
      if (!confirmed) {
        const shot = await this.captureFailure(wc, "douyin").catch(
          () => undefined,
        );
        await writeBrowserLog(
          "testwork-delete no-confirm-dialog shot=" + String(shot),
        );
        return { ok: false, note: "未找到删除确认弹窗" };
      }
      // 验证：卡片消失（轮询 5 次）
      for (let check = 0; check < 5; check++) {
        await sleep(3000);
        const state = await wc
          .executeJavaScript(
            "(()=>{const norm=s=>(s||'').normalize('NFKC').replace(/[\\s\\u200b\\u200c\\u200d\\ufeff]+/g,'').toLowerCase();const want=norm(" +
              JSON.stringify(expected) +
              ");const t=document.body?.innerText||'';return{gone:!norm(t.slice(0,30000)).includes(want),works:(t.match(/作品 \\((\\d+)\\)/)||[])[1]||''}})()",
          )
          .catch(() => ({ gone: false, works: "" }));
        if (state?.gone) {
          await writeBrowserLog(
            "testwork-delete verified-gone works=" + String(state.works),
          );
          return { ok: true };
        }
      }
      const shotAfter = await this.captureFailure(wc, "douyin").catch(
        () => undefined,
      );
      await writeBrowserLog(
        "testwork-delete still-present shot=" + String(shotAfter),
      );
      return { ok: false, note: "点击删除后卡片仍在列表" };
    }
    const shotMiss = await this.captureFailure(wc, "douyin").catch(
      () => undefined,
    );
    await writeBrowserLog(
      "testwork-delete card-not-found shot=" + String(shotMiss),
    );
    return { ok: false, note: "作品管理列表未定位到自测卡片" };
  }
  /**
  /**
   * 读取平台作品/笔记编辑页里"声明原创"开关的真实状态。
   * 后台列表页不展示"原创"字样（2026-10-26 实测：抖音内容管理页 4624
   * 字符、小红书笔记管理页 2344 字符，"原创"均 0 次命中），因此判断声明
   * 是否生效只能进编辑页读开关。本方法只读不写：不点保存、不改内容，
   * 读完立即返回原页面。抖音的"编辑作品"是弹窗、小红书是整页，两种
   * 形态都要覆盖。
   */
  private async readOriginalDeclaration(
    wc: Electron.WebContents,
    platform: Account["platform"],
    title: string,
  ): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = { platform, title };
    const backUrl = wc.getURL();
    // 各平台编辑入口的文案（默认/覆盖见关键词表 verifyEditEntries）
    const entryWordsJson = kwJson(platform, "verifyEditEntries");
    const originalWordsJson = kwJson(platform, "originalWord");
    const originalBodySrc = kwSrcJson(platform, "originalBodyWords");
    const originalSnippetSrc = kwSrcJson(platform, "originalSnippetWords");
    try {
      // 在管理页找到目标作品的编辑入口并进入编辑页
      const opened = await wc
        .executeJavaScript(
          `(()=>{const visible=e=>!!e&&e.getClientRects&&e.getClientRects().length>0;
            const title=${JSON.stringify(title)};
            const entryWords=${entryWordsJson};
            const rows=[...document.querySelectorAll('*')].filter(e=>visible(e)&&(e.textContent||'').trim()===title);
            for(const row of rows){
              let scope=row;
              for(let i=0;i<8&&scope;i++){
                const edit=[...scope.querySelectorAll('a,span,div,button')].find(e=>visible(e)&&entryWords.includes((e.textContent||'').trim()));
                if(edit){const href=edit.closest('a')?.href||'';if(href)return href;(edit.closest('button')||edit).click();return 'clicked';}
                scope=scope.parentElement;
              }
            }
            return '';})()`,
        )
        .catch(() => "");
      result.entry = opened;
      if (opened === "clicked") await sleep(8000);
      else if (opened) {
        await wc.loadURL(opened).catch(() => undefined);
        await sleep(8000);
      }
      result.url = wc.getURL();
      // 抖音的"编辑作品"是弹窗、小红书是整页：主 frame + 全部子 frame 一起扫
      const stateScript = `(()=>{const visible=e=>!!e&&e.getClientRects&&e.getClientRects().length>0;
        const originalWords=${originalWordsJson};
        const bodyHasOriginal=new RegExp(${originalBodySrc});
        const snippetLine=new RegExp(${originalSnippetSrc});
        const labels=[...document.querySelectorAll('*')].filter(e=>visible(e)&&!/ /.test((e.textContent||'').trim())&&originalWords.some(w=>(e.textContent||'').trim().includes(w))&&(e.textContent||'').trim().length<=12);
        const out=labels.slice(0,8).map(l=>{
          let scope=l;
          for(let i=0;i<5&&scope;i++){
            const c=scope.querySelector&&scope.querySelector('input[type=checkbox],[role=switch],[class*=switch],[class*=checkbox]');
            if(c)return{label:(l.textContent||'').trim(),checked:c.checked!==undefined?!!c.checked:(c.getAttribute('aria-checked')==='true'),tag:c.tagName,cls:String(c.className||'').slice(0,100),html:(c.outerHTML||'').slice(0,220)};
            scope=scope.parentElement;
          }
          return{label:(l.textContent||'').trim(),checked:null,html:(l.outerHTML||'').slice(0,220)};
        });
        const body=(document.body?.innerText||'');
        return{url:location.href,labels:out,bodyHasOriginal:bodyHasOriginal.test(body),snippet:body.split('\\n').filter(line=>snippetLine.test(line)).slice(0,12)};})()`;
      const frames = [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
      const states = await Promise.all(
        frames.map((frame) =>
          frame
            .executeJavaScript(stateScript)
            .catch((error) => ({ error: String(error) })),
        ),
      );
      const merged = states.filter(
        (item: any) => item && (item.labels?.length || item.bodyHasOriginal),
      );
      result.state = merged.length
        ? merged
        : { note: "编辑页未发现原创相关控件", frames: states.length };
    } catch (error) {
      result.error = String(error);
    } finally {
      await wc.loadURL(backUrl).catch(() => undefined);
    }
    return result;
  }
  private async waitForResult(
    wc: Electron.WebContents,
    platform: Account["platform"],
    timeout: number,
    onNotice?: (status: TaskStatus, message: string) => Promise<void> | void,
  ) {
    const patterns: Partial<Record<Account["platform"], RegExp>> = {
      douyin: /creator-micro\/content\/manage/,
      kuaishou: /article\/manage\/video/,
      xiaohongshu: /publish\/success/,
      weixin: /platform\/post\/list|\/post\/list/,
      toutiao: /profile_v4\/manage\/content(?:\/all)?/,
      bilibili: /platform\/upload\/video\/(success|manage)/,
    };
    const start = Date.now();
    let deadline = start + timeout;
    let kuaishouVerifySince = 0;
    let kuaishouVerifySurfaceAt = 0;
    const kuaishouVerifyWaitLimit = 10 * 60 * 1000;
    let challengeSeen = false,
      challengeEvidence = "",
      lastChallenge = "",
      challengeRequested = false;
    while (
      Date.now() < deadline ||
      (platform === "kuaishou" && kuaishouVerifySince > 0)
    ) {
      const url = wc.getURL();
      if (platform === "weixin") {
        const postCreate = this.weixinPostCreateResults.get(wc.id);
        if (postCreate && !postCreate.ok)
          return {
            success: false,
            challenge: false,
            message:
              "视频号 post_create 返回失败：errCode=" +
              String(postCreate.errCode ?? "unknown") +
              " body=" +
              postCreate.body,
          };
        if (postCreate?.ok && /platform\/post\/create/.test(url)) {
          await wc
            .loadURL("https://channels.weixin.qq.com/platform/post/list")
            .catch((error) => {
              if (!/ERR_ABORTED/.test(String(error))) throw error;
            });
          await sleep(2500);
        }
      }
      if (patterns[platform]?.test(url))
        return {
          success: true,
          challenge: false,
          message: "已跳转到平台作品管理页，正在核验目标标题：" + url,
        };
      if (platform === "weixin") {
        await sleep(2000);
        continue;
      }
      if (platform === "kuaishou") {
        const verifyPending =
          await this.kuaishouIdentityVerificationPending(wc);
        if (verifyPending) {
          if (!kuaishouVerifySince) {
            kuaishouVerifySince = Date.now();
            kuaishouVerifySurfaceAt = Date.now();
            await writeBrowserLog("kuaishou-publish-verification-required");
            await this.setKuaishouVerificationNotice(wc, true);
            this.surfaceAutomationWindowForVerification(
              wc,
              "MultiPublish - 快手手机号验证",
            );
            await onNotice?.(
              "manual_required",
              "快手要求手机号验证：请在弹出的窗口中完成短信验证（需本人操作），验证通过后会自动继续发布",
            );
          } else if (Date.now() - kuaishouVerifySurfaceAt >= 30000) {
            kuaishouVerifySurfaceAt = Date.now();
            this.surfaceAutomationWindowForVerification(
              wc,
              "MultiPublish - 快手手机号验证",
              true,
            );
          }
          if (Date.now() - kuaishouVerifySince >= kuaishouVerifyWaitLimit)
            throw new Error(
              "快手要求手机号验证，等待完成验证超时（需本人输入短信验证码；请点重新发布并在弹出的窗口中完成验证）",
            );
          await sleep(1500);
          continue;
        }
        if (kuaishouVerifySince) {
          const verifyElapsed = Date.now() - kuaishouVerifySince;
          deadline += verifyElapsed;
          await writeBrowserLog(
            "kuaishou-publish-verification-cleared elapsed=" +
              String(verifyElapsed),
          );
          kuaishouVerifySince = 0;
          kuaishouVerifySurfaceAt = 0;
          await this.setKuaishouVerificationNotice(wc, false);
          this.restoreAutomationWindowAfterVerification(wc);
          await this.flushVerificationSession(wc);
          await onNotice?.(
            "publishing",
            "快手手机号验证已完成，继续提交发布…",
          );
        }
      }
      const resultStateScript =
        "(()=>{const successRe=new RegExp(" +
        kwSrcJson(platform, "successWords") +
        ");const challengeWords=" +
        kwJson(platform, "challengeWords") +
        ";const smsWords=" +
        kwJson(platform, "smsChallengeWords") +
        ";const failedRe=new RegExp(" +
        kwSrcJson(platform, "failedWords") +
        ");const text=(document.body?.innerText||'').slice(-12000);const success=successRe.test(text);const visible=e=>!!e&&e.offsetParent!==null;const challengeTexts=[...document.querySelectorAll('div,span,p,h1,h2,h3,button')].filter(visible).map(e=>(e.textContent||'').trim()).filter(value=>value&&value.length<240&&challengeWords.some(w=>value.includes(w)));const challengeText=challengeTexts.sort((a,b)=>a.length-b.length)[0]||'';const smsChallenge=smsWords.some(w=>text.includes(w))&&!!document.querySelector('input.sms-cell');const challenge=!!challengeText||smsChallenge;const failed=failedRe.test(text);return{success,challenge,challengeText:challengeText||(smsChallenge?" +
        JSON.stringify(
          getKeywords(platform, "smsChallengeLabel")[0] || "",
        ) +
        ":'')" +
        ",failed,text:text.slice(-500)}})()";
      const state = await wc.executeJavaScript(resultStateScript);
      if (state.challenge) {
        challengeSeen = true;
        lastChallenge = state.challengeText || "";
        if (!challengeEvidence)
          challengeEvidence = await this.captureFailure(wc, platform).catch(
            () => "",
          );
        if (!challengeRequested) {
          challengeRequested = await wc
            .executeJavaScript(
              "(()=>{const codeWords=" +
                kwJson(platform, "getCodeButtons") +
                ";const button=[...document.querySelectorAll('button,div,span')].find(e=>e.offsetParent!==null&&codeWords.includes((e.textContent||'').trim()));if(!button)return false;(button.closest('button')||button).click();return true})()",
            )
            .catch(() => false);
        }
        // 风控属于人工环节，但用户明确要求"不要弹一堆窗口"：
        // 这里只留日志，不再 show/focus 发布窗口打扰桌面。
        await writeBrowserLog(
          "challenge-detected platform=" +
            platform +
            " text=" +
            (lastChallenge || "").slice(0, 120),
        );
        await sleep(2000);
        continue;
      }
      if (state.failed)
        return {
          success: false,
          challenge: false,
          message: "平台返回发布失败：" + state.text,
        };
      if (
        state.success &&
        (platform === "xiaohongshu" ||
          platform === "bilibili" ||
          platform === "toutiao")
      )
        return {
          success: true,
          challenge: false,
          message: "平台页面已确认发布成功",
        };
      await sleep(2000);
    }
    const isSms =
      getKeywordRegex(platform, "smsMarks").test(lastChallenge) ||
      (platform === "bilibili" && challengeSeen);
    return {
      success: false,
      challenge: challengeSeen,
      message: challengeSeen
        ? isSms
          ? "B站触发短信验证（发文量大时的平台风控，属人工环节）：请在应用内打开发布页完成短信验证后，点该任务的『重新发布』。本次未发出，不会重复发布。" +
            (challengeEvidence ? "；现场截图：" + challengeEvidence : "")
          : "平台安全验证未在等待时间内完成：" +
            lastChallenge +
            (challengeEvidence ? "；现场截图：" + challengeEvidence : "")
        : "",
    };
  }
  private async getLoginState(account: Account, wc: Electron.WebContents) {
    const url = wc.getURL();
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return "";
      }
    })();
    // 记录账号当前所在的小红书店点，后续导航沿用该域名。
    if (account.platform === "xiaohongshu")
      this.xhsOrigins.set(account.id, xhsOriginFromUrl(url));
    const loginConfig = getCustomLoginConfig(account.platform);
    if (loginConfig) return evaluatePluginLogin(wc, loginConfig);
    const plugin = getBuiltinPlatformPlugin(account.platform);
    try {
      const loginStateScript =
        "(()=>{const visible=e=>!!e&&e.offsetParent!==null;const bodyText=document.body?.innerText||'';const text=bodyText.slice(0,12000);const selectors=['[class*=user-name]','[class*=username]','[class*=nickname]','[class*=account-name]','[class*=userName]','[class*=nickName]'];let name='';for(const selector of selectors){const node=[...document.querySelectorAll(selector)].find(visible);const value=node?.textContent?.trim();if(value&&value.length>1&&value.length<40){name=value;break}}const loginRoots=[...document.querySelectorAll('main#login-form,.login-box-container,[class*=login-box],[class*=login-container],[class*=qrcode],[class*=qr-code]')].filter(visible);const visibleLogin=loginRoots.length>0||[...document.querySelectorAll('img[alt*=qrcode i],img[src*=qrcode i]')].some(visible);const loginText=new RegExp(" +
        kwSrcJson(account.platform, "loginTextWords") +
        ").test(text);return{name,visibleLogin,loginText,text}})()";
      const base = (await wc.executeJavaScript(loginStateScript)) as {
        name: string;
        visibleLogin: boolean;
        loginText: boolean;
        text: string;
      };
      // 平台把未登录用户重定向到 /login 等页面时，DOM 文案判定可能漏判
      // （2026-11-10 头条实证：mp.toutiao.com/login/?redirect_url=...
      // 被 getLoginState 判为已登录，随后在登录页傻等 3 分钟找上传控件，
      // 最后报"未找到视频上传控件"误导）。URL 路径是最可靠的判据。
      const currentPath = (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return "";
        }
      })();
      let loggedIn = false;
      let name = base.name;
      if (plugin) {
        const decision = await plugin.evaluateLogin({
          wc,
          url,
          host,
          pathname: currentPath,
          base,
        });
        loggedIn = decision.loggedIn;
        if (decision.name !== undefined) name = decision.name;
      }
      if (/^\/(login|passport|signin|auth)(\/|$)/i.test(currentPath))
        loggedIn = false;
      return {
        loggedIn,
        pending:
          !loggedIn &&
          (base.visibleLogin ||
            base.loginText ||
            /login|passport|signin|auth/i.test(url) ||
            base.text.trim().length < 20),
        name,
      };
    } catch {
      return { loggedIn: false, pending: false, name: "" };
    }
  }
  private async inspectAccount(
    account: Account,
    view: WebContentsView,
    expectedVersion?: number,
  ) {
    if (
      expectedVersion !== undefined &&
      this.inspectVersions.get(account.id) !== expectedVersion
    )
      return;
    if (view.webContents.isLoading()) {
      this.scheduleInspect(account, view);
      return;
    }
    const state = await this.getLoginState(account, view.webContents);
    if (
      expectedVersion !== undefined &&
      this.inspectVersions.get(account.id) !== expectedVersion
    )
      return;
    if (state.pending) {
      // 视图已从主窗口摘除时停止轮询：登录态由下次 show() 重新触发检测。
      // 否则分离视图（如掉登录的小红书页）会每 1.8s 永久轮询，
      // 单日刷出 5.7 万条 login-pending 日志（2026-11-05 实证）。
      if (
        this.win.isDestroyed() ||
        !this.win.contentView.children.includes(view)
      ) {
        void writeBrowserLog(
          "login-inspect-stopped account=" +
            account.id +
            " reason=view-detached",
        );
        return;
      }
      void writeBrowserLog(
        `login-pending account=${account.id} url=${view.webContents.getURL()}`,
      );
      await this.updateAccount(account.id, { loginStatus: "checking" });
      const previous = this.inspectTimers.get(account.id);
      if (previous) clearTimeout(previous);
      const version = this.inspectVersions.get(account.id) || 0;
      const timer = setTimeout(() => {
        this.inspectTimers.delete(account.id);
        void this.inspectAccount(account, view, version);
      }, 1800);
      this.inspectTimers.set(account.id, timer);
      return;
    }
    if (!state.loggedIn) {
      void writeBrowserLog(
        `login-failed account=${account.id} url=${view.webContents.getURL()}`,
      );
      await this.updateAccount(account.id, { loginStatus: "logged_out" });
      return;
    }
    // QR-login cookies and Web Storage are written asynchronously. Persist them
    // before marking the account logged in so an upgrade/exit cannot lose them.
    await this.flushAccountSession(account.id, "login-detected");
    await this.updateAccount(account.id, {
      loginStatus: "logged_in",
      ...(state.name ? { name: state.name } : {}),
    });
    void writeBrowserLog(
      `login-success account=${account.id} url=${view.webContents.getURL()} name=${state.name || ""}`,
    );
  }
  hide() {
    // 使飞行中的 show() 失效：hide 之后恢复的 show 不得把控件重新挂回。
    this.showSeq++;
    if (!this.active) return;
    const v = this.views.get(this.active);
    if (v && this.win.contentView.children.includes(v))
      this.win.contentView.removeChildView(v);
    this.active = undefined;
  }
  async close(id: string) {
    const timer = this.inspectTimers.get(id);
    if (timer) clearTimeout(timer);
    this.inspectTimers.delete(id);
    this.inspectVersions.delete(id);
    const v = this.views.get(id);
    if (!v) return;
    if (this.win.contentView.children.includes(v))
      this.win.contentView.removeChildView(v);
    await this.flushAccountSession(id, "view-close");
    v.webContents.close();
    this.views.delete(id);
    if (this.active === id) this.active = undefined;
  }
  setBounds(b: BrowserBounds) {
    this.bounds = {
      x: Math.max(0, Math.round(b.x)),
      y: Math.max(0, Math.round(b.y)),
      width: Math.max(100, Math.round(b.width)),
      height: Math.max(100, Math.round(b.height)),
    };
    if (this.active) this.views.get(this.active)?.setBounds(this.bounds);
  }
  navigate(action: "back" | "forward" | "reload" | "home", account?: Account) {
    if (!this.active) return;
    const wc = this.views.get(this.active)?.webContents;
    if (!wc) return;
    if (action === "back" && wc.canGoBack()) wc.goBack();
    if (action === "forward" && wc.canGoForward()) wc.goForward();
    if (action === "reload") wc.reload();
    if (action === "home" && account) {
      const definition =
        getPlatformDefinition(account.platform) ??
        platformMap[account.platform];
      if (definition)
        wc.loadURL(
          account.platform === "xiaohongshu"
            ? this.xhsUrl(account, "/")
            : definition.homeUrl,
        );
    }
  }
  async remove(id: string) {
    await this.close(id);
  }
  async destroy() {
    for (const timer of this.inspectTimers.values()) clearTimeout(timer);
    this.inspectTimers.clear();
    this.inspectVersions.clear();
    await Promise.all(
      Array.from(this.views.keys(), (accountId) =>
        this.flushAccountSession(accountId, "application-shutdown"),
      ),
    );
    for (const v of this.views.values()) v.webContents.close();
    this.views.clear();
  }
}
