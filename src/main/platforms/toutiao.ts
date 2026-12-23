import type { WebContents } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformFileHost,
  PlatformFileInput,
  PlatformRuntime,
} from "./types.ts";
import { formatScheduleTime } from "./utils.ts";
import {
  getKeywords,
  getKeywordExactSource,
} from "../keywords.ts";

function evaluateLogin(ctx: LoginContext): LoginDecision {
  return {
    loggedIn:
      /mp.toutiao.com$/.test(ctx.host) &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText,
  };
}

async function editorReady(wc: WebContents): Promise<boolean> {
  const coverWords = JSON.stringify(
    getKeywords("toutiao", "overviewCoverWords"),
  );
  const settingsWords = JSON.stringify(
    getKeywords("toutiao", "editorSettingsWords"),
  );
  const ready = await wc.executeJavaScript(
    "(()=>{const coverKw=" +
      coverWords +
      ";const settingsKw=" +
      settingsWords +
      ";const text=document.body?.innerText||'';const fields=[...document.querySelectorAll('input,textarea')].filter(e=>e.offsetParent!==null);const cover=coverKw.some(w=>text.includes(w));const settings=settingsKw.some(w=>text.includes(w));return fields.length>0&&(settings||cover)})()",
  );
  return Boolean(ready);
}

async function setToutiaoSchedule(
  wc: WebContents,
  scheduledAt: string,
  rt: PlatformRuntime,
): Promise<{ ok: boolean; note: string }> {
  const target = new Date(scheduledAt);
  if (Number.isNaN(target.getTime()))
    return { ok: false, note: "定时时间格式无效：" + scheduledAt };
  const body = await wc
    .executeJavaScript("document.body?.innerText||''")
    .catch(() => "");
  const unsupportedWords = getKeywords("toutiao", "scheduleUnsupportedWords");
  const unsupported = String(body)
    .split(/\r?\n/)
    .some(
      (line) =>
        unsupportedWords.length > 0 &&
        unsupportedWords.every((word) => line.includes(word)),
    );
  if (unsupported)
    return {
      ok: false,
      note: "当前视频为竖版（9:16），头条平台明示竖版不支持定时发布；请用横版视频或改为立即发布",
    };
  const text = formatScheduleTime(scheduledAt);
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  const scheduleLabelSrc = JSON.stringify(
    getKeywordExactSource("toutiao", "scheduleLabels"),
  );
  const timePlaceholders = JSON.stringify(
    getKeywords("toutiao", "scheduleTimePlaceholders"),
  );
  // 通用搜索"定时发布"开关（checkbox/switch）
  let toggled = false;
  for (let i = 0; i < 15 && !toggled; i++) {
    toggled = await wc
      .executeJavaScript(
        "(()=>{const labelRe=new RegExp(" +
          scheduleLabelSrc +
          ");const all=[...document.querySelectorAll('*')];const el=all.find(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&labelRe.test((e.textContent||'').trim())&&e.children.length<3});if(!el)return false;const cb=el.querySelector('input[type=checkbox],[role=switch]')||el.closest('label')?.querySelector('input[type=checkbox]');if(cb){if(cb.checked)return true;cb.click();return !!cb.checked}const sib=el.parentElement?.querySelector('[class*=switch]');if(sib){sib.click();return true}return false})()",
      )
      .catch(() => false);
    if (!toggled) await rt.sleep(1000);
  }
  if (!toggled)
    return { ok: false, note: "未找到头条定时发布开关（横版视频才有此功能）" };
  // 找时间输入 + 严格回读
  let found = false;
  for (let i = 0; i < 15 && !found; i++) {
    found = await wc
      .executeJavaScript(
        "(()=>{const phs=" +
          timePlaceholders +
          ";const ins=[...document.querySelectorAll('input')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&e.type==='text'&&(phs.some(w=>(e.getAttribute('placeholder')||'').includes(w))||!!e.getAttribute('format'))});const el=ins[ins.length-1];if(!el)return false;el.focus();el.select?.();return document.activeElement===el})()",
      )
      .catch(() => false);
    if (!found) await rt.sleep(1000);
  }
  if (!found) return { ok: false, note: "定时开关已打开但未找到时间输入框" };
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await wc.debugger.sendCommand("Input.insertText", { text });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await rt.sleep(1500);
  const got = await wc
    .executeJavaScript(
      "(()=>{const phs=" +
        timePlaceholders +
        ";const ins=[...document.querySelectorAll('input')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&e.type==='text'&&(phs.some(w=>(e.getAttribute('placeholder')||'').includes(w))||!!e.getAttribute('format'))});return ins[ins.length-1]?.value||''})()",
    )
    .catch(() => "");
  await rt.log("toutiao-schedule-verify " + JSON.stringify({ want: text, got }));
  if (got !== text)
    return { ok: false, note: "定时时间未正确写入（目标 " + text + "，实际 " + got + "），已放弃" };
  return { ok: true, note: "已设为定时发布 " + got + "（平台到点自动发布）" };
}

