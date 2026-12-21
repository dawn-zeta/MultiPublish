import type { WebContents } from "electron";
import { platformMap } from "../../shared/platforms.ts";
import type {
  BuiltinPlatformPlugin,
  LoginContext,
  LoginDecision,
  PlatformRuntime,
} from "./types.ts";

export const redactWeixinDiagnostic = (value: unknown, limit = 16000) =>
String(value ?? "")
  .replace(
    /((?:cookie|sessionid|token|findertoken|encfilekey|authkey)["']?\s*[:=]\s*["']?)[^"'&\s,}]+/gi,
    "$1[redacted]",
  )
  .replace(/([?&](?:token|findertoken|encfilekey)=)[^&\s]+/gi, "$1[redacted]")
  .slice(0, limit);

export const weixinPostListRecorder = `(()=>{try{if(window.__multipublishPostListRecorder)return true;window.__multipublishPostListRecorder=true;window.__multipublishPostListEvidence=[];const record=(url,body)=>{if(!/\\/post\\/post_list(?:\\?|$)/.test(String(url||""))||typeof body!=="string")return;try{const parsed=JSON.parse(body);const list=parsed?.data?.list;if(!Array.isArray(list))return;const titles=list.map(item=>({objectId:String(item?.objectId||"").slice(0,120),createTime:item?.createTime,titles:[item?.desc?.description,item?.desc?.mpTitle,item?.description,item?.title,...(Array.isArray(item?.desc?.shortTitle)?item.desc.shortTitle.map(value=>typeof value==="string"?value:value?.shortTitle):[])].filter(value=>typeof value==="string"&&value.trim())}));window.__multipublishPostListEvidence.push({url:String(url),titles});if(window.__multipublishPostListEvidence.length>4)window.__multipublishPostListEvidence.shift()}catch(_){}};const fetch0=window.fetch;if(typeof fetch0==="function")window.fetch=function(input,init){const url=typeof input==="string"?input:input?.url||"";return fetch0.call(this,input,init).then(response=>{if(/\\/post\\/post_list(?:\\?|$)/.test(String(url)))response.clone().text().then(body=>record(url,body)).catch(()=>{});return response})};const open0=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(method,url){this.__multipublishPostListUrl=String(url||"");return open0.apply(this,arguments)};const send0=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.send=function(body){if(/\\/post\\/post_list(?:\\?|$)/.test(this.__multipublishPostListUrl||""))this.addEventListener("load",()=>{try{record(this.__multipublishPostListUrl,this.responseText)}catch(_){}});return send0.call(this,body)};return true}catch(_){return false}})()`;
export const extractWeixinPostListTitles = (body: string) => {
try {
  const list = JSON.parse(body)?.data?.list;
  if (!Array.isArray(list)) return [] as string[];
  return list.flatMap((item: any) =>
    [
      item?.desc?.description,
      item?.desc?.mpTitle,
      item?.description,
      item?.title,
      ...(Array.isArray(item?.desc?.shortTitle)
        ? item.desc.shortTitle.map((value: any) =>
            typeof value === "string" ? value : value?.shortTitle,
          )
        : []),
    ].filter(
      (value): value is string =>
        typeof value === "string" && Boolean(value.trim()),
    ),
  );
} catch {
  return [] as string[];
}
};

function evaluateLogin(ctx: LoginContext): LoginDecision {
  const workspaceRoute = /^\/platform(?:\/|$)/.test(ctx.pathname);
  const workspaceText =
    /发表视频|内容管理|数据概览|动态管理|视频号助手|创作管理|数据中心/.test(
      ctx.base.text,
    );
  return {
    loggedIn:
      ctx.host === "channels.weixin.qq.com" &&
      !ctx.base.visibleLogin &&
      !ctx.base.loginText &&
      (workspaceRoute || workspaceText),
  };
}

function createWeixinEditorReady(rt: PlatformRuntime) {
  let lastWeixinFrameDiagnosticAt = 0;
  return async (
    wc: WebContents,
    ctx: { uploadFailure?: string },
  ): Promise<boolean> => {
    const uploadFailure = ctx.uploadFailure;
    if (uploadFailure) throw new Error(uploadFailure);
    const ready = await wc.executeJavaScript(
      "(()=>{const visible=e=>!!e&&e.offsetParent!==null;const all=root=>{const result=[];for(const e of root.querySelectorAll('*')){result.push(e);if(e.shadowRoot)result.push(...all(e.shadowRoot))}return result};const nodes=all(document);const fields=nodes.filter(e=>visible(e)&&(e.matches?.('input,textarea,[contenteditable=true]')||e.getAttribute?.('contenteditable')==='true'));const text=(document.body?.innerText||'')+' '+nodes.map(e=>(e.textContent||'').trim()).join(' ');const login=/扫码登录|手机号登录|验证码登录|APP扫一扫登录/.test(text);const editor=/视频描述|作品描述|发表视频|声明原创|原创声明|封面|发布设置|添加话题/.test(text);const uploadError=/上传失败|上传出错|视频格式不支持|文件损坏/.test(text);return{ok:/channels\\.weixin\\.qq\\.com\\/platform/.test(location.href)&&!login&&!uploadError&&fields.length>0&&editor,url:location.href,fields:fields.length,editor,uploadError,login,text:text.slice(-1800)}})()",
    );
    void rt.log(
      "weixin-editor-check url=" +
        wc.getURL() +
        " result=" +
        JSON.stringify(ready).slice(0, 2500),
    );
    if (ready?.ok) return true;
    if (Date.now() - lastWeixinFrameDiagnosticAt >= 10000) {
      lastWeixinFrameDiagnosticAt = Date.now();
      const frameDiagnostics = await Promise.all(
        wc.mainFrame.framesInSubtree.map(async (frame) => {
          const state = await Promise.race([
            frame
              .executeJavaScript(
                "(()=>{const summary=e=>({tag:e.tagName,text:(e.textContent||'').trim().slice(0,300),type:e.type||'',placeholder:e.getAttribute?.('placeholder')||'',className:String(e.className||'').slice(0,200),display:getComputedStyle(e).display,visibility:getComputedStyle(e).visibility,rect:(()=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height}})()});return{url:location.href,title:document.title,visibilityState:document.visibilityState,body:(document.body?.innerText||'').slice(-5000),fields:[...document.querySelectorAll('input,textarea,[contenteditable=true]')].map(summary),buttons:[...document.querySelectorAll('button,[role=button]')].map(summary),videos:[...document.querySelectorAll('video')].map(e=>({...summary(e),src:e.currentSrc||e.src,readyState:e.readyState,duration:e.duration,paused:e.paused}))}})()",
              )
              .catch((error) => ({ error: String(error) })),
            new Promise<{ error: string }>((resolve) =>
              setTimeout(() => resolve({ error: "frame timeout" }), 2000),
            ),
          ]);
          return {
            frameUrl: frame.url,
            frameName: frame.name,
            state,
          };
        }),
      );
      await rt.log(
        "weixin-frame-diagnostics " +
          JSON.stringify(frameDiagnostics).slice(0, 30000),
      );
    }
    return false;
  };
}

export function createWeixinPlugin(rt: PlatformRuntime): BuiltinPlatformPlugin {
  return {
    meta: platformMap.weixin,
    capabilities: {
      schedule: false,
      declareOriginal: true,
      editorCheck: "exclusive",
      verifyManagerUrl: () =>
        "https://channels.weixin.qq.com/platform/post/list",
      verifyPostList: true,
    },
    evaluateLogin,
    editorReady: createWeixinEditorReady(rt),
  };
}
