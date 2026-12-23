import { promises as fs } from "node:fs";
import type { WebContents, WebFrameMain } from "electron";
import type { PublishDraft, TaskStatus } from "../shared/types";
import {
  renderTemplate,
  type PlatformPluginConfig,
  type PluginLoginConfig,
  type PluginStep,
  type PluginVerifyConfig,
} from "./plugin-config.ts";
import { COMMON_KEYWORDS } from "../shared/keywords.ts";

export type PluginProgress = (
  status: TaskStatus,
  message: string,
) => Promise<void>;
export type PluginLog = (message: string) => Promise<void> | void;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULT_LOGIN_SELECTORS = [
  "main#login-form",
  ".login-box-container",
  "[class*=login-box]",
  "[class*=login-container]",
  "[class*=qrcode]",
  "[class*=qr-code]",
  "img[alt*=qrcode i]",
  "img[src*=qrcode i]",
];
const DEFAULT_LOGIN_TEXT_PATTERNS = [...COMMON_KEYWORDS.loginTextWords];
const DEFAULT_NAME_SELECTORS = [
  "[class*=user-name]",
  "[class*=username]",
  "[class*=nickname]",
  "[class*=account-name]",
  "[class*=userName]",
  "[class*=nickName]",
];
const DEFAULT_LOGGED_OUT_PATH_PATTERN = "^/(login|passport|signin|auth)(/|$)";

/**
 * 注入到页面脚本的通用 DOM 工具：深度遍历 shadow DOM、可见性判定、
 * 文案匹配与 React 兼容的输入赋值。每个 executeJavaScript 都是独立
 * IIFE，因此统一用这段前导代码拼接。
 */
export const DOM_HELPERS = `const mpVisible=(e)=>{if(!e||typeof e.getClientRects!=='function'||e.getClientRects().length===0)return false;const s=getComputedStyle(e);return s.visibility!=='hidden'&&s.display!=='none'};const mpAll=(root)=>{const out=[];const walk=(r)=>{let list=[];try{list=r.querySelectorAll('*')}catch(_){}for(const el of list){out.push(el);if(el.shadowRoot)walk(el.shadowRoot)}};walk(root);return out};const mpQuery=(root,selector)=>{const out=[];const walk=(r)=>{try{out.push(...r.querySelectorAll(selector))}catch(_){}let list=[];try{list=r.querySelectorAll('*')}catch(_){}for(const el of list){if(el.shadowRoot)walk(el.shadowRoot)}};walk(root);return out};const mpEnabled=(e)=>!e.disabled&&e.getAttribute?.('aria-disabled')!=='true'&&getComputedStyle(e).pointerEvents!=='none';const mpText=(e)=>(e.innerText||e.textContent||'').trim();`;

export function allFrames(wc: WebContents): WebFrameMain[] {
  try {
    return [wc.mainFrame, ...wc.mainFrame.framesInSubtree];
  } catch {
    return [];
  }
}

export async function readFrameTexts(wc: WebContents): Promise<string> {
  const frames = allFrames(wc);
  const texts = await Promise.all(
    frames.map((frame) =>
      frame
        .executeJavaScript(
          "(()=>document.body?document.body.innerText:'')()",
        )
        .then((value) => String(value || ""))
        .catch(() => ""),
    ),
  );
  return texts.join("\n");
}

