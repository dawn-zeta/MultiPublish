import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
  PlatformUploadHost,
} from "./types.ts";
import { formatScheduleTime } from "./utils.ts";
import {
  getKeywords,
  getKeywordExactSource,
} from "../keywords.ts";
import {
  parseUploadProgressSample,
  PublishUploadTracker,
  type PublishReadyWaitOptions,
} from "../publish-upload-watchdog.ts";

const kwJson = (key: string) => JSON.stringify(getKeywords("bilibili", key));
const kwLowerJson = (key: string) =>
  JSON.stringify(getKeywords("bilibili", key).map((word) => word.toLowerCase()));
const kwExactSrc = (key: string) =>
  JSON.stringify(getKeywordExactSource("bilibili", key));

function evaluateLogin(ctx: LoginContext): LoginDecision {
  return {
    loggedIn:
      ctx.host === "member.bilibili.com" &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText,
  };
}

async function editorReady(wc: WebContents): Promise<boolean> {
  const ready = await wc.executeJavaScript(
    "(()=>{const titleKw=" +
      kwJson("titleHints") +
      ";const declKw=" +
      kwJson("declarationPlaceholders") +
      ";const editorKw=" +
      kwJson("editorReadyWords") +
      ";const uploadDoneKw=" +
      kwJson("uploadDoneWords") +
      ";const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const nodes=all(document);const url=/member\\.bilibili\\.com\\/platform\\/upload\\/video(?:\\/|$)/.test(location.href);const fields=nodes.filter(e=>visible(e)&&(e.matches?.('input,textarea,[contenteditable=true]')||e.getAttribute?.('contenteditable')==='true'));const title=fields.some(e=>titleKw.some(w=>(e.getAttribute?.('placeholder')||'').includes(w)));const declaration=fields.some(e=>declKw.some(w=>(e.getAttribute?.('placeholder')||'').includes(w)));const text=((document.body?.innerText||'')+' '+nodes.map(e=>(e.textContent||'').trim()).join(' ')).slice(-16000);const editor=title||declaration||editorKw.some(w=>text.includes(w));const uploadDone=uploadDoneKw.some(w=>text.includes(w))||nodes.some(e=>visible(e)&&e.tagName==='VIDEO');return{ok:url&&editor,uploadDone,fields:fields.length,url,text:text.slice(-1800)}})()",
  );
  return Boolean(ready?.ok || (ready?.uploadDone && ready?.fields > 0));
}

async function waitForVideoInput(
  wc: WebContents,
  timeout: number,
  rt: PlatformRuntime,
) {
  const start = Date.now();
  const staleMarks = getKeywords("bilibili", "staleInputMarks").map((word) =>
    word.toLowerCase(),
  );
  const inputHints = getKeywords("bilibili", "uploadInputHints").map((word) =>
    word.toLowerCase(),
  );
  while (Date.now() - start < timeout) {
    try {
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
        attributes?: string[];
      }>;
      const byId = new Map(nodes.map((node) => [node.nodeId, node]));
      const candidates: Array<{
        nodeId: number;
        score: number;
        order: number;
        info?: string;
      }> = [];
      for (const [order, node] of nodes.entries()) {
        if (node.nodeName !== "INPUT") continue;
        const attrs = node.attributes || [];
        const values = new Map<string, string>();
        for (let index = 0; index < attrs.length; index += 2)
          values.set(attrs[index], attrs[index + 1] || "");
        if ((values.get("type") || "").toLowerCase() !== "file") continue;
        const accept = values.get("accept") || "";
        if (/image/i.test(accept) && !/video/i.test(accept)) continue;
        let score = /video/i.test(accept) ? 0 : 100;
        let current: typeof node | undefined = node;
        for (
          let depth = 0;
          current && depth < 10;
          depth++,
            current = current.parentId
              ? byId.get(current.parentId)
              : undefined
        ) {
          const context = (current.attributes || []).join(" ");
          const lowerContext = context.toLowerCase();
          if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(context))
            score += 500;
          if (staleMarks.some((word) => lowerContext.includes(word)))
            score += 10000;
          if (inputHints.some((word) => lowerContext.includes(word)))
            score -= 100;
        }
        candidates.push({
          nodeId: node.backendNodeId || node.nodeId,
          score,
          order,
          info:
            (values.get("accept") || "") +
            " | " +
            (node.attributes || []).join(" ").slice(0, 200),
        });
      }
      candidates.sort((a, b) => a.score - b.score || a.order - b.order);
      if (candidates[0]) return candidates[0];
    } catch {}
    await rt.sleep(500);
  }
  return undefined;
}

