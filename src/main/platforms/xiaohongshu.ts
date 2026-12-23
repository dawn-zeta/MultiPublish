import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";
import { formatScheduleTime } from "./utils.ts";
import { getKeywords } from "../keywords.ts";
import {
  parseUploadProgressSample,
  PublishUploadTracker,
  type PublishReadyWaitOptions,
} from "../publish-upload-watchdog.ts";

// 小红书创作平台按访问地域分为国内站与海外站：
// 国内用户停留在 creator.xiaohongshu.com，海外用户会被平台自动跳转到 creator.rednote.com。
// 导航时沿用当前会话所在的域名，避免把用户强制推到另一个地域的站点。
export const XHS_ORIGIN_DOMESTIC = "https://creator.xiaohongshu.com";
export const XHS_ORIGIN_OVERSEAS = "https://creator.rednote.com";
export const XHS_PUBLISH_PATH = "/publish/publish?from=homepage&target=video";
export const xhsOriginFromUrl = (url?: string) => {
  try {
    const host = new URL(url || "").hostname.toLowerCase();
    if (host === "rednote.com" || host.endsWith(".rednote.com"))
      return XHS_ORIGIN_OVERSEAS;
  } catch {
    // 空 URL 或非法 URL 时按国内站处理
  }
  return XHS_ORIGIN_DOMESTIC;
};

function evaluateLogin(ctx: LoginContext): LoginDecision {
  return {
    loggedIn:
      (ctx.host === "creator.xiaohongshu.com" ||
        ctx.host === "creator.rednote.com") &&
      !ctx.base.visibleLogin,
  };
}

async function editorReady(wc: WebContents): Promise<boolean> {
  const titlePlaceholders = JSON.stringify(
    getKeywords("xiaohongshu", "xhsTitlePlaceholders"),
  );
  const ready = await wc.executeJavaScript(
    "(()=>{const kw=" +
      titlePlaceholders +
      ";return [...document.querySelectorAll('input')].some(e=>e.classList.contains('upload-input')||kw.some(w=>(e.getAttribute('placeholder')||'').includes(w)))})()",
  );
  return Boolean(ready);
}

async function waitForXhsPublishReady(
  wc: WebContents,
  timeout: number,
  rt: PlatformRuntime,
  options?: PublishReadyWaitOptions,
) {
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  await wc.debugger.sendCommand("Page.enable");
  await wc.debugger.sendCommand("DOM.enable");
  const publishButtons = getKeywords("xiaohongshu", "publishButtons");
  const tracker =
    options?.tracker ??
    new PublishUploadTracker({
      platform: "xiaohongshu",
      baseTimeoutMs: timeout,
      fileSizeBytes: options?.fileSizeBytes,
      hardDeadline: options?.hardDeadline,
    });
  const progressTextScript =
    "(()=>{const roots=[document];const parts=[];for(let i=0;i<roots.length;i++){const root=roots[i];for(const e of root.querySelectorAll('*')){if(e.shadowRoot)roots.push(e.shadowRoot)}parts.push(root===document?(root.body?.innerText||''):(root.textContent||''))}return parts.join(' ').slice(-20000)})()";
  while (Date.now() < tracker.currentDeadline()) {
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
    for (const textNode of nodes.filter(
      (node) =>
        node.nodeName === "#text" &&
        publishButtons.includes((node.nodeValue || "").trim()),
    )) {
      let current: typeof textNode | undefined = textNode;
      while (current && current.nodeName !== "BUTTON" && current.parentId)
        current = byId.get(current.parentId);
      if (current?.nodeName === "BUTTON") {
        const attributes = current.attributes || [];
        const attributeMap = new Map<string, string>();
        for (let index = 0; index < attributes.length; index += 2)
          attributeMap.set(attributes[index], attributes[index + 1] || "");
        if (
          !attributeMap.has("disabled") &&
          attributeMap.get("aria-disabled") !== "true"
        )
          return true;
      }
    }
    const pageText = await wc
      .executeJavaScript(progressTextScript)
      .catch(() => "");
    const watch = tracker.observe(parseUploadProgressSample(String(pageText)));
    if (watch.notice) await options?.onNotice?.("uploading", watch.notice);
    if (!watch.keepWaiting) {
      await rt.log(
        "xiaohongshu-upload-watchdog-stop " +
          JSON.stringify({
            reason: watch.reason,
            detail: tracker.failureDetail(),
          }),
      );
      return false;
    }
    await rt.sleep(2000);
  }
  const finalWatch = tracker.observe({});
  if (finalWatch.notice) await options?.onNotice?.("uploading", finalWatch.notice);
  await rt.log(
    "xiaohongshu-upload-watchdog-stop " +
      JSON.stringify({
        reason: finalWatch.reason,
        detail: tracker.failureDetail(),
      }),
  );
  return false;
}