export async function cdpCommand(
  wc: WebContents,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15000,
): Promise<any> {
  if (wc.isDestroyed()) throw new Error("发布窗口已关闭");
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      wc.debugger.sendCommand(method, params),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`CDP 调用超时：${method}`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export const normalizeText = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

function hostMatches(host: string, allowed: string[]) {
  const lower = host.toLowerCase();
  return allowed.some((item) => {
    const target = item.toLowerCase();
    return lower === target || lower.endsWith("." + target);
  });
}

function pluginHosts(plugin: PlatformPluginConfig): string[] {
  if (plugin.login?.hosts?.length) return plugin.login.hosts;
  const hosts: string[] = [];
  for (const raw of [plugin.homeUrl, plugin.publishUrl]) {
    try {
      const host = new URL(raw).hostname;
      if (host) hosts.push(host);
    } catch {
      // 校验阶段已拦截非法 URL，这里兜底忽略
    }
  }
  return hosts;
}

/** 按插件登录配置判定登录态（供 BrowserManager.getLoginState 调用） */
export async function evaluatePluginLogin(
  wc: WebContents,
  plugin: PlatformPluginConfig,
): Promise<{ loggedIn: boolean; pending: boolean; name: string }> {
  const url = wc.getURL();
  let host = "";
  let pathname = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    pathname = parsed.pathname;
  } catch {
    // about:blank 等非 URL 页面
  }
  const config: PluginLoginConfig = plugin.login ?? {};
  const loginSelectors = config.loginSelectors?.length
    ? config.loginSelectors
    : DEFAULT_LOGIN_SELECTORS;
  const nameSelectors = config.nameSelectors?.length
    ? config.nameSelectors
    : DEFAULT_NAME_SELECTORS;
  const loginTextPatterns = config.loginTextPatterns?.length
    ? config.loginTextPatterns
    : config.loginSelectors
      ? []
      : DEFAULT_LOGIN_TEXT_PATTERNS;
  const payload = JSON.stringify({
    loginSelectors,
    loggedInSelectors: config.loggedInSelectors ?? [],
    nameSelectors,
    loginTextPatterns,
  });
  let result:
    | {
        loginEl: boolean;
        loggedInEl: boolean;
        loginText: boolean;
        name: string;
        text: string;
      }
    | undefined;
  try {
    result = await wc.executeJavaScript(
      `((cfg)=>{${DOM_HELPERS}const text=(document.body?.innerText||'').slice(0,12000);const has=(selectors)=>selectors.some(sel=>mpQuery(document,sel).some(mpVisible));const loginEl=has(cfg.loginSelectors);const loggedInEl=has(cfg.loggedInSelectors);const loginText=cfg.loginTextPatterns.some(p=>{try{return new RegExp(p).test(text)}catch(_){return text.includes(p)}});let name='';for(const sel of cfg.nameSelectors){const node=mpQuery(document,sel).find(mpVisible);const value=(node?.textContent||'').trim();if(value.length>1&&value.length<40){name=value;break}}return{loginEl,loggedInEl,loginText,name,text}})(${payload})`,
    );
  } catch {
    return { loggedIn: false, pending: false, name: "" };
  }
  if (!result) return { loggedIn: false, pending: false, name: "" };
  const pathPattern = config.loggedOutPathPattern
    ? new RegExp(config.loggedOutPathPattern, "i")
    : new RegExp(DEFAULT_LOGGED_OUT_PATH_PATTERN, "i");
  const pathLogin = pathPattern.test(pathname);
  const hostOk = hostMatches(host, pluginHosts(plugin));
  const loginSignals = result.loginEl || result.loginText;
  let loggedIn = false;
  if (hostOk && !pathLogin) {
    loggedIn =
      config.loggedInSelectors?.length
        ? result.loggedInEl && !loginSignals
        : !loginSignals;
  }
  const pending =
    !loggedIn &&
    (loginSignals ||
      pathLogin ||
      !host ||
      /login|passport|signin|sso|auth/i.test(host) ||
      result.text.trim().length < 20);
  return { loggedIn, pending, name: result.name };
}

export interface FillLocateOptions {
  selector?: string;
  placeholder?: string;
  label?: string;
  target?: "input" | "textarea" | "contenteditable";
}

const FILL_TARGET_JS = `const matchTarget=(el,target)=>{if(!target)return true;if(target==='input')return el.tagName==='INPUT';if(target==='textarea')return el.tagName==='TEXTAREA';if(target==='contenteditable')return !!el.isContentEditable||el.getAttribute('contenteditable')==='true'||el.getAttribute('contenteditable')==='';return true};`;

export async function fillFieldInFrames(
  wc: WebContents,
  options: FillLocateOptions,
  value: string,
): Promise<
  | { found: true; actual: string; tag: string }
  | { found: false }
> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    placeholder: options.placeholder ?? "",
    label: options.label ?? "",
    target: options.target ?? "",
    value,
  });
  const script = `((cfg)=>{${DOM_HELPERS}${FILL_TARGET_JS}const isField=(e)=>e&&(e.tagName==='INPUT'||e.tagName==='TEXTAREA'||e.isContentEditable||e.getAttribute?.('contenteditable')!==null&&e.getAttribute?.('contenteditable')!==undefined);const visibleField=(e)=>isField(e)&&mpVisible(e)&&matchTarget(e,cfg.target)&&!(e.tagName==='INPUT'&&/file|hidden|checkbox|radio|submit|button/i.test(e.type||''));let el=null;if(cfg.selector){el=mpQuery(document,cfg.selector).find(visibleField)||null}else if(cfg.placeholder){let re=null;try{re=new RegExp(cfg.placeholder,'i')}catch(_){re=null}const hint=(e)=>(e.getAttribute('placeholder')||e.getAttribute('data-placeholder')||e.getAttribute('aria-label')||'');el=mpAll(document).filter(visibleField).find(e=>{const h=hint(e);return re?re.test(h):h.includes(cfg.placeholder)})||null}else if(cfg.label){const label=(cfg.label||'').trim();const nodes=mpAll(document).filter(e=>mpVisible(e)&&mpText(e).includes(label)&&e.tagName!=='BODY'&&e.tagName!=='HTML');nodes.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});const anchor=nodes[0];if(anchor){let scope=anchor;for(let i=0;i<5&&scope&&!el;i++){const candidate=mpAll(scope).find(visibleField);if(candidate){el=candidate;break}scope=scope.parentElement}if(!el){let prev=anchor.previousElementSibling;while(prev&&!el){el=mpAll(prev).find(visibleField)||null;prev=prev.previousElementSibling}}}}if(!el)return{found:false};el.scrollIntoView({block:'center'});try{el.focus()}catch(_){}const editable=!!el.isContentEditable||el.getAttribute('contenteditable')==='true'||el.getAttribute('contenteditable')==='';if(editable&&el.tagName!=='INPUT'&&el.tagName!=='TEXTAREA'){const range=document.createRange();range.selectNodeContents(el);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);let inserted=false;try{inserted=document.execCommand('insertText',false,cfg.value)}catch(_){}if(!inserted)el.textContent=cfg.value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:cfg.value}));el.dispatchEvent(new Event('change',{bubbles:true}))}else{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;if(setter)setter.call(el,cfg.value);else el.value=cfg.value;el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:cfg.value}));el.dispatchEvent(new Event('change',{bubbles:true}))}try{el.blur()}catch(_){}const actual=(el.tagName==='INPUT'||el.tagName==='TEXTAREA')?String(el.value||''):String(el.innerText||el.textContent||'');return{found:true,actual,tag:el.tagName}})(${payload})`;
  for (const frame of allFrames(wc)) {
    if (frame.isDestroyed?.()) continue;
    const result = (await frame.executeJavaScript(script).catch(() => undefined)) as
      | { found?: boolean; actual?: string; tag?: string }
      | undefined;
    if (result?.found)
      return {
        found: true,
        actual: String(result.actual ?? ""),
        tag: String(result.tag ?? ""),
      };
  }
  return { found: false };
}

export interface ClickLocateOptions {
  selector?: string;
  text?: string;
  exact?: boolean;
  within?: string;
}