async function injectToutiaoCover(
  wc: WebContents,
  coverPath: string,
  excludeNodeId: number,
  rt: PlatformRuntime,
  host: PlatformFileHost,
) {
  const inputs = await host.getFileInputs(wc).catch(
    () => [] as PlatformFileInput[],
  );
  await rt.log(
    "toutiao-cover-inputs " +
      JSON.stringify(
        inputs.map((i) => ({ nodeId: i.nodeId, accept: i.accept })),
      ).slice(0, 2000),
  );
  const candidates = inputs.filter(
    (i) => i.nodeId !== excludeNodeId && !/video/i.test(i.accept),
  );
  for (const input of candidates) {
    try {
      await host.setFileInput(wc, input.nodeId, [coverPath]);
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
        backendNodeId: input.nodeId,
      });
      const objectId = resolved.object?.objectId;
      if (objectId)
        await wc.debugger.sendCommand("Runtime.callFunctionOn", {
          objectId,
          functionDeclaration:
            "function(){this.dispatchEvent(new Event('change',{bubbles:true}));this.dispatchEvent(new Event('input',{bubbles:true}));return true}",
          returnByValue: true,
        });
      await rt.sleep(2500);
      const appliedWords = JSON.stringify(
        getKeywords("toutiao", "coverAppliedWords"),
      );
      const applied = await wc
        .executeJavaScript(
          "(()=>{const kw=" +
            appliedWords +
            ";const t=document.body?.innerText||'';return kw.some(w=>t.includes(w))||!!document.querySelector('img[src^=\"blob:\"]')})()",
        )
        .catch(() => false);
      await rt.log(
        "toutiao-cover-inject " +
          JSON.stringify({ nodeId: input.nodeId, applied }),
      );
      if (applied) return true;
    } catch (error) {
      await rt.log(
        "toutiao-cover-inject-error " + String(error).slice(0, 200),
      );
    }
  }
  return false;
}

async function dropToutiaoCover(
  wc: WebContents,
  coverPath: string,
  rt: PlatformRuntime,
) {
  try {
    const buf = await fs.readFile(coverPath);
    const mime = /\.png$/i.test(coverPath)
      ? "image/png"
      : /\.webp$/i.test(coverPath)
        ? "image/webp"
        : "image/jpeg";
    const name = path.basename(coverPath);
    const dropWords = JSON.stringify(getKeywords("toutiao", "coverDropWords"));
    const dropClassWords = JSON.stringify(
      getKeywords("toutiao", "coverDropClassWords"),
    );
    const result = (await wc
      .executeJavaScript(
        "((b64,mime,name)=>{const dropWords=" +
          dropWords +
          ";const dropClassWords=" +
          dropClassWords +
          ";const bin=atob(b64);const arr=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)arr[i]=bin.charCodeAt(i);const file=new File([arr],name,{type:mime});const dt=new DataTransfer();dt.items.add(file);const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const visible=e=>!!e&&e.getClientRects?.().length>0;const nodes=all(document).filter(e=>{if(!visible(e))return false;const t=(e.textContent||'').trim();const c=String(e.className||'').toLowerCase();const r=e.getBoundingClientRect();const clsHit=dropClassWords.some(w=>c.includes(w.toLowerCase()));const textHit=dropWords.some(w=>t.includes(w));return r.width>60&&r.height>40&&(textHit||clsHit)}).sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height}).slice(0,8);let drops=0;for(const el of nodes){try{el.dispatchEvent(new DragEvent('dragenter',{dataTransfer:dt,bubbles:true,cancelable:true}));el.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true}));el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));drops++}catch(e){}}let inputs=0;for(const i of all(document).filter(e=>e.tagName==='INPUT'&&e.type==='file'&&!/video/i.test(e.accept||''))){try{i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));i.dispatchEvent(new Event('input',{bubbles:true}));inputs++}catch(e){}}return{drops,inputs}})(" +
          JSON.stringify(buf.toString("base64")) +
          "," +
          JSON.stringify(mime) +
          "," +
          JSON.stringify(name) +
          ")",
      )
      .catch(() => ({ drops: 0, inputs: 0 }))) as {
      drops: number;
      inputs: number;
    };
    await rt.sleep(2500);
    const appliedWords = JSON.stringify(
      getKeywords("toutiao", "coverAppliedWords"),
    );
    const applied = await wc
      .executeJavaScript(
        "(()=>{const kw=" +
          appliedWords +
          ";const t=document.body?.innerText||'';return kw.some(w=>t.includes(w))})()",
      )
      .catch(() => false);
    await rt.log(
      "toutiao-cover-drop " +
        JSON.stringify({ ...result, applied, bytes: buf.length }),
    );
    return !!applied;
  } catch (error) {
    await rt.log(
      "toutiao-cover-drop-error " + String(error).slice(0, 300),
    );
    return false;
  }
}

export function createToutiaoPlugin(rt: PlatformRuntime): BuiltinPlatformPlugin {
  return {
    meta: platformMap.toutiao,
    capabilities: {
      schedule: true,
      declareOriginal: false,
      editorCheck: "additive",
      verifyManagerUrl: () =>
        "https://mp.toutiao.com/profile_v4/manage/content/all",
      verifyTitleTrimLength: 30,
      verifyManageUrlPattern:
        /mp\.toutiao\.com\/profile_v4\/manage\/content\//,
      injectCover: (wc, coverPath, excludeNodeId, host) =>
        injectToutiaoCover(wc, coverPath, excludeNodeId, rt, host),
      dropCover: (wc, coverPath) => dropToutiaoCover(wc, coverPath, rt),
    },
    evaluateLogin,
    editorReady,
    setSchedule: (wc, scheduledAt) =>
      setToutiaoSchedule(wc, scheduledAt, rt),
  };
}
