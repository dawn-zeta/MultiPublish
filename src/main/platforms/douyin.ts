import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";
import { formatScheduleTime } from "./utils.ts";
import { getKeywords, getKeywordExactSource } from "../keywords.ts";

function evaluateLogin(ctx: LoginContext): LoginDecision {
  return {
    loggedIn:
      ctx.host === "creator.douyin.com" &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText,
  };
}

async function editorReady(wc: WebContents): Promise<boolean> {
  const url = wc.getURL();
  if (!/creator-micro\/content\/(publish|post\/video)/.test(url)) return false;
  const titleHints = JSON.stringify(getKeywords("douyin", "titleHints"));
  const ready = await wc.executeJavaScript(
    "(()=>{const kw=" +
      titleHints +
      ";const visible=e=>!!e&&e.offsetParent!==null;const title=[...document.querySelectorAll('input')].find(e=>{const ph=e.placeholder||'';return visible(e)&&kw.some(w=>ph.includes(w))});const editor=[...document.querySelectorAll('[contenteditable=true]')].find(visible);return!!title&&!!editor})()",
  );
  return Boolean(ready);
}

async function setDouyinSchedule(
  wc: WebContents,
  scheduledAt: string,
  rt: PlatformRuntime,
): Promise<{ ok: boolean; note: string }> {
  const target = new Date(scheduledAt);
  if (Number.isNaN(target.getTime()))
    return { ok: false, note: "定时时间格式无效：" + scheduledAt };
  const now = Date.now();
  const delta = target.getTime() - now;
  if (delta < 2 * 3600_000)
    // 2026-11-24 用户批次：并发排队导致任务真正执行时距目标不足 2 小时，
    // 平台拒绝。提示要可操作 —— 明确说清剩余时间与解决方式。
    return {
      ok: false,
      note:
        "距设定时间只剩 " +
        Math.max(0, Math.floor(delta / 60000)) +
        " 分钟，抖音要求至少 2 小时后（任务排队消耗了时间）；请选更晚的时间后重新发布",
    };
  if (delta > 14 * 24 * 3600_000)
    return { ok: false, note: "抖音要求 14 天以内定时发布" };
  const pad = (n: number) => String(n).padStart(2, "0");
  const text =
    target.getFullYear() +
    "-" +
    pad(target.getMonth() + 1) +
    "-" +
    pad(target.getDate()) +
    " " +
    pad(target.getHours()) +
    ":" +
    pad(target.getMinutes());

  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  await wc.debugger.sendCommand("DOM.enable");
  const scheduleLabelSrc = JSON.stringify(
    getKeywordExactSource("douyin", "scheduleLabels"),
  );
  const timePlaceholders = JSON.stringify(
    getKeywords("douyin", "scheduleTimePlaceholders"),
  );
  // 1) 勾选"定时发布" label（重试等待控件渲染）
  let switched = false;
  for (let i = 0; i < 20 && !switched; i++) {
    switched = await wc
      .executeJavaScript(
        "(()=>{const re=new RegExp(" +
          scheduleLabelSrc +
          ");const vis=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0};const labels=[...document.querySelectorAll('label')].filter(vis).filter(e=>re.test((e.textContent||'').trim()));const el=labels[labels.length-1];if(!el)return false;if(el.getAttribute('data-checked')==='true')return true;el.click();return el.getAttribute('data-checked')==='true'})()",
      )
      .catch(() => false);
    if (!switched) await rt.sleep(1000);
  }
  if (!switched)
    return { ok: false, note: "未找到抖音「定时发布」单选控件" };
  // 2) 等时间输入框出现
  let timeInput: { backendNodeId: number; value: string } | undefined;
  for (let i = 0; i < 20 && !timeInput; i++) {
    const flat = await wc.debugger.sendCommand("DOM.getFlattenedDocument", {
      depth: -1,
      pierce: true,
    });
    const node = (flat.nodes as Array<{
      nodeName: string;
      backendNodeId?: number;
      attributes?: string[];
      nodeValue?: string;
    }>).find((n) => {
      if (n.nodeName !== "INPUT" || !n.backendNodeId) return false;
      const attrs = n.attributes || [];
      const map = new Map<string, string>();
      for (let k = 0; k < attrs.length; k += 2)
        map.set(attrs[k], attrs[k + 1] || "");
      return (
        timePlaceholders.includes(map.get("placeholder") || "") ||
        map.get("format") === "yyyy-MM-dd HH:mm"
      );
    });
    if (node?.backendNodeId) {
      timeInput = { backendNodeId: node.backendNodeId, value: "" };
      break;
    }
    await rt.sleep(1000);
  }
  if (!timeInput)
    return { ok: false, note: "未找到抖音定时时间输入框" };
  // 3) CDP 真实键盘输入：focus → 全选 → 逐字输入 → Tab 失焦提交
  await wc.debugger.sendCommand("DOM.focus", {
    backendNodeId: timeInput.backendNodeId,
  });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "a",
    code: "KeyA",
    windowsVirtualKeyCode: 65,
    modifiers: 2,
  });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", {
    type: "keyUp",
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
  await rt.sleep(1500);
  // 4) 严格回读：值必须**完全等于**目标时间。2026-11-24 用户批次实证：
  //    Ctrl+A 没选中旧值时 insertText 把新时间**追加**成
  //    "21:252026-11-24 22:00"，只检查非空会误判成功、平台却用错误时间。
  let state = await readDouyinSchedule(wc);
  if (!state.checked || state.value !== text) {
    // 强重试：JS 全选 + 删除，再 insertText（最多 3 次）
    for (let retry = 0; retry < 3 && (!state.checked || state.value !== text); retry++) {
      await wc.executeJavaScript(
        "(()=>{const phs=" +
          timePlaceholders +
          ";const t=[...document.querySelectorAll('input')].find(e=>phs.includes(e.getAttribute('placeholder')||'')||e.getAttribute('format')==='yyyy-MM-dd HH:mm');if(!t)return;const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;setter?.call(t,'');t.dispatchEvent(new Event('input',{bubbles:true}));t.focus();t.select()})()",
      ).catch(() => undefined);
      await wc.debugger.sendCommand("Input.insertText", { text });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      await rt.sleep(1200);
      state = await readDouyinSchedule(wc);
    }
  }
  await rt.log("douyin-schedule-verify " + JSON.stringify({ want: text, got: state.value, checked: state.checked }));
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