const LOCATE_CLICK_JS = `((cfg)=>{${DOM_HELPERS}let root=document;if(cfg.within){const scope=mpQuery(document,cfg.within).find(mpVisible);if(!scope)return null;root=scope}const center=(el)=>{el.scrollIntoView({block:'center',inline:'center'});const rect=el.getBoundingClientRect();return{x:Math.round(rect.left+rect.width/2),y:Math.round(rect.top+rect.height/2),label:mpText(el).slice(0,40)}};if(cfg.selector){const els=mpQuery(root,cfg.selector).filter(e=>mpVisible(e)&&mpEnabled(e));if(!els.length)return null;els.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});return center(els[0])}if(cfg.text){const target=(cfg.text||'').trim();const nodes=mpAll(root).filter(e=>{if(e===document.body||e===document.documentElement||!mpVisible(e)||!mpEnabled(e))return false;const tag=e.tagName;if(tag==='SCRIPT'||tag==='STYLE'||tag==='HTML'||tag==='BODY')return false;if(e.children.length>6&&e.querySelector&&mpText(e).length>target.length*4)return false;return true});const exact=nodes.filter(e=>mpText(e)===target);const contains=nodes.filter(e=>mpText(e).includes(target));const prefer=(list)=>{if(!list.length)return null;const score=(e)=>{const tag=e.tagName.toLowerCase();const role=(e.getAttribute('role')||'').toLowerCase();let s=0;if(tag==='button'||tag==='a'||tag==='label'||role==='button')s-=1000;if(e.children.length===0)s-=100;const r=e.getBoundingClientRect();s+=r.width*r.height;return s};return list.slice().sort((a,b)=>score(a)-score(b))[0]};const chosen=prefer(exact)||(cfg.exact?null:prefer(contains));if(!chosen)return null;return center(chosen)}return null})`;

export async function locateClickPoint(
  wc: WebContents,
  options: ClickLocateOptions,
): Promise<{ x: number; y: number; label: string } | null> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    text: options.text ?? "",
    exact: options.exact === true,
    within: options.within ?? "",
  });
  const main = await wc
    .executeJavaScript(`${LOCATE_CLICK_JS}(${payload})`)
    .catch(() => null);
  if (main) return main;
  return null;
}

async function clickInSubFrames(
  wc: WebContents,
  options: ClickLocateOptions,
): Promise<boolean> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    text: options.text ?? "",
    exact: options.exact === true,
    within: options.within ?? "",
  });
  const frames = allFrames(wc).slice(1);
  for (const frame of frames) {
    if (frame.isDestroyed?.()) continue;
    const clicked = await frame
      .executeJavaScript(
        `(()=>{const point=${LOCATE_CLICK_JS}(${payload});if(!point)return false;const el=document.elementFromPoint(point.x,point.y);if(el){el.click();return true}return false})()`,
      )
      .catch(() => false);
    if (clicked) return true;
  }
  return false;
}

export async function clickTarget(
  wc: WebContents,
  options: ClickLocateOptions,
): Promise<{ clicked: boolean; label?: string }> {
  const point = await locateClickPoint(wc, options);
  if (point) {
    try {
      await cdpCommand(wc, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: point.x,
        y: point.y,
      });
      await cdpCommand(wc, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });
      await sleep(90);
      await cdpCommand(wc, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      });
      return { clicked: true, label: point.label };
    } catch {
      // CDP 不可用时退化为页面内 click
    }
    const fallbackPayload = JSON.stringify({
      selector: options.selector ?? "",
      text: options.text ?? "",
      exact: options.exact === true,
      within: options.within ?? "",
    });
    const jsClicked = await wc
      .executeJavaScript(
        `(()=>{const point=${LOCATE_CLICK_JS}(${fallbackPayload});if(!point)return false;const el=document.elementFromPoint(point.x,point.y);if(el){el.click();return true}return false})()`,
      )
      .catch(() => false);
    if (jsClicked) return { clicked: true, label: point.label };
  }
  if (await clickInSubFrames(wc, options))
    return { clicked: true, label: options.text };
  return { clicked: false };
}

export async function clickCheckbox(
  wc: WebContents,
  options: { selector?: string; text?: string },
): Promise<boolean> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    text: options.text ?? "",
  });
  const script = `((cfg)=>{${DOM_HELPERS}const clicked=(e)=>{e.scrollIntoView({block:'center'});try{e.click()}catch(_){return false}return true};if(cfg.selector){const el=mpQuery(document,cfg.selector).find(e=>e.tagName==='INPUT'||mpVisible(e));if(!el)return false;if(el.tagName==='INPUT'&&el.type==='checkbox'){if(el.checked)return true;return clicked(el)}return clicked(el)}const target=(cfg.text||'').trim();const boxes=mpAll(document).filter(e=>e.tagName==='INPUT'&&e.type==='checkbox');for(const box of boxes){const label=box.closest('label');const wrap=label||box.parentElement;const text=wrap?mpText(wrap):'';if(text.includes(target)){if(box.checked)return true;return clicked(box)}}const nodes=mpAll(document).filter(e=>mpVisible(e)&&mpText(e).includes(target)&&e.children.length<=2&&e.tagName!=='SCRIPT'&&e.tagName!=='STYLE');nodes.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});for(const node of nodes){const wrap=node.closest('label')||node;if(clicked(wrap))return true}return false})(${payload})`;
  for (const frame of allFrames(wc)) {
    if (frame.isDestroyed?.()) continue;
    const done = await frame.executeJavaScript(script).catch(() => false);
    if (done) return true;
  }
  return false;
}