async function selectBilibiliDeclaration(
  wc: WebContents,
  force: boolean | undefined,
  rt: PlatformRuntime,
) {
  force = force ?? false;
  const probeMode =
    process.env.MULTIPUBLISH_BILIBILI_DECLARATION_PROBE === "1";
  const warning = (await wc
    .executeJavaScript(
      "(()=>{const kw=" +
        kwJson("declarationWarningWords") +
        ";const t=document.body?.innerText||'';return kw.some(w=>t.includes(w))})()",
    )
    .catch(() => false)) as boolean;
  if (!probeMode && !force && !warning)
    return { needed: false, fixed: false, found: false };
  // 幂等：已设上值就不重复点击（避免覆盖用户/产品已选的声明类型）
  const beforeValue = (await wc
    .executeJavaScript(
      "(()=>{const hints=" +
        kwJson("declarationFieldHints") +
        ";const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const i=all(document).find(e=>e.tagName==='INPUT'&&hints.some(w=>(e.placeholder||'').includes(w)));return i?(i.value||''):''})()",
    )
    .catch(() => "")) as string;
  if (beforeValue && !probeMode)
    return { needed: false, fixed: true, found: true, value: beforeValue };
  const clicked = (await wc
    .executeJavaScript(
      "(()=>{const opts=" +
        kwJson("declarationOptions") +
        ";const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const items=all(document).filter(e=>{const c=String(e.className||'');return /bcc-option/.test(c)&&(e.tagName==='LI'||e.tagName==='SPAN')});const pick=t=>items.find(e=>e.tagName==='LI'&&(e.textContent||'').trim()===t)||items.find(e=>(e.textContent||'').trim()===t);const target=opts.map(pick).find(Boolean)||items.find(e=>e.tagName==='LI');if(!target)return{found:false,items:items.length};target.click();return{found:true,text:(target.textContent||'').trim(),tag:target.tagName,cls:String(target.className||''),items:items.length}})()",
    )
    .catch(() => ({ found: false }))) as {
    found: boolean;
    text?: string;
    items?: number;
  };
  await rt.sleep(900);
  const state = (await wc
    .executeJavaScript(
      "(()=>{const hints=" +
        kwJson("declarationFieldHints") +
        ";const warnKw=" +
        kwJson("declarationWarningWords") +
        ";const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const i=all(document).find(e=>e.tagName==='INPUT'&&hints.some(w=>(e.placeholder||'').includes(w)));const body=document.body?.innerText||'';return{value:i?(i.value||''):'',warning:warnKw.some(w=>body.includes(w))}})()",
    )
    .catch(() => ({ value: "", warning: false }))) as {
    value: string;
    warning: boolean;
  };
  await rt.log(
    "bilibili-declaration " +
      JSON.stringify({
        ...clicked,
        beforeValue,
        warningBefore: warning,
        ...state,
        probeMode,
        force,
      }),
  );
  // 探针模式只验证"能点中并写入声明"，不改变发布流程判断
  if (probeMode)
    return {
      needed: true,
      fixed: false,
      found: clicked.found && !!state.value,
      value: state.value,
    };
  return {
    needed: true,
    fixed: !!state.value || !state.warning,
    found: clicked.found,
    value: state.value,
  };
}

async function listBilibiliVideoInputNodes(wc: WebContents) {
  const staleMarks = getKeywords("bilibili", "staleInputMarks").map((word) =>
    word.toLowerCase(),
  );
  try {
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
      attributes?: string[];
    }>;
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const result: number[] = [];
    for (const node of nodes) {
      if (node.nodeName !== "INPUT") continue;
      const attrs = node.attributes || [];
      const values = new Map<string, string>();
      for (let index = 0; index < attrs.length; index += 2)
        values.set(attrs[index], attrs[index + 1] || "");
      if ((values.get("type") || "").toLowerCase() !== "file") continue;
      const accept = values.get("accept") || "";
      if (/image/i.test(accept) && !/video/i.test(accept)) continue;
      let stale = false;
      let current: typeof node | undefined = node;
      for (
        let depth = 0;
        current && depth < 10;
        depth++,
          current = current.parentId
            ? byId.get(current.parentId)
            : undefined
      ) {
        const context = (current.attributes || []).join(" ");
        if (staleMarks.some((word) => context.toLowerCase().includes(word))) {
          stale = true;
          break;
        }
      }
      if (!stale) result.push(node.backendNodeId || node.nodeId);
    }
    return result;
  } catch {
    return [];
  }
}