async function readDouyinSchedule(wc: WebContents) {
  const scheduleLabelSrc = JSON.stringify(
    getKeywordExactSource("douyin", "scheduleLabels"),
  );
  const timePlaceholders = JSON.stringify(
    getKeywords("douyin", "scheduleTimePlaceholders"),
  );
  return (await wc
    .executeJavaScript(
      "(()=>{const re=new RegExp(" +
        scheduleLabelSrc +
        ");const phs=" +
        timePlaceholders +
        ";const inputs=[...document.querySelectorAll('input')];const t=inputs.find(e=>phs.includes(e.getAttribute('placeholder')||'')||e.getAttribute('format')==='yyyy-MM-dd HH:mm');const l=[...document.querySelectorAll('label')].find(e=>re.test((e.textContent||'').trim()));return{value:t?.value||'',checked:l?.getAttribute('data-checked')==='true'}})()",
    )
    .catch(() => ({ value: "", checked: false }))) as { value: string; checked: boolean };
}

export function createDouyinPlugin(rt: PlatformRuntime): BuiltinPlatformPlugin {
  return {
    meta: platformMap.douyin,
    capabilities: {
      schedule: true,
      declareOriginal: true,
      editorCheck: "exclusive",
      verifyManagerUrl: () =>
        "https://creator.douyin.com/creator-micro/content/manage",
      verifyTitleTrimLength: 30,
      verifyManageUrlPattern:
        /creator\.douyin\.com\/creator-micro\/content\/manage/,
      verifyOriginalDeclaration: true,
    },
    evaluateLogin,
    editorReady,
    setSchedule: (wc, scheduledAt) =>
      setDouyinSchedule(wc, scheduledAt, rt),
  };
}