export async function findElementState(
  wc: WebContents,
  options: {
    selector?: string;
    text?: string;
    exact?: boolean;
    visible?: boolean;
  },
): Promise<boolean> {
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    text: options.text ?? "",
    exact: options.exact === true,
    visible: options.visible !== false,
  });
  const script = `((cfg)=>{${DOM_HELPERS}const mustVisible=cfg.visible!==false;if(cfg.selector){if(mpQuery(document,cfg.selector).some(e=>mustVisible?mpVisible(e):true))return true}if(cfg.text){const target=(cfg.text||'').trim();const hit=mpAll(document).find(e=>{if(e===document.body||e===document.documentElement)return false;if(mustVisible&&!mpVisible(e))return false;const value=mpText(e);return cfg.exact?value===target:value.includes(target)});if(hit)return true}return false})(${payload})`;
  for (const frame of allFrames(wc)) {
    if (frame.isDestroyed?.()) continue;
    const found = await frame.executeJavaScript(script).catch(() => false);
    if (found) return true;
  }
  return false;
}

export async function uploadFiles(
  wc: WebContents,
  options: {
    selector?: string;
    nearText?: string;
    accept?: "video" | "image";
  },
  files: string[],
  timeout: number,
  log: PluginLog,
  onPoll?: () => Promise<void>,
): Promise<boolean> {
  const token = "mp-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const payload = JSON.stringify({
    selector: options.selector ?? "",
    nearText: options.nearText ?? "",
    accept: options.accept ?? "",
    token,
  });
  const markScript = `((cfg)=>{${DOM_HELPERS}const isFileInput=(e)=>e&&e.tagName==='INPUT'&&(e.type||'').toLowerCase()==='file';let pool=mpAll(document).filter(isFileInput);if(cfg.selector){const matched=mpQuery(document,cfg.selector);const hit=pool.filter(input=>matched.some(node=>node===input||(node.contains&&node.contains(input))||(node.parentElement&&node.parentElement.contains(input)&&input.type==='file')));if(hit.length)pool=hit;else if(matched.some(isFileInput))pool=matched.filter(isFileInput)}if(cfg.nearText){const target=cfg.nearText.trim();const anchors=mpAll(document).filter(e=>mpVisible(e)&&mpText(e).includes(target)&&e.tagName!=='BODY'&&e.tagName!=='HTML');anchors.sort((a,b)=>{const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();return ar.width*ar.height-br.width*br.height});let near=[];for(const anchor of anchors.slice(0,6)){let scope=anchor;for(let depth=0;depth<5&&scope&&!near.length;depth++){near=mpAll(scope).filter(isFileInput);scope=scope.parentElement}if(near.length)break}if(near.length)pool=near;else return false}if(cfg.accept==='image'){const imagePool=pool.filter(e=>/image/i.test(e.getAttribute('accept')||'')||/jpg|jpeg|png|webp/i.test(e.getAttribute('accept')||''));if(imagePool.length)pool=imagePool}else if(cfg.accept==='video'){const videoPool=pool.filter(e=>/video/i.test(e.getAttribute('accept')||'')||!/image/i.test(e.getAttribute('accept')||''));if(videoPool.length)pool=videoPool}if(!pool.length)return false;const stale=mpAll(document).filter(e=>e.getAttribute&&e.getAttribute('data-mp-upload-token'));for(const el of stale)el.removeAttribute('data-mp-upload-token');pool[0].setAttribute('data-mp-upload-token',cfg.token);return true})(${payload})`;
  const start = Date.now();
  let marked = false;
  while (Date.now() - start < timeout) {
    if (onPoll) await onPoll();
    for (const frame of allFrames(wc)) {
      if (frame.isDestroyed?.()) continue;
      marked = Boolean(
        await frame.executeJavaScript(markScript).catch(() => false),
      );
      if (marked) break;
    }
    if (marked) break;
    await sleep(600);
  }
  if (!marked) {
    await log(`plugin-upload-no-input ${JSON.stringify({ selector: options.selector, nearText: options.nearText, accept: options.accept })}`);
    return false;
  }
  try {
    await cdpCommand(wc, "DOM.enable");
    const flattened = await cdpCommand(wc, "DOM.getFlattenedDocument", {
      depth: -1,
      pierce: true,
    });
    const nodes = (flattened?.nodes || []) as Array<{
      nodeId: number;
      nodeName: string;
      backendNodeId?: number;
      attributes?: string[];
    }>;
    let target: (typeof nodes)[number] | undefined;
    for (const node of nodes) {
      if (node.nodeName !== "INPUT") continue;
      const attributes = node.attributes || [];
      for (let index = 0; index < attributes.length; index += 2) {
        if (
          attributes[index] === "data-mp-upload-token" &&
          attributes[index + 1] === token
        ) {
          target = node;
          break;
        }
      }
      if (target) break;
    }
    if (!target) {
      await log("plugin-upload-token-not-found-in-cdp-tree");
      return false;
    }
    await cdpCommand(wc, "DOM.setFileInputFiles", {
      backendNodeId: target.backendNodeId || target.nodeId,
      files,
    });
    await log(`plugin-upload-ok files=${files.length}`);
    return true;
  } catch (error) {
    await log("plugin-upload-cdp-error " + String(error));
    return false;
  }
}