async function waitForUploadStart(
  wc: WebContents,
  timeout: number,
  rt: PlatformRuntime,
) {
  const start = Date.now();
  let evidence = "";
  while (Date.now() - start < timeout) {
    const state = await wc
      .executeJavaScript(
        "(()=>{const startKw=" +
          kwJson("uploadStartWords") +
          ";const editorKw=" +
          kwJson("uploadEditorWords") +
          ";const titleKw=" +
          kwJson("titleHints") +
          ";const landingKw=" +
          kwJson("uploadLandingWords") +
          ";const text=document.body?.innerText||'';const visible=e=>!!e&&e.offsetParent!==null;return{uploading:startKw.some(w=>text.includes(w)),editor:editorKw.some(w=>text.includes(w))||[...document.querySelectorAll('input,textarea')].some(e=>visible(e)&&titleKw.some(w=>(e.placeholder||'').includes(w))),video:[...document.querySelectorAll('video')].some(visible),landing:landingKw.some(w=>text.includes(w))}})()",
      )
      .catch(() => ({
        uploading: false,
        editor: false,
        video: false,
        landing: true,
      }));
    evidence = JSON.stringify(state).slice(0, 2000);
    if (state.uploading || state.editor || state.video)
      return { started: true, evidence };
    await rt.sleep(1500);
  }
  return { started: false, evidence };
}

async function cleanupBilibiliPageEntries(
  wc: WebContents,
  mode: "restored" | "zombie",
) {
  const modeJson = JSON.stringify(mode);
  const replaceWordsJson = kwJson("replaceVideoWords");
  const uploadWordsJson = kwJson("cleanupUploadingWords");
  const doneWordsJson = kwJson("cleanupDoneWords");
  const deleteWordsJson = kwJson("deleteButtonWords");
  const deleteClassJson = kwLowerJson("deleteClassWords");
  return await wc
    .executeJavaScript(
      "(()=>{" +
        "const replaceWords=" +
        replaceWordsJson +
        ";const uploadWords=" +
        uploadWordsJson +
        ";const doneWords=" +
        doneWordsJson +
        ";const deleteWords=" +
        deleteWordsJson +
        ";const deleteCls=" +
        deleteClassJson +
        ";" +
        "const body=document.body?.innerText||'';" +
        "const mode=" +
        modeJson +
        ";" +
        "let markers=[];" +
        "if(mode==='restored'){" +
        "if(!replaceWords.some(w=>body.includes(w)))return{need:false,reason:'no-restored'};" +
        "markers=[...document.querySelectorAll('button,div,span,a')].filter(e=>e.getClientRects?.().length>0&&replaceWords.includes((e.textContent||'').trim()));" +
        "}else{" +
        "if(!uploadWords.some(w=>body.includes(w))||!doneWords.some(w=>body.includes(w)))return{need:false,reason:'no-zombie'};" +
        "markers=[...document.querySelectorAll('div,li,span,p')].filter(e=>e.getClientRects?.().length>0&&uploadWords.some(w=>(e.textContent||'').includes(w))).sort((a,b)=>(a.textContent||'').length-(b.textContent||'').length).slice(0,2);" +
        "}" +
        "const results=[];let clicked=0;" +
        "for(const marker of markers.slice(0,4)){" +
        "let root=marker;" +
        "for(let i=0;i<8&&root&&root!==document.body;i++,root=root.parentElement){const t=(root.textContent||'');if(t.length>60&&t.length<600)break;}" +
        "if(!root||root===document.body)continue;" +
        "const dels=[...root.querySelectorAll('button,[role=button],i,[class*=delete],[class*=close],[class*=remove]')].filter(e=>e.getClientRects?.().length>0&&(deleteWords.includes((e.textContent||'').trim())||deleteCls.some(w=>String(e.className||'').toLowerCase().includes(w))));" +
        "const del=dels[0];" +
        "results.push({text:(root.textContent||'').slice(0,80),delFound:!!del,delCls:del?String(del.className||'').slice(0,80):'',html:root.outerHTML.slice(0,700)});" +
        "if(del){del.click();clicked++;}" +
        "}" +
        "return{need:true,mode,candidates:markers.length,clicked,results};" +
        "})()",
    )
    .catch(() => undefined);
}