async function setXhsSchedule(
  wc: WebContents,
  scheduledAt: string,
  rt: PlatformRuntime,
): Promise<{ ok: boolean; note: string }> {
  const target = new Date(scheduledAt);
  if (Number.isNaN(target.getTime()))
    return { ok: false, note: "定时时间格式无效：" + scheduledAt };
  const text = formatScheduleTime(scheduledAt);
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  await wc.debugger.sendCommand("DOM.enable");
  // 1) 点 d-switch-simulator（真正开关），轮询等它变 checked
  let switched = false;
  for (let i = 0; i < 20 && !switched; i++) {
    switched = await wc
      .executeJavaScript(
        "(()=>{const sw=document.querySelector('.post-time-wrapper .d-switch-simulator');if(!sw)return false;if(!sw.classList.contains('unchecked'))return true;sw.click();return !sw.classList.contains('unchecked')})()",
      )
      .catch(() => false);
    if (!switched) await rt.sleep(1000);
  }
  if (!switched)
    return { ok: false, note: "未找到小红书「定时发布」开关" };
  // 2) 等时间控件出现（上传未完成时不会渲染）。用 JS focus +
  //    CDP Input.insertText，不依赖 backendNodeId（多 frame 查询不稳）。
  let focused = false;
  for (let i = 0; i < 30 && !focused; i++) {
    focused = await wc
      .executeJavaScript(
        "(()=>{const el=document.querySelector('.post-time-wrapper .date-picker-container input');if(!el)return false;el.focus();el.select?.();return document.activeElement===el})()",
      )
      .catch(() => false);
    if (!focused) await rt.sleep(1000);
  }
  if (!focused)
    return {
      ok: false,
      note: "定时开关已打开但未找到时间输入框（视频可能仍在上传）",
    };
  // 3) CDP 真实键盘输入（焦点已在 input 上）
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2,
  });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2,
  });
  await wc.debugger.sendCommand("Input.insertText", { text });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9,
  });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9,
  });
  await rt.sleep(1500);
  let state = await wc
    .executeJavaScript(
      "(()=>{const sw=document.querySelector('.post-time-wrapper .d-switch-simulator');const el=document.querySelector('.post-time-wrapper .date-picker-container input');return{checked:sw?!sw.classList.contains('unchecked'):false,value:el?.value||''}})()",
    )
    .catch(() => ({ checked: false, value: "" }));
  if (!state?.checked || state?.value !== text) {
    for (let retry = 0; retry < 3 && (!state?.checked || state?.value !== text); retry++) {
      await wc.executeJavaScript("(()=>{const el=document.querySelector('.post-time-wrapper .date-picker-container input');if(!el)return;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(el,'');el.dispatchEvent(new Event('input',{bubbles:true}));el.focus();el.select?.()})()").catch(() => undefined);
      await wc.debugger.sendCommand("Input.insertText", { text });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await rt.sleep(1200);
      state = await wc.executeJavaScript("(()=>{const sw=document.querySelector('.post-time-wrapper .d-switch-simulator');const el=document.querySelector('.post-time-wrapper .date-picker-container input');return{checked:sw?!sw.classList.contains('unchecked'):false,value:el?.value||''}})()").catch(() => ({ checked: false, value: "" }));
    }
  }
  await rt.log("xiaohongshu-schedule-verify " + JSON.stringify({ want: text, got: state?.value, checked: state?.checked }));
  if (!state?.checked || state?.value !== text)
    return {
      ok: false,
      note: "定时时间未正确写入（目标 " + text + "，实际 " + String(state?.value) + "），已放弃，避免用错误时间发布",
    };
  return {
    ok: true,
    note: "已设为定时发布 " + state.value + "（平台到点自动发布）",
  };
}

export function createXiaohongshuPlugin(
  rt: PlatformRuntime,
): BuiltinPlatformPlugin {
  return {
    meta: platformMap.xiaohongshu,
    capabilities: {
      schedule: true,
      declareOriginal: true,
      editorCheck: "exclusive",
      verifyManagerUrl: (currentUrl) =>
        xhsOriginFromUrl(currentUrl) + "/new/note-manager",
      verifyTitleTrimLength: 20,
      verifyManageUrlPattern: /note-manager/,
      verifyOriginalDeclaration: true,
    },
    evaluateLogin,
    editorReady,
    waitForPublishReady: (wc, timeout, options) =>
      waitForXhsPublishReady(wc, timeout, rt, options),
    setSchedule: (wc, scheduledAt) => setXhsSchedule(wc, scheduledAt, rt),
  };
}