export async function pollUntil<T>(
  timeout: number,
  interval: number,
  check: () => Promise<T | undefined>,
): Promise<T | undefined> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await check();
    if (result !== undefined) return result;
    await sleep(interval);
  }
  return undefined;
}

const isLoginPath = (url: string) => {
  try {
    return new RegExp(DEFAULT_LOGGED_OUT_PATH_PATTERN, "i").test(
      new URL(url).pathname,
    );
  } catch {
    return false;
  }
};

async function verifyPublishedTitle(
  wc: WebContents,
  verify: PluginVerifyConfig,
  plugin: PlatformPluginConfig,
  draft: PublishDraft,
  log: PluginLog,
  defaultTimeout: number,
): Promise<{ ok: true; url: string } | { ok: false; url: string; reason: "timeout" | "login" }> {
  const verifyUrl = verify.url;
  if (!verifyUrl) return { ok: false, url: wc.getURL(), reason: "timeout" };
  const expectedTitle = verify.titleTrimLength
    ? Array.from(draft.title).slice(0, verify.titleTrimLength).join("")
    : draft.title;
  const expected = normalizeText(expectedTitle);
  const timeout = verify.timeout ?? defaultTimeout;
  const interval = verify.interval ?? 5000;
  const start = Date.now();
  let lastUrl = verifyUrl;
  while (Date.now() - start < timeout) {
    await wc.loadURL(verifyUrl).catch((error) => {
      if (!/ERR_ABORTED/.test(String(error))) throw error;
    });
    await sleep(Math.min(interval, 5000));
    lastUrl = wc.getURL();
    if (isLoginPath(lastUrl)) {
      await log("plugin-verify-login-required " + lastUrl);
      return { ok: false, url: lastUrl, reason: "login" };
    }
    if (verify.inputSelector || verify.inputPlaceholder) {
      const filled = await fillFieldInFrames(
        wc,
        {
          selector: verify.inputSelector,
          placeholder: verify.inputPlaceholder,
        },
        expectedTitle,
      );
      if (filled.found) {
        await sleep(800);
        if (verify.buttonSelector || verify.buttonText) {
          const clicked = await clickTarget(wc, {
            selector: verify.buttonSelector,
            text: verify.buttonText,
          });
          if (clicked.clicked) await sleep(2000);
        }
      }
    }
    const body = normalizeText(await readFrameTexts(wc));
    if (expected.length >= 2 && body.includes(expected)) {
      await log(`plugin-verify-ok ${plugin.id} ${lastUrl}`);
      return { ok: true, url: lastUrl };
    }
    const remaining = timeout - (Date.now() - start);
    if (remaining > 0) await sleep(Math.min(interval, remaining));
  }
  await log(`plugin-verify-timeout ${plugin.id} ${lastUrl}`);
  return { ok: false, url: lastUrl, reason: "timeout" };
}