async function uploadBilibiliVideo(
  wc: WebContents,
  file: string,
  rt: PlatformRuntime,
  host: PlatformUploadHost,
) {
  const waitForBilibiliVideoInput = (target: WebContents, timeout: number) =>
    waitForVideoInput(target, timeout, rt);
  const waitForBilibiliUploadStart = (target: WebContents, timeout: number) =>
    waitForUploadStart(target, timeout, rt);
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  await wc.debugger.sendCommand("Page.enable").catch(() => undefined);
  let chooserNodeId: number | undefined;
  const listener = (_event: Electron.Event, method: string, params: any) => {
    if (method === "Page.fileChooserOpened" && params?.backendNodeId)
      chooserNodeId = params.backendNodeId;
  };
  wc.debugger.on("message", listener);
  await wc.debugger.sendCommand("Page.setInterceptFileChooserDialog", {
    enabled: true,
  });
  try {
    // B站上传页是 SPA：publish-loaded 后前端还要渲染几秒。先等上传
    // 元素出现（最多 25 秒），否则 3 次重试会在 2 秒内全部落空
    // （2026-10-28 实证：publish-loaded 后 2 秒即报 upload button not found）
    for (let wait = 0; wait < 25; wait += 2) {
      const appeared = await wc
        .executeJavaScript(
          "(()=>{const kw=" +
            kwJson("uploadAppearedWords") +
            ";const visible=e=>!!e&&e.getClientRects?.().length>0;return [...document.querySelectorAll('*')].some(e=>{const t=(e.textContent||'').trim();return visible(e)&&kw.some(w=>t.includes(w))&&t.length<20})})()",
        )
        .catch(() => false);
      if (appeared) break;
      await rt.sleep(2000);
    }
    for (let attempt = 1; attempt <= 3; attempt++) {
      chooserNodeId = undefined;
      const clicked = await host.clickButtonByText(
        wc,
        getKeywords("bilibili", "uploadClickButtons"),
        false,
        true,
      );
      let fallbackClicked = false;
      if (!clicked) {
        fallbackClicked = await wc
          .executeJavaScript(
            "(()=>{const actionKw=" +
              kwJson("uploadFallbackActionWords") +
              ";const fileKw=" +
              kwLowerJson("uploadFallbackFileWords") +
              ";const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const r=[];for(const e of root.querySelectorAll('*')){r.push(e);if(e.shadowRoot)r.push(...all(e.shadowRoot))}return r};const nodes=all(document).filter(visible);const target=nodes.filter(e=>{const text=(e.textContent||'')+' '+(e.getAttribute('aria-label')||'')+' '+(e.getAttribute('title')||'');const ext=text+' '+String(e.className||'');const lowerExt=ext.toLowerCase();return actionKw.some(w=>text.includes(w))&&fileKw.some(w=>lowerExt.includes(w))}).sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height})[0];if(!target)return false;target.click();return true})()",
          )
          .catch(() => false);
      }
      let inputNodeId = 0;
      if (!clicked && !fallbackClicked) {
        // 按钮文本找不到时不再直接抛错（2026-11-04 MIT 批次实证：
        // "upload button not found" 时页面可能改版/文本在 iframe 里）。
        // 先落盘现场快照，再尝试直接 pierce 搜索上传 file input 绑文件
        const buttonSnapshot = await wc
          .executeJavaScript(
            "(()=>{const kw=" +
              kwJson("uploadSnapshotWords") +
              ";return JSON.stringify({url:location.href,frames:[...document.querySelectorAll('iframe')].map(f=>({src:(f.src||'').slice(0,120)})),buttons:[...document.querySelectorAll('button,[role=button],div,span')].filter(e=>e.getClientRects?.().length>0&&(e.textContent||'').trim().length<24).map(e=>(e.textContent||'').trim()).filter(t=>kw.some(w=>t.includes(w))).slice(0,30),body:(document.body?.innerText||'').slice(0,1500)})})()",
          )
          .catch(() => "");
        await rt.log(
          "bilibili-upload-button-missing " +
            String(buttonSnapshot).slice(0, 4000),
        );
        const direct = await waitForBilibiliVideoInput(wc, 10000);
        if (direct) {
          inputNodeId = direct.nodeId;
          void rt.log(
            "bilibili-input-direct " +
              JSON.stringify({ score: direct.score, info: direct.info }).slice(
                0,
                600,
              ),
          );
        } else
          throw new Error("Bilibili current upload button not found");
      }
      if (inputNodeId) {
        // 直接绑定路径：跳过 chooser 等待
      } else {
        const chooserStart = Date.now();
        while (Date.now() - chooserStart < 15000) {
          if (chooserNodeId) {
            inputNodeId = chooserNodeId;
            break;
          }
          await rt.sleep(200);
        }
        if (!inputNodeId) {
          // chooser 未开：程序化 click 真实的 video input，让页面自己
          // 打开 chooser（拦截模式下会触发 fileChooserOpened）。
          // （2026-11-04 Strata 批次实证：CDP 点击上传按钮但 chooser
          // 三次都没开）
          // accept 过滤不能只匹配 /video/i：B站 input 的 accept 是
          // ".mp4,.flv,…" 纯扩展名列表，不含 "video" 字样，旧过滤条件
          // 永远匹配不到 → 兜底从未生效（2026-11-05 用户批次实证
          // bilibili-js-input-click false ×3）。改为扩展名列表匹配，
          // 逐个 click（可见的排前），任一触发 chooser 即被拦截捕获。
          const jsClicked = await wc
            .executeJavaScript(
              "(()=>{const re=/(video\\/|\\.(mp4|flv|avi|wmv|mov|webm|mkv|m4v|mpg|mpeg|ts|rm|rmvb|3gp|f4v|m2ts|mts|m2t|vob|swf|3g2|asf))/i;const all=root=>{const r=[];for(const e of root.querySelectorAll('input[type=file]'))r.push(e);for(const e of root.querySelectorAll('*'))if(e.shadowRoot)r.push(...all(e.shadowRoot));return r};const matched=all(document).filter(e=>re.test(e.accept||''));const inputs=matched.length?matched:all(document).filter(e=>!/image/i.test(e.accept||''));const ordered=inputs.sort((a,b)=>((b.getClientRects?.().length>0)?1:0)-((a.getClientRects?.().length>0)?1:0));let n=0;for(const t of ordered){try{t.click();n++}catch(e){}}return n})()",
            )
            .catch(() => 0);
          await rt.log(
            "bilibili-js-input-click " + String(jsClicked),
          );
          const jsStart = Date.now();
          while (Date.now() - jsStart < 6000) {
            if (chooserNodeId) {
              inputNodeId = chooserNodeId;
              break;
            }
            await rt.sleep(200);
          }
        }
        if (!inputNodeId) {
          // input click 仍无 chooser：直接 JS click 上传容器本身，触发
          // 页面自己的上传事件链。CDP 坐标点击可能被页面推广浮层遮挡
          // 落空（2026-11-05 用户批次实证：clicked:true 但 chooser 未开）
          const wrapHit = await wc
            .executeJavaScript(
              "(()=>{const sels=['.upload-area','.bcc-upload-wrapper','.upload-wrp','.bcc-upload.upload'];for(const s of sels){const e=[...document.querySelectorAll(s)].find(e=>e.getClientRects?.().length>0);if(!e)continue;e.click();return s}return ''})()",
            )
            .catch(() => "");
          await rt.log(
            "bilibili-wrapper-click " + JSON.stringify(wrapHit),
          );
          const wrapStart = Date.now();
          while (Date.now() - wrapStart < 6000) {
            if (chooserNodeId) {
              inputNodeId = chooserNodeId;
              break;
            }
            await rt.sleep(200);
          }
        }
        if (!inputNodeId) {
          const currentInput = await waitForBilibiliVideoInput(
            wc,
            10000,
          );
          if (currentInput) {
            // 活性校验：SPA 重渲染会让旧节点游离，setFileInput 设到
            // 游离节点上页面毫无反应（文件在 input.files 里但上传不启动）
            let live = true;
            try {
              const resolved = await wc.debugger.sendCommand(
                "DOM.resolveNode",
                { backendNodeId: currentInput.nodeId },
              );
              const objectId = resolved.object?.objectId;
              if (objectId) {
                const state = await wc.debugger.sendCommand(
                  "Runtime.callFunctionOn",
                  {
                    objectId,
                    functionDeclaration:
                      'function(){return{connected:this.isConnected,visible:this.getClientRects().length>0}}',
                    returnByValue: true,
                  },
                );
                const value = state.result?.value;
                live = !!(value && value.connected);
                await rt.log(
                  "bilibili-input-state " +
                    JSON.stringify(value).slice(0, 200),
                );
                await wc.debugger
                  .sendCommand("Runtime.releaseObject", { objectId })
                  .catch(() => undefined);
              }
            } catch {
              // 校验失败按可用处理
            }
            if (live) {
              inputNodeId = currentInput.nodeId;
              void rt.log(
                "bilibili-input-picked " +
                  JSON.stringify({
                    attempt,
                    score: currentInput.score,
                    info: currentInput.info,
                  }).slice(0, 600),
              );
            } else {
              const fresh = await waitForBilibiliVideoInput(wc, 8000);
              if (fresh) {
                inputNodeId = fresh.nodeId;
                void rt.log(
                  "bilibili-input-refetched " +
                    JSON.stringify({
                      attempt,
                      score: fresh.score,
                      info: fresh.info,
                    }).slice(0, 600),
                );
              }
            }
          }
        }
      }
      if (!inputNodeId)
        throw new Error("Bilibili current video upload control not found");
      const dispatchOnceOnNode = async (nodeId: number) => {
        try {
          const resolved = await wc.debugger.sendCommand("DOM.resolveNode", {
            backendNodeId: nodeId,
          });
          const objectId = resolved.object?.objectId;
          if (!objectId) return -1;
          const r = await wc.debugger.sendCommand("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration:
              "function(){this.dispatchEvent(new Event('change',{bubbles:true}));return true}",
            returnByValue: true,
          });
          return r.result?.value ? 1 : 0;
        } catch {
          return -1;
        }
      };
      // 多输入逐一尝试（2026-11-06 用户批次实证：chooser 永不弹开且单点
      // 设置页面零反应——页面同时存在可见/隐藏多个 video input，真正绑定
      // 上传组件的未必是被选中那个；chooser 路径打开的是页面自己使用的
      // input，直连路径必须覆盖全部候选）。选中节点优先，其余按 pierce
      // 枚举补充，逐个"设文件+自适应派发"，命中即停。
      const candidateNodeIds = [inputNodeId];
      for (const nodeId of await listBilibiliVideoInputNodes(wc)) {
        if (!candidateNodeIds.includes(nodeId)) candidateNodeIds.push(nodeId);
      }
      await rt.log(
        "bilibili-direct-candidates " + JSON.stringify(candidateNodeIds),
      );
      let uploadStart = { started: false, evidence: "" };
      let dispatched = 0;
      for (const nodeId of candidateNodeIds) {
        await host.setFileInput(wc, nodeId, [file]);
        // 自适应三段式：原生链路可能已自行触发 change（多触发会重复
        // 加分P，2026-11-05 自测实证 3 分P），所以先等 6s，未启动才
        // 在该节点上精准派发一次 change，仍未启动才回退全树派发。
        uploadStart = await waitForBilibiliUploadStart(wc, 6000);
        dispatched = 0;
        if (!uploadStart.started) {
          dispatched = await dispatchOnceOnNode(nodeId);
          uploadStart = await waitForBilibiliUploadStart(wc, 8000);
        }
        if (!uploadStart.started) {
          // 文件选择器拦截路径失效时（2026-11-03 实证：按钮点击了但
          // chooser 从未打开），直接绑定 input 后页面不会自己响应——
          // 必须手动派发 change/input 事件驱动上传。waitForBilibiliVideoInput
          // 用 DOM.getFlattenedDocument(pierce:true) 找 input，可能命中
          // shadow DOM / iframe 里的节点，因此派发必须穿透 shadow root
          // 与同源 iframe，否则页面根本收不到事件（2026-11-04 实证：
          // 文件已设但页面始终停在 landing）
          dispatched = await wc
            .executeJavaScript(
              "(()=>{let count=0;const fire=root=>{for(const inp of root.querySelectorAll('input[type=file]')){inp.dispatchEvent(new Event('change',{bubbles:true}));inp.dispatchEvent(new Event('input',{bubbles:true}));count++}for(const el of root.querySelectorAll('*'))if(el.shadowRoot)fire(el.shadowRoot)};fire(document);for(const f of document.querySelectorAll('iframe,frame')){try{if(f.contentDocument&&f.contentDocument!==document)fire(f.contentDocument)}catch(e){}}return count})()",
            )
            .catch(() => -1);
          uploadStart = await waitForBilibiliUploadStart(wc, 15000);
        }
        void rt.log(
          "bilibili-direct-try " +
            JSON.stringify({
              nodeId,
              dispatched,
              started: uploadStart.started,
            }),
        );
        if (uploadStart.started) break;
      }
      // 上传未开始时落盘页面现场：被点元素、全部 file input、页面文本，
      // 用于定位"点击了但选择器不开/文件已设但页面不响应"的差异
      let missingDiag = "";
      if (!uploadStart.started) {
        missingDiag = await wc
          .executeJavaScript(
            "(()=>{const kw=" +
              kwJson("uploadDiagWords") +
              ";const visible=e=>!!e&&e.getClientRects?.().length>0;return JSON.stringify({url:location.href,buttons:[...document.querySelectorAll('button,[role=button],div[class*=upload],span[class*=upload]')].filter(e=>visible(e)&&kw.some(w=>(e.textContent||'').trim().includes(w))&&(e.textContent||'').trim().length<24).map(e=>({tag:e.tagName,text:(e.textContent||'').trim().slice(0,24),cls:String(e.className||'').slice(0,90)})).slice(0,12),fileInputs:[...document.querySelectorAll('input[type=file]')].map(e=>({accept:e.accept||'',visible:visible(e),cls:String(e.className||'').slice(0,60)})),body:(document.body?.innerText||'').slice(0,1500)})})()",
          )
          .catch((error) => "诊断失败：" + String(error));
      }
      await rt.log(
        "bilibili-upload-attempt " +
          JSON.stringify({
            attempt,
            clicked,
            fallbackClicked,
            usedChooser: chooserNodeId !== undefined,
            dispatched,
            ...uploadStart,
            diag: missingDiag || undefined,
          }).slice(0, 6000),
      );
      if (uploadStart.started) return inputNodeId;
    }
    throw new Error("B站视频上传未开始（已重试 3 次），请检查视频格式与大小");
  } finally {
    wc.debugger.removeListener("message", listener);
    await wc.debugger
      .sendCommand("Page.setInterceptFileChooserDialog", { enabled: false })
      .catch(() => undefined);
  }
}

