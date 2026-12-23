import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";
import { formatScheduleTime } from "./utils.ts";
import {
  getKeywords,
  getKeywordExactSource,
} from "../keywords.ts";

async function evaluateLogin(ctx: LoginContext): Promise<LoginDecision> {
  const invalidSrc = JSON.stringify(
    getKeywordExactSource("kuaishou", "loginInvalidNames"),
  );
  const excludedWords = JSON.stringify(
    getKeywords("kuaishou", "loginNameExcludedWords"),
  );
  const stableKuaishouName = (await ctx.wc
    .executeJavaScript(
      "(()=>{const invalid=new RegExp(" +
        invalidSrc +
        ");const excluded=" +
        excludedWords +
        ";const visible=e=>!!e&&e.offsetParent!==null;const selectors=['header [class*=name]','header [class*=nickname]','header [class*=user]','aside [class*=name]','[class*=user-info] [class*=name]','[class*=userInfo] [class*=name]','[data-testid*=user]','[data-testid*=nickname]'];for(const selector of selectors){for(const node of document.querySelectorAll(selector)){if(!visible(node))continue;const value=(node.textContent||'').trim().replace(/\\s+/g,' ');if(value.length>1&&value.length<30&&!invalid.test(value)&&!/[|｜]/.test(value)&&!excluded.some(w=>value.includes(w)))return value}}return ''})()",
    )
    .catch(() => "")) as string;
  return {
    loggedIn: ctx.host === "cp.kuaishou.com" && !ctx.base.visibleLogin,
    name: stableKuaishouName,
  };
}

async function editorReady(wc: WebContents): Promise<boolean> {
  const readyWords = JSON.stringify(getKeywords("kuaishou", "editorReadyWords"));
  const ready = await wc.executeJavaScript(
    "(()=>{const words=" +
      readyWords +
      ";const text=document.body?.innerText||'';return words.some(w=>text.includes(w))&&!!document.querySelector('[contenteditable=true],textarea,input')})()",
  );
  return Boolean(ready);
}

async function setKuaishouSchedule(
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
  const scheduleLabels = JSON.stringify(getKeywords("kuaishou", "scheduleLabels"));
  const timePlaceholders = JSON.stringify(
    getKeywords("kuaishou", "scheduleTimePlaceholders"),
  );
  // 1) 点"定时发布" radio（轮询等待）
  let switched = false;
  for (let i = 0; i < 20 && !switched; i++) {
    switched = await wc
      .executeJavaScript(
        "(()=>{const kw=" +
          scheduleLabels +
          ";const ls=[...document.querySelectorAll('label.ant-radio-wrapper')].filter(e=>{const t=(e.textContent||'').trim();return kw.some(w=>t.startsWith(w))});const el=ls[ls.length-1];if(!el)return false;const input=el.querySelector('input');if(input?.checked)return true;el.click();return !!el.querySelector('input')?.checked})()",
      )
      .catch(() => false);
    if (!switched) await rt.sleep(1000);
  }
  if (!switched)
    return { ok: false, note: "未找到快手「定时发布」单选控件" };
  // 2) antd DatePicker 的 input 初始是 readonly，**必须先真实点击**
  //    才会解除 readonly 并激活输入（2026-11-24 实证：点击前 readonly
  //    =true，点击后 readonly=false）。因此先找坐标 → CDP 鼠标点击 →
  //    再 JS focus + select。
  let focused = false;
  for (let i = 0; i < 40 && !focused; i++) {
    const box = await wc
      .executeJavaScript(
        "(()=>{const phs=" +
          timePlaceholders +
          ";const el=[...document.querySelectorAll('input')].find(e=>phs.includes(e.getAttribute('placeholder')||''));if(!el)return null;el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()",
      )
      .catch(() => null);
    if (box) {
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseMoved", x: box.x, y: box.y,
      });
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1,
      });
      await rt.sleep(120);
      await wc.debugger.sendCommand("Input.dispatchMouseEvent", {
        type: "mouseReleased", x: box.x, y: box.y, button: "left", buttons: 0, clickCount: 1,
      });
      await rt.sleep(500);
      focused = await wc
        .executeJavaScript(
          "(()=>{const phs=" +
            timePlaceholders +
            ";const el=[...document.querySelectorAll('input')].find(e=>phs.includes(e.getAttribute('placeholder')||''));if(!el||el.hasAttribute('readonly'))return false;el.focus();el.select?.();return document.activeElement===el})()",
        )
        .catch(() => false);
    }
    if (!focused) await rt.sleep(1500);
  }
  if (!focused)
    return { ok: false, note: "快手日期输入框点击后仍未激活（视频可能仍在上传）" };
  // 3) CDP 真实键盘输入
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
  let state = await readKuaishouSchedule(wc);
  if (!state.checked || state.value !== text) {
    // 2026-11-24 事故：回读只查非空 → 平台保存了打开开关时的默认值
    // （当前+1h），与目标不符。强重试直到完全一致。
    for (let retry = 0; retry < 3 && (!state.checked || state.value !== text); retry++) {
      const hit = await wc.executeJavaScript("(()=>{const phs=" + timePlaceholders + ";const e=[...document.querySelectorAll('input')].find(x=>phs.includes(x.getAttribute('placeholder')||''));if(!e)return false;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(e,'');e.dispatchEvent(new Event('input',{bubbles:true}));e.focus();e.select?.();return true})()").catch(() => false);
      if (!hit) break;
      await wc.debugger.sendCommand("Input.insertText", { text });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await rt.sleep(1200);
      state = await readKuaishouSchedule(wc);
    }
  }
  await rt.log("kuaishou-schedule-verify " + JSON.stringify({ want: text, got: state.value, checked: state.checked }));
  if (!state.checked || state.value !== text)
    return {
      ok: false,
      note: "定时时间未正确写入（目标 " + text + "，实际 " + state.value + "），已放弃，避免用错误时间发布",
    };
  return {
    ok: true,
    note: "已设为定时发布 " + state.value + "（平台到点自动发布）",
  };
}

async function readKuaishouSchedule(wc: WebContents) {
  const scheduleLabels = JSON.stringify(getKeywords("kuaishou", "scheduleLabels"));
  const timePlaceholders = JSON.stringify(
    getKeywords("kuaishou", "scheduleTimePlaceholders"),
  );
  return (await wc
    .executeJavaScript(
      "(()=>{const kw=" +
        scheduleLabels +
        ";const phs=" +
        timePlaceholders +
        ";const el=[...document.querySelectorAll('input')].find(e=>phs.includes(e.getAttribute('placeholder')||''));const l=[...document.querySelectorAll('label.ant-radio-wrapper')].find(e=>{const t=(e.textContent||'').trim();return kw.some(w=>t.startsWith(w))});return{value:el?.value||'',checked:!!l?.querySelector('input')?.checked}})()",
    )
    .catch(() => ({ value: "", checked: false }))) as { value: string; checked: boolean };
}

export function createKuaishouPlugin(rt: PlatformRuntime): BuiltinPlatformPlugin {
  return {
    meta: platformMap.kuaishou,
    capabilities: {
      schedule: true,
      declareOriginal: false,
      editorCheck: "exclusive",
      verifyManagerUrl: () => "https://cp.kuaishou.com/article/manage/video",
      verifyManageUrlPattern: /cp\.kuaishou\.com\/article\/manage\//,
    },
    evaluateLogin,
    editorReady,
    setSchedule: (wc, scheduledAt) =>
      setKuaishouSchedule(wc, scheduledAt, rt),
  };
}