export async function resolveUploadFiles(
  draft: PublishDraft,
  role: "video" | "images" | "cover",
): Promise<{ files?: string[]; error?: string }> {
  let files: string[];
  if (role === "video") {
    const video = draft.mediaPaths[0];
    if (!video) return { error: "草稿没有选择视频文件" };
    files = [video];
  } else if (role === "images") {
    files = draft.mediaPaths.filter(Boolean);
    if (!files.length) return { error: "草稿没有选择图片文件" };
  } else {
    if (!draft.coverPath) return { error: "草稿没有封面图片" };
    files = [draft.coverPath];
  }
  for (const file of files) {
    const stat = await fs.stat(file).catch(() => undefined);
    if (!stat?.isFile() || stat.size === 0)
      return { error: "文件不存在或为空：" + file };
  }
  return { files };
}

/**
 * 执行声明式插件的发布配方。步骤执行失败会抛出 Error（由调用方补充
 * 现场截图），验真未命中返回 manual_required，命中才返回 success。
 */
export async function runPluginRecipe(
  wc: WebContents,
  plugin: PlatformPluginConfig,
  draft: PublishDraft,
  progress: PluginProgress,
  log: PluginLog,
): Promise<
  | { status: "success"; message: string }
  | { status: "manual_required"; message: string }