async function waitForBilibiliPublishReady(
  wc: WebContents,
  timeout: number,
  rt: PlatformRuntime,
  options?: PublishReadyWaitOptions,
) {
  const tracker =
    options?.tracker ??
    new PublishUploadTracker({
      platform: "bilibili",
      baseTimeoutMs: timeout,
      fileSizeBytes: options?.fileSizeBytes,
      hardDeadline: options?.hardDeadline,
    });
  let lastDiagnosticAt = 0;
  while (Date.now() < tracker.currentDeadline()) {
    const state = await wc
      .executeJavaScript(
        "(()=>{const publishRe=new RegExp(" +
          kwExactSrc("publishReadyButtons") +
          ");const titleKw=" +
          kwJson("titleHints") +
          ";const failedKw=" +
          kwJson("uploadFailedWords") +
          ";const visible=e=>!!e&&e.getClientRects?.().length>0&&getComputedStyle(e).visibility!=='hidden';const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const nodes=all(document).filter(visible);const buttons=nodes.filter(e=>e.matches?.('button,[role=button],a,div,span')&&publishRe.test((e.textContent||'').trim()));const publish=buttons.some(e=>!e.disabled&&e.getAttribute('aria-disabled')!=='true'&&!String(e.className||'').includes('disabled'));const title=nodes.find(e=>e.matches?.('input,textarea,[contenteditable=true]')&&titleKw.some(w=>(e.getAttribute('placeholder')||'').includes(w)));const titleValue=typeof title?.value==='string'?title.value:(title?.textContent||'');const text=document.body?.innerText||'';return{publish,title:!!titleValue.trim(),failed:failedKw.some(w=>text.includes(w)),url:location.href,text:text.slice(-12000)}})()",
      )
      .catch(() => ({ publish: false, title: false, failed: false, url: wc.getURL(), text: "" }));
    if (state.failed) throw new Error("B站平台返回视频上传失败");
    if (Date.now() - lastDiagnosticAt >= 10000) {
      lastDiagnosticAt = Date.now();
      await rt.log(
        "bilibili-publish-ready-state " + JSON.stringify(state).slice(0, 5000),
      );
    }
    // Bilibili keeps a static “上传进度” label in the editor after the
    // upload is complete. The actionable submit control is the reliable
    // readiness signal, so do not gate on that stale label.
    // 但"上传中…/当前速度/剩余时间"是上传进行中的真实信号：2026-11-25
    // Ling 批次实证——上传 0%（0.0MB/s）时"立即投稿"按钮+标题已就绪
    // 即放行，随后 setBilibiliSchedule 找不到定时开关（尚未渲染）导致
    // 整个任务失败。上传进行中必须继续等。
    const uploadOngoing = getKeywords("bilibili", "uploadOngoingWords").some(
      (word) => state.text.includes(word),
    );
    if (state.publish && state.title && !uploadOngoing) return true;
    const watch = tracker.observe(parseUploadProgressSample(String(state.text || "")));
    if (watch.notice) await options?.onNotice?.("uploading", watch.notice);
    if (!watch.keepWaiting) {
      await rt.log(
        "bilibili-upload-watchdog-stop " +
          JSON.stringify({
            reason: watch.reason,
            detail: tracker.failureDetail(),
          }),
      );
      return false;
    }
    await rt.sleep(1500);
  }
  const finalWatch = tracker.observe({});
  if (finalWatch.notice) await options?.onNotice?.("uploading", finalWatch.notice);
  await rt.log(
    "bilibili-upload-watchdog-stop " +
      JSON.stringify({
        reason: finalWatch.reason,
        detail: tracker.failureDetail(),
      }),
  );
  return false;
}