> {
  const contentTypes = plugin.contentTypes ?? ["video"];
  if (!contentTypes.includes(draft.type))
    return {
      status: "manual_required",
      message: `${plugin.name}插件未声明支持${draft.type === "video" ? "视频" : "图文"}发布`,
    };
  const timeouts = plugin.publish.timeouts ?? {};
  const defaultTimeout = timeouts.default ?? 15000;
  const uploadTimeout = timeouts.upload ?? 60000;
  let uploadingReported = false;
  for (let index = 0; index < plugin.publish.steps.length; index++) {
    const step: PluginStep = plugin.publish.steps[index];
    await log(`plugin-step ${plugin.id} #${index} ${step.action}`);
    switch (step.action) {
      case "waitFor": {
        const timeout = step.timeout ?? defaultTimeout;
        const found = await pollUntil(timeout, 500, async () => {
          return (await findElementState(wc, step)) ? true : undefined;
        });
        if (!found && !step.optional)
          throw new Error(
            `等待页面元素超时：${step.selector ?? step.text ?? ""}`,
          );
        break;
      }
      case "wait":
        await sleep(step.ms);
        break;
      case "waitUrl": {
        const timeout = step.timeout ?? defaultTimeout;
        const pattern = new RegExp(step.pattern);
        const matched = await pollUntil(timeout, 500, async () => {
          return pattern.test(wc.getURL()) ? true : undefined;
        });
        if (!matched)
          throw new Error(
            `等待页面跳转超时（${step.pattern}），当前地址：${wc.getURL()}`,
          );
        break;
      }
      case "goto": {
        const url = renderTemplate(step.url, draft);
        await wc.loadURL(url).catch((error) => {
          if (!/ERR_ABORTED/.test(String(error))) throw error;
        });
        await sleep(1500);
        break;
      }
      case "upload": {
        const resolved = await resolveUploadFiles(draft, step.file);
        if (resolved.error || !resolved.files) {
          if (step.optional) break;
          throw new Error(resolved.error || "没有可上传的文件");
        }
        if (!uploadingReported) {
          uploadingReported = true;
          await progress(
            "uploading",
            `正在上传${step.file === "cover" ? "封面" : step.file === "images" ? "图片" : "视频"}到${plugin.name}…`,
          );
        }
        const uploaded = await uploadFiles(
          wc,
          {
            selector: step.selector,
            nearText: step.nearText,
            accept: step.accept ?? (step.file === "cover" || step.file === "images" ? "image" : "video"),
          },
          resolved.files,
          step.timeout ?? uploadTimeout,
          log,
        );
        if (!uploaded) {
          if (step.optional) break;
          throw new Error(
            `未找到文件上传控件（selector=${step.selector ?? ""}${step.nearText ? " nearText=" + step.nearText : ""}）`,
          );
        }
        await sleep(1000);
        break;
      }
      case "fill": {
        const value = renderTemplate(step.text, draft);
        const timeout = step.timeout ?? defaultTimeout;
        const matched = await pollUntil(timeout, 600, async () => {
          const result = await fillFieldInFrames(wc, step, value);
          return result.found ? result : undefined;
        });
        if (!matched) {
          if (step.optional) break;
          throw new Error(
            `未找到输入框（selector=${step.selector ?? ""}${step.placeholder ? " placeholder=" + step.placeholder : ""}${step.label ? " label=" + step.label : ""}）`,
          );
        }
        if (step.verify !== false) {
          const clean = (text: string) =>
            text.replace(/[\u200b\ufeff]/g, "").trim();
          if (clean(matched.actual) !== clean(value))
            throw new Error(
              `输入未生效：期望「${value}」，实际「${matched.actual.slice(0, 60)}」`,
            );
        }
        break;
      }
      case "click": {
        const timeout = step.timeout ?? defaultTimeout;
        const clicked = await pollUntil(timeout, 500, async () => {
          const result = await clickTarget(wc, step);
          return result.clicked ? result : undefined;
        });
        if (!clicked) {
          if (step.optional) break;
          throw new Error(`未找到可点击元素：${step.selector ?? step.text ?? ""}`);
        }
        await log(
          `plugin-click ${plugin.id} label=${String(clicked.label ?? "").slice(0, 40)}`,
        );
        await sleep(step.waitAfter ?? 800);
        break;
      }
      case "check": {
        const timeout = step.timeout ?? defaultTimeout;
        const checked = await pollUntil(timeout, 500, async () => {
          return (await clickCheckbox(wc, step)) ? true : undefined;
        });
        if (!checked && !step.optional)
          throw new Error(`未找到勾选项：${step.selector ?? step.text ?? ""}`);
        break;
      }
      case "assertText": {
        const text = renderTemplate(step.text, draft);
        const timeout = step.timeout ?? defaultTimeout;
        const found = await pollUntil(timeout, 600, async () => {
          const body = await readFrameTexts(wc);
          return body.includes(text) ? true : undefined;
        });
        if (!found)
          throw new Error(
            `页面未出现预期内容：「${text}」，当前地址：${wc.getURL()}`,
          );
        break;
      }
      case "evaluate": {
        try {
          await wc.executeJavaScript(step.script);
        } catch (error) {
          if (!step.optional) throw error;
        }
        break;
      }
      default: {
        const unknownStep: never = step;
        throw new Error("未知插件步骤：" + JSON.stringify(unknownStep));
      }
    }
  }
  const verify = plugin.publish.verify;
  if (!verify?.url) {
    return {
      status: "manual_required",
      message:
        plugin.name +
        "已执行完插件步骤，但插件未配置 publish.verify.url，无法自动确认发布结果，请到平台后台核对",
    };
  }
  await progress("publishing", `正在${plugin.name}后台确认发布结果…`);
  const verified = await verifyPublishedTitle(
    wc,
    verify,
    plugin,
    draft,
    log,
    timeouts.verify ?? 180000,
  );
  if (verified.ok)
    return {
      status: "success",
      message: `${plugin.name}作品管理已找到目标标题，发布成功：${verified.url}`,
    };
  if (verified.reason === "login")
    return {
      status: "manual_required",
      message: `${plugin.name}作品管理要求重新登录，无法自动确认发布结果；请到账号管理重新登录后核对`,
    };
  return {
    status: "manual_required",
    message: `${plugin.name}已提交发布，但未在作品管理中找到目标标题（${verified.url}）。请到平台后台核对；如未发布可点重新发布`,
  };
}