async function setBilibiliSchedule(
  wc: WebContents,
  scheduledAt: string,
  rt: PlatformRuntime,
): Promise<{ ok: boolean; note: string }> {
  const target = new Date(scheduledAt);
  if (Number.isNaN(target.getTime()))
    return { ok: false, note: "定时时间格式无效：" + scheduledAt };
  const delta = target.getTime() - Date.now();
  if (delta < 5 * 60_000)
    return { ok: false, note: "B站要求至少 5 分钟后定时发布" };
  if (delta > 15 * 24 * 3600_000)
    return { ok: false, note: "B站要求 15 天以内定时发布" };
  const text = formatScheduleTime(scheduledAt);
  // 短信验证弹窗挡住时不做无效操作
  const blocked = await wc
    .executeJavaScript(
      "(()=>{const kw=" +
        kwJson("smsVerifyWords") +
        ";return !!document.querySelector('input.sms-cell')&&kw.some(w=>(document.body?.innerText||'').includes(w))})()",
    )
    .catch(() => false);
  if (blocked)
    return {
      ok: false,
      note: "B站触发短信验证（input.sms-cell），请先手动完成验证再重新发布",
    };
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  // 1) 点定时开关（可能被风控遮挡，最多 10 轮）
  let on = false;
  for (let i = 0; i < 10 && !on; i++) {
    const box = await wc
      .executeJavaScript(
        "(()=>{const el=document.querySelector('.time-container .switch-container');if(!el)return null;el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return{x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2),on:!!el.querySelector('.switch-roll[class*=on]')||!!el.closest('.is-on')}})()",
      )
      .catch(() => null);
    if (!box) { await rt.sleep(1000); continue; }
    if (box.on) { on = true; break; }
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", x: box.x, y: box.y, button: "left", buttons: 1, clickCount: 1 });
    await rt.sleep(120);
    await wc.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", x: box.x, y: box.y, button: "left", buttons: 0, clickCount: 1 });
    await rt.sleep(1000);
    on = await wc
      .executeJavaScript(
        "(()=>{const kw=" +
          kwJson("scheduleOnWords") +
          ";const el=document.querySelector('.time-container .switch-container');const t=document.querySelector('.time-container')?.innerText||'';return !!(el&&(el.querySelector('.switch-roll[class*=on]')||el.closest('.is-on')||el.className.includes('active'))||kw.some(w=>t.includes(w)))})()",
      )
      .catch(() => false);
  }
  if (!on)
    return { ok: false, note: "未找到或无法打开 B站定时发布开关（可能被短信验证遮挡）" };
  // 2) 找时间输入框（控件结构未完全取证：风控挡住探测），通用匹配
  let found = false;
  for (let i = 0; i < 20 && !found; i++) {
    found = await wc
      .executeJavaScript(
        "(()=>{const t=document.querySelector('.time-container');if(!t)return false;const ins=[...t.querySelectorAll('input')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&e.type!=='checkbox'});const el=ins[0];if(!el)return false;el.focus();el.select?.();return document.activeElement===el})()",
      )
      .catch(() => false);
    if (!found) await rt.sleep(1000);
  }
  if (!found)
    return { ok: false, note: "定时开关已打开但未找到时间输入框" };
  // 3) 真实键盘输入 + 严格回读（同抖音/快手事故教训）
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
  await wc.debugger.sendCommand("Input.insertText", { text });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await wc.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await rt.sleep(1500);
  const got = await wc
    .executeJavaScript(
      "(()=>{const t=document.querySelector('.time-container');const el=[...(t?.querySelectorAll('input')||[])].find(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&e.type!=='checkbox'});return el?.value||''})()",
    )
    .catch(() => "");
  await rt.log("bilibili-schedule-verify " + JSON.stringify({ want: text, got }));
  if (got !== text)
    return { ok: false, note: "定时时间未正确写入（目标 " + text + "，实际 " + got + "），已放弃" };
  return { ok: true, note: "已设为定时发布 " + got + "（平台到点自动发布）" };
}

export function createBilibiliPlugin(rt: PlatformRuntime): BuiltinPlatformPlugin {
  return {
    meta: platformMap.bilibili,
    capabilities: {
      schedule: true,
      declareOriginal: false,
      editorCheck: "exclusive",
      verifyManagerUrl: () =>
        "https://member.bilibili.com/platform/upload-manager/article",
      verifyManageUrlPattern:
        /member\.bilibili\.com\/platform\/upload-manager\//,
    },
    evaluateLogin,
    editorReady,
    waitForPublishReady: (wc, timeout, options) =>
      waitForBilibiliPublishReady(wc, timeout, rt, options),
    setSchedule: (wc, scheduledAt) =>
      setBilibiliSchedule(wc, scheduledAt, rt),
    cleanupUploadPage: (wc, mode) => cleanupBilibiliPageEntries(wc, mode),
    uploadVideo: (wc, file, host) => uploadBilibiliVideo(wc, file, rt, host),
    selectDeclaration: (wc, force) =>
      selectBilibiliDeclaration(wc, force, rt),
  };
}
