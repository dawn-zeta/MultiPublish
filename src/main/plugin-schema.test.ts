import assert from "node:assert/strict";
import test from "node:test";
import {
  PLUGIN_ENGINE_VERSION,
  isValidEngineRange,
  parsePluginManifestV2,
  satisfiesEngineRange,
  type PluginManifestV2,
} from "./plugin-schema.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const baseManifest = (): Loose => ({
  schemaVersion: 2,
  engine: "^2.0.0",
  id: "example-video",
  version: "2026.12.23.1",
  name: "示例视频站",
  color: "#3366ff",
  homeUrl: "https://creator.example.com/",
  publishUrl: "https://creator.example.com/upload",
  author: "tester",
  contentTypes: ["video"],
  capabilities: {
    schedule: true,
    declareOriginal: true,
    cover: true,
    verifyOriginal: false,
  },
  login: {
    hosts: ["creator.example.com"],
    loggedOutPathPattern: "^/(login|signin)(/|$)",
    loginSelectors: ["[class*=login]"],
    loginTextPatterns: ["扫码登录"],
    nameSelectors: [".nickname"],
  },
  publish: {
    timeouts: {
      pageLoad: 30000,
      default: 15000,
      upload: 90000,
      verify: 120000,
    },
    gates: [
      {
        id: "sms-verify",
        detect: {
          exists: {
            selector: "iframe[src*='verify-sms']",
            visible: true,
          },
        },
        message: "请完成短信验证",
        maxWaitMs: 600000,
      },
    ],
    steps: [
      {
        id: "upload-video",
        action: "upload",
        phase: "upload",
        file: "video",
        selector: "input[type=file]",
        timeoutMs: 90000,
      },
      {
        id: "fill-title",
        action: "fill",
        phase: "edit",
        placeholder: "标题",
        value: "{{draft.title}}",
        when: { truthy: "draft.title" },
      },
      {
        id: "fill-desc",
        action: "fill",
        phase: "edit",
        label: "简介",
        target: "textarea",
        value: "{{draft.description}} {{draft.topicsText}}",
        optional: true,
        retry: { times: 1, intervalMs: 500 },
      },
      {
        id: "cover",
        action: "upload",
        phase: "options",
        file: "cover",
        nearText: "封面",
        accept: "image",
        strategy: "drop",
        when: {
          all: [
            { truthy: "draft.coverPath" },
            { eq: ["draft.type", "video"] },
          ],
        },
        saveAs: "coverUploaded",
        optional: true,
      },
      {
        id: "original",
        action: "check",
        phase: "options",
        text: "声明原创",
        when: { truthy: "draft.declareOriginal" },
        optional: true,
      },
      {
        id: "schedule",
        action: "setDateTime",
        phase: "options",
        label: "定时发布",
        value: "{{draft.scheduledAt}}",
        when: { truthy: "draft.scheduledAt" },
      },
      {
        id: "submit",
        action: "click",
        phase: "submit",
        selector: "button.publish",
        waitAfterMs: 1500,
      },
      {
        id: "wait-published",
        action: "waitForResponse",
        phase: "verify",
        urlPattern: "/publish/submit",
        method: "post",
        status: [200, 201],
        bodyIncludes: "ok",
        timeoutMs: 20000,
        saveAs: "submitResp",
      },
      {
        id: "assert-success",
        action: "assertText",
        phase: "verify",
        text: "发布成功",
        timeoutMs: 10000,
        optional: true,
      },
    ],
    verify: {
      url: "https://creator.example.com/manage",
      matchUrl: "^https://creator\\.example\\.com/manage",
      titleTrimLength: 30,
      intervalMs: 5000,
      timeoutMs: 120000,
      steps: [
        {
          id: "search",
          action: "fill",
          placeholder: "搜索",
          value: "{{draft.title}}",
          optional: true,
        },
        {
          id: "click-search",
          action: "click",
          text: "搜索",
          waitAfterMs: 1000,
          optional: true,
        },
      ],
      expect: {
        all: [
          { text: "{{draft.title}}" },
          {
            any: [
              { url: "/manage/" },
              {
                response: {
                  urlPattern: "/manage/list",
                  method: "GET",
                  bodyIncludes: "{{draft.title}}",
                },
              },
            ],
          },
        ],
      },
    },
  },
});

const submitStep = (): Loose => ({
  action: "click",
  phase: "submit",
  text: "发布",
});

const parseOk = (raw: unknown): PluginManifestV2 => {
  const result = parsePluginManifestV2(raw);
  if (!result.ok) assert.fail(`期望校验通过：${result.error}`);
  return result.plugin;
};

const expectFail = (raw: unknown, pattern: RegExp, path?: string): void => {
  const result = parsePluginManifestV2(raw);
  if (result.ok) assert.fail("期望校验失败但通过了");
  assert.match(result.error, pattern);
  if (path !== undefined) assert.equal(result.path, path);
};

const withStep = (step: unknown, extraSteps: unknown[] = []): Loose => {
  const raw = baseManifest();
  raw.publish.steps = [step, ...extraSteps];
  return raw;
};

test("接受完整 v2 清单并归一化默认值与字段", () => {
  const plugin = parseOk(baseManifest());
  assert.equal(plugin.schemaVersion, 2);
  assert.equal(plugin.engine, "^2.0.0");
  assert.equal(plugin.id, "example-video");
  assert.equal(plugin.version, "2026.12.23.1");
  assert.equal(plugin.name, "示例视频站");
  assert.equal(plugin.author, "tester");
  assert.deepEqual(plugin.contentTypes, ["video"]);
  assert.deepEqual(plugin.capabilities, {
    schedule: true,
    declareOriginal: true,
    cover: true,
    verifyOriginal: false,
  });
  assert.deepEqual(plugin.login, baseManifest().login);
  assert.equal(plugin.publish.gates.length, 1);
  assert.deepEqual(plugin.publish.timeouts, {
    pageLoad: 30000,
    default: 15000,
    upload: 90000,
    verify: 120000,
  });
  assert.equal(plugin.publish.steps.length, 9);

  const steps = plugin.publish.steps as Loose[];
  assert.equal(steps[0].action, "upload");
  assert.equal(steps[0].phase, "upload");
  assert.equal(steps[3].strategy, "drop");
  assert.equal(steps[4].optional, true);
  assert.equal(steps[5].action, "setDateTime");
  assert.equal(steps[6].phase, "submit");
  assert.equal(steps[7].method, "POST");
  assert.deepEqual(steps[7].status, [200, 201]);
  assert.equal(steps[7].saveAs, "submitResp");
  assert.equal(steps[2].retry.times, 1);
  assert.equal(steps[2].retry.intervalMs, 500);

  const verify = plugin.publish.verify as Loose;
  assert.equal(verify.url, "https://creator.example.com/manage");
  assert.equal(verify.matchUrl, "^https://creator\\.example\\.com/manage");
  assert.equal(verify.titleTrimLength, 30);
  assert.equal(verify.intervalMs, 5000);
  assert.equal(verify.timeoutMs, 120000);
  assert.equal(verify.steps.length, 2);
  assert.equal(verify.expect.all.length, 2);
});

test("最小 v2 清单补齐 capabilities/login/gates/timeouts 默认值", () => {
  const minimal = {
    schemaVersion: 2,
    engine: "^2.0.0",
    id: "mini-app",
    version: "1.0.0",
    name: "  Mini  ",
    color: "#000000",
    homeUrl: "https://example.com/",
    publishUrl: "https://example.com/publish",
    publish: {
      steps: [{ action: "click", phase: "submit", text: "发布" }],
    },
  };
  const plugin = parseOk(minimal);
  assert.equal(plugin.name, "Mini");
  assert.deepEqual(plugin.contentTypes, ["video"]);
  assert.deepEqual(plugin.capabilities, {
    schedule: false,
    declareOriginal: false,
    cover: false,
    verifyOriginal: false,
  });
  assert.deepEqual(plugin.login, {});
  assert.deepEqual(plugin.publish.gates, []);
  assert.deepEqual(plugin.publish.timeouts, {});
  assert.equal("verify" in plugin.publish, false);
  assert.equal("author" in plugin, false);
  assert.deepEqual(plugin.publish.steps[0], {
    action: "click",
    phase: "submit",
    text: "发布",
  });
});

test("engine 版本范围解析与兼容性判断", () => {
  assert.equal(PLUGIN_ENGINE_VERSION, "2.0.0");
  const validRanges: Array<[string, string, boolean]> = [
    ["^2.0.0", "2.0.0", true],
    ["^2.0.0", "2.9.9", true],
    ["^2.0.0", "3.0.0", false],
    ["^2.1.0", "2.0.0", false],
    ["~2.1.0", "2.1.5", true],
    ["~2.1.0", "2.2.0", false],
    [">=2.0.0 <3.0.0", "2.5.0", true],
    [">=2.0.0 <3.0.0", "3.0.0", false],
    ["2.0.0", "2.0.0", true],
    ["2.0.0", "2.0.1", false],
    ["^1.0.0 || ^2.0.0", "2.0.0", true],
    ["^1.0.0 || ^2.0.0", "3.0.0", false],
    ["*", "9.9.9", true],
    ["~0.2.3", "0.2.9", true],
    ["~0.2.3", "0.3.0", false],
    ["^0.2.3", "0.2.9", true],
    ["^0.2.3", "0.3.0", false],
    ["^0.0.3", "0.0.3", true],
    ["^0.0.3", "0.0.4", false],
  ];
  for (const [range, version, expected] of validRanges) {
    assert.equal(
      satisfiesEngineRange(range, version),
      expected,
      `${range} vs ${version}`,
    );
  }
  for (const range of ["", ">=2", "1.2.3 - 2.0.0", "^2.0.0 ||", "abc", "~2"]) {
    assert.equal(isValidEngineRange(range), false, `应判为非法：${range}`);
    assert.equal(satisfiesEngineRange(range, "2.0.0"), false);
  }
});

test("清单 engine 必填、范围合法且与当前内核兼容", () => {
  const missing = baseManifest();
  delete missing.engine;
  expectFail(missing, /engine 必须是非空字符串/, "engine");

  expectFail(
    { ...baseManifest(), engine: ">=2" },
    /engine 必须是合法的版本范围/,
    "engine",
  );
  expectFail(
    { ...baseManifest(), engine: "^3.0.0" },
    /engine 不兼容：插件要求 \^3\.0\.0，当前内核 2\.0\.0/,
    "engine",
  );
  const incompatible = parsePluginManifestV2(baseManifest(), {
    currentEngineVersion: "1.9.0",
  });
  assert.equal(incompatible.ok, false);
  if (!incompatible.ok) {
    assert.match(incompatible.error, /当前内核 1\.9\.0/);
    assert.equal(incompatible.path, "engine");
  }
  assert.equal(
    parsePluginManifestV2(baseManifest(), { currentEngineVersion: "2.1.3" }).ok,
    true,
  );
  const range = {
    ...baseManifest(),
    engine: ">=2.0.0 <3.0.0 || ^3.0.0",
  };
  assert.equal(parseOk(range).engine, ">=2.0.0 <3.0.0 || ^3.0.0");
});

test("顶层字段严格校验并拒绝旧字段与未知字段", () => {
  expectFail(null, /插件清单必须是 JSON 对象/, "");
  expectFail([], /插件清单必须是 JSON 对象/, "");
  const noVersion = baseManifest();
  delete noVersion.schemaVersion;
  expectFail(noVersion, /schemaVersion 缺少该字段/, "schemaVersion");
  expectFail(
    { ...baseManifest(), schemaVersion: 1 },
    /schemaVersion 仅支持 2/,
    "schemaVersion",
  );
  expectFail(
    { ...baseManifest(), extra: 1 },
    /插件清单含有未知字段：extra/,
    "",
  );
  expectFail(
    { ...baseManifest(), declareOriginal: true },
    /插件清单含有未知字段：declareOriginal/,
    "",
  );
  expectFail(
    { ...baseManifest(), keywords: { titleHints: ["标题"] } },
    /插件清单含有未知字段：keywords/,
    "",
  );
  const cases: Array<[Record<string, unknown>, RegExp, string]> = [
    [{ id: "A-bad" }, /id 必须是小写字母开头/, "id"],
    [{ id: "x" }, /id 必须是小写字母开头/, "id"],
    [{ id: "a".repeat(41) }, /id 必须是小写字母开头/, "id"],
    [{ version: "" }, /version 必须是/, "version"],
    [{ version: "v1.0!" }, /version 必须是/, "version"],
    [{ name: "" }, /name 必须是/, "name"],
    [{ name: "x".repeat(31) }, /name 必须是/, "name"],
    [{ color: "red" }, /color 必须是/, "color"],
    [{ homeUrl: "ftp://example.com" }, /homeUrl 必须是以/, "homeUrl"],
    [{ homeUrl: "not a url" }, /homeUrl 必须是以/, "homeUrl"],
    [{ publishUrl: "file:///x" }, /publishUrl 必须是以/, "publishUrl"],
    [{ author: "" }, /author 必须是/, "author"],
    [{ author: "x".repeat(61) }, /author 必须是/, "author"],
    [{ contentTypes: "video" }, /contentTypes 必须是数组/, "contentTypes"],
    [{ contentTypes: [] }, /contentTypes 至少包含一种/, "contentTypes"],
    [
      { contentTypes: ["video", "audio"] },
      /contentTypes\[1\] 只能是/,
      "contentTypes[1]",
    ],
    [{ capabilities: "x" }, /capabilities 必须是对象/, "capabilities"],
    [
      { capabilities: { schedule: "yes" } },
      /capabilities\.schedule 必须是布尔值/,
      "capabilities.schedule",
    ],
    [
      { capabilities: { foo: true } },
      /capabilities 含有未知字段：foo/,
      "capabilities",
    ],
  ];
  for (const [patch, pattern, path] of cases) {
    expectFail({ ...baseManifest(), ...patch }, pattern, path);
  }
});

test("内置平台 v2 允许空 steps 与 keywords，自定义平台仍保持严格校验", () => {
  const builtin = {
    ...baseManifest(),
    id: "douyin",
    publish: { ...baseManifest().publish, steps: [] },
    keywords: { publishButtons: ["发布", "立即发布"] },
  };
  const parsed = parsePluginManifestV2(builtin);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.plugin.publish.steps, []);
    assert.deepEqual(parsed.plugin.keywords, {
      publishButtons: ["发布", "立即发布"],
    });
  }
  const withoutKeywords: Loose = { ...builtin };
  delete withoutKeywords.keywords;
  const noKeywords = parsePluginManifestV2(withoutKeywords);
  assert.equal(noKeywords.ok, true);
  if (noKeywords.ok) assert.equal(noKeywords.plugin.keywords, undefined);

  expectFail(
    { ...builtin, keywords: { unknownGroup: ["x"] } },
    /keywords 含有 douyin 不支持的匹配分组：unknownGroup/,
    "",
  );
  expectFail(
    { ...builtin, keywords: { publishButtons: [] } },
    /keywords\.publishButtons 必须是非空字符串数组/,
    "",
  );
  expectFail(
    {
      ...baseManifest(),
      publish: { ...baseManifest().publish, steps: [] },
    },
    /publish\.steps 必须是非空数组/,
    "publish.steps",
  );
  expectFail(
    { ...withoutKeywords, id: "x" },
    /id 必须是小写字母开头/,
    "id",
  );
});

test("contentTypes 去重且保留声明顺序", () => {
  const raw = baseManifest();
  raw.contentTypes = ["image_text", "video", "image_text"];
  assert.deepEqual(parseOk(raw).contentTypes, ["image_text", "video"]);
});

test("login 结构与正则严格校验", () => {
  const noLogin = baseManifest();
  delete noLogin.login;
  assert.deepEqual(parseOk(noLogin).login, {});

  const cases: Array<[unknown, RegExp, string]> = [
    ["x", /login 必须是对象/, "login"],
    [{ foo: true }, /login 含有未知字段：foo/, "login"],
    [{ hosts: "x" }, /login\.hosts 必须是字符串数组/, "login.hosts"],
    [
      { hosts: [1] },
      /login\.hosts\[0\] 必须是非空字符串/,
      "login.hosts[0]",
    ],
    [
      { loginSelectors: [""] },
      /login\.loginSelectors\[0\] 必须是非空字符串/,
      "login.loginSelectors[0]",
    ],
    [
      { loggedOutPathPattern: "[" },
      /login\.loggedOutPathPattern 不是合法的正则表达式/,
      "login.loggedOutPathPattern",
    ],
    [
      { loggedOutPathPattern: "" },
      /login\.loggedOutPathPattern 必须是非空字符串/,
      "login.loggedOutPathPattern",
    ],
    [
      { loginTextPatterns: ["["] },
      /login\.loginTextPatterns\[0\] 不是合法的正则表达式/,
      "login.loginTextPatterns[0]",
    ],
    [
      { loginTextPatterns: [""] },
      /login\.loginTextPatterns\[0\] 必须是非空字符串/,
      "login.loginTextPatterns[0]",
    ],
  ];
  for (const [login, pattern, path] of cases) {
    expectFail({ ...baseManifest(), login }, pattern, path);
  }
  assert.equal(parseOk({ ...baseManifest(), login: { hosts: [] } }).login.hosts?.length, 0);
});

test("publish 结构、步骤与超时严格校验", () => {
  const noPublish = baseManifest();
  delete noPublish.publish;
  expectFail(noPublish, /publish 必须是对象/, "publish");

  const structural: Array<[unknown, RegExp, string]> = [
    [null, /publish 必须是对象/, "publish"],
    [{ foo: 1 }, /publish 含有未知字段：foo/, "publish"],
    [{}, /publish\.steps 缺少该字段/, "publish.steps"],
    [{ steps: "x" }, /publish\.steps 必须是数组/, "publish.steps"],
    [{ steps: [] }, /publish\.steps 必须是非空数组/, "publish.steps"],
    [
      { steps: [submitStep()], gates: "x" },
      /publish\.gates 必须是数组/,
      "publish.gates",
    ],
    [
      { steps: [submitStep()], timeouts: "x" },
      /publish\.timeouts 必须是对象/,
      "publish.timeouts",
    ],
    [
      { steps: [submitStep()], timeouts: { foo: 1 } },
      /publish\.timeouts 含有未知字段：foo/,
      "publish.timeouts",
    ],
    [
      { steps: [submitStep()], timeouts: { default: 0 } },
      /publish\.timeouts\.default 必须是正数/,
      "publish.timeouts.default",
    ],
    [
      { steps: [submitStep()], timeouts: { upload: -1 } },
      /publish\.timeouts\.upload 必须是正数/,
      "publish.timeouts.upload",
    ],
  ];
  for (const [publish, pattern, path] of structural) {
    expectFail({ ...baseManifest(), publish }, pattern, path);
  }
});

test("全部动作原语在合法输入下通过校验", () => {
  const validSteps: Array<Record<string, unknown>> = [
    { action: "waitFor", selector: "div.ready" },
    { action: "waitFor", text: "上传完成", exact: true },
    { action: "wait", ms: 0 },
    { action: "waitUrl", pattern: "/manage/" },
    {
      action: "waitForResponse",
      urlPattern: "/api/upload",
      method: "GET",
      status: 200,
      bodyIncludes: "ok",
    },
    { action: "goto", url: "https://creator.example.com/other" },
    {
      action: "upload",
      file: "images",
      selector: "input[type=file]",
      strategy: "input",
    },
    {
      action: "fill",
      selector: "input[name=title]",
      target: "input",
      value: "",
      verify: false,
    },
    {
      action: "click",
      selector: "button",
      within: ".toolbar",
      exact: true,
      waitAfterMs: 100,
    },
    { action: "check", selector: "input[type=checkbox]" },
    { action: "press", key: "Enter", selector: "input" },
    { action: "hover", text: "更多", within: ".menu", exact: true },
    { action: "scroll", direction: "bottom" },
    { action: "scroll", selector: ".footer", amount: 100 },
    { action: "assertText", text: "成功" },
    {
      action: "setDateTime",
      selector: "input[name=time]",
      value: "{{draft.scheduledAt}}",
    },
    { action: "evaluate", script: "window.scrollTo(0, 0)" },
  ];
  for (const step of validSteps) {
    const plugin = parseOk(withStep(step, [submitStep()]));
    assert.equal(plugin.publish.steps.length, 2);
    assert.deepEqual(plugin.publish.steps[0], step);
  }

  const commonStep = {
    id: "wait-step",
    action: "wait",
    ms: 10,
    phase: "edit",
    when: { truthy: "draft.title" },
    optional: true,
    timeoutMs: 1000,
    retry: { times: 2, intervalMs: 100 },
    saveAs: "flag",
  };
  assert.deepEqual(
    parseOk(withStep(commonStep, [submitStep()])).publish.steps[0],
    commonStep,
  );
});

test("动作步骤非法输入给出带路径的明确报错", () => {
  const cases: Array<[unknown, RegExp]> = [
    ["x", /publish\.steps\[0\] 必须是对象/],
    [{}, /缺少 action 字段/],
    [{ action: 1 }, /action 必须是非空字符串/],
    [{ action: "bogus" }, /不支持的 action：bogus/],
    [{ action: "waitFor", selector: "x", extra: 1 }, /含有未知字段：extra/],
    [{ action: "waitFor" }, /需要 selector 或 text/],
    [{ action: "waitFor", selector: "" }, /selector 必须是非空字符串/],
    [{ action: "waitFor", text: "" }, /text 必须是非空字符串/],
    [{ action: "waitFor", selector: "x", exact: "yes" }, /exact 必须是布尔值/],
    [{ action: "wait", ms: -1 }, /需要非负数字 ms/],
    [{ action: "wait" }, /需要非负数字 ms/],
    [{ action: "waitUrl" }, /需要正则字符串 pattern/],
    [{ action: "waitUrl", pattern: "[" }, /不是合法的正则表达式/],
    [
      { action: "waitForResponse" },
      /需要正则字符串 urlPattern/,
    ],
    [
      { action: "waitForResponse", urlPattern: "[" },
      /不是合法的正则表达式/,
    ],
    [
      { action: "waitForResponse", urlPattern: "/x", method: "TRACE" },
      /只能是 GET \/ POST/,
    ],
    [
      { action: "waitForResponse", urlPattern: "/x", status: 99 },
      /100~599/,
    ],
    [
      { action: "waitForResponse", urlPattern: "/x", status: [] },
      /100~599/,
    ],
    [
      { action: "waitForResponse", urlPattern: "/x", status: 200.5 },
      /100~599/,
    ],
    [
      { action: "waitForResponse", urlPattern: "/x", bodyIncludes: 1 },
      /bodyIncludes 必须是非空字符串/,
    ],
    [{ action: "goto", url: "file:///c:/x" }, /必须是以 http/],
    [{ action: "goto" }, /url 必须是非空字符串/],
    [{ action: "upload", file: "audio" }, /file 只能是/],
    [{ action: "upload", file: "video", accept: "pdf" }, /accept 只能是/],
    [
      { action: "upload", file: "video", strategy: "paste" },
      /strategy 只能是/,
    ],
    [{ action: "fill", value: "x" }, /需要 selector、placeholder 或 label/],
    [{ action: "fill", selector: "input" }, /需要字符串 value/],
    [
      { action: "fill", selector: "input", text: "x" },
      /含有未知字段：text/,
    ],
    [
      { action: "fill", selector: "input", value: 1 },
      /需要字符串 value/,
    ],
    [
      { action: "fill", selector: "input", value: "x", target: "div" },
      /target 只能是/,
    ],
    [{ action: "fill", selector: "input", value: "x", verify: "no" }, /verify 必须是布尔值/],
    [{ action: "click" }, /需要 selector 或 text/],
    [{ action: "click", selector: "x", waitAfterMs: 0 }, /waitAfterMs 必须是正数/],
    [{ action: "check" }, /需要 selector 或 text/],
    [{ action: "press" }, /需要非空字符串 key/],
    [{ action: "hover" }, /需要 selector 或 text/],
    [{ action: "scroll" }, /需要 selector、text 或 direction/],
    [
      { action: "scroll", direction: "left" },
      /direction 只能是 up \/ down \/ top \/ bottom/,
    ],
    [
      { action: "scroll", direction: "down", amount: -1 },
      /amount 必须是正数/,
    ],
    [{ action: "assertText" }, /需要 text/],
    [{ action: "assertText", text: "" }, /需要 text/],
    [
      { action: "setDateTime", value: "x" },
      /需要 selector、placeholder 或 label/,
    ],
    [
      { action: "setDateTime", selector: "input", value: "" },
      /需要非空字符串 value/,
    ],
    [{ action: "evaluate" }, /需要非空字符串 script/],
    [{ action: "wait", ms: 1, id: "Bad" }, /id 必须是小写字母/],
    [{ action: "wait", ms: 1, phase: "launch" }, /phase 只能是/],
    [{ action: "wait", ms: 1, optional: "yes" }, /optional 必须是布尔值/],
    [{ action: "wait", ms: 1, timeoutMs: 0 }, /timeoutMs 必须是正数/],
    [{ action: "wait", ms: 1, saveAs: "1bad" }, /saveAs 必须是/],
    [
      { action: "wait", ms: 1, retry: { times: 0 } },
      /retry\.times 必须是 1~5/,
    ],
    [
      { action: "wait", ms: 1, retry: { times: 6 } },
      /retry\.times 必须是 1~5/,
    ],
    [
      { action: "wait", ms: 1, retry: { times: 1.5 } },
      /retry\.times 必须是 1~5/,
    ],
    [
      { action: "wait", ms: 1, retry: { times: 1, extra: 1 } },
      /retry 含有未知字段：extra/,
    ],
    [
      { action: "wait", ms: 1, retry: { times: 1, intervalMs: 0 } },
      /retry\.intervalMs 必须是正数/,
    ],
  ];
  for (const [step, pattern] of cases) {
    expectFail(withStep(step, [submitStep()]), pattern);
  }
});

test("submit 阶段安全约束、步骤 id 唯一且必须存在 submit 步骤", () => {
  expectFail(
    withStep({ ...submitStep(), retry: { times: 1 } }),
    /submit 阶段步骤不允许自动重试/,
    "publish.steps[0].retry",
  );
  expectFail(
    withStep({ ...submitStep(), optional: true }),
    /submit 阶段步骤不能设为 optional/,
    "publish.steps[0].optional",
  );
  expectFail(
    withStep({ action: "waitFor", selector: "x" }),
    /至少需要一个 phase 为 submit 的步骤/,
    "publish.steps",
  );
  expectFail(
    withStep({ id: "dup", action: "wait", ms: 1 }, [
      { id: "dup", ...submitStep() },
    ]),
    /重复：dup/,
    "publish.steps[1].id",
  );
});

test("条件表达式合法形式通过校验", () => {
  const validConditions: Array<Record<string, unknown>> = [
    {
      all: [
        { truthy: "draft.title" },
        { eq: ["draft.type", "video"] },
        { ne: ["draft.type", "image_text"] },
      ],
    },
    {
      any: [
        { not: { truthy: "vars.flag" } },
        { exists: { selector: "iframe", visible: false } },
        { exists: { text: "上传完成" } },
      ],
    },
    { truthy: "draft.coverPath" },
    { truthy: "vars.userId" },
    { truthy: "vars.meta.flag" },
    { eq: ["vars.userId", 123] },
    { ne: ["draft.declareOriginal", true] },
    { eq: ["vars.meta.value", null] },
    { text: { includes: "已验证" } },
    { text: { excludes: "错误", includes: "完成" } },
    { url: { matches: "/manage/(video|note)" } },
  ];
  for (const condition of validConditions) {
    const raw = baseManifest();
    raw.publish.steps[1].when = condition;
    const plugin = parseOk(raw);
    assert.deepEqual(
      (plugin.publish.steps[1] as Loose).when,
      condition,
    );
  }
});

test("条件表达式非法输入按路径报错", () => {
  const cases: Array<[unknown, RegExp, string?]> = [
    [null, /when 必须是条件对象/],
    [[], /when 必须是条件对象/],
    [{}, /条件对象必须且只能包含一个操作符/],
    [{ foo: 1 }, /不支持的条件操作符：foo/],
    [{ all: [] }, /all 必须是非空条件数组/, "publish.steps[1].when.all"],
    [{ any: "x" }, /any 必须是非空条件数组/],
    [
      { all: [{ truthy: "draft.title" }], extra: 1 },
      /必须且只能包含一个操作符/,
    ],
    [
      { all: [{ truthy: "draft.title" }], any: [] },
      /必须且只能包含一个操作符/,
    ],
    [{ any: [{}] }, /any\[0\] 条件对象必须且只能包含一个操作符/],
    [{ not: null }, /not 必须是条件对象/],
    [{ truthy: "" }, /truthy 必须引用 draft\.\* 或 vars\.\* 变量/],
    [{ truthy: true }, /truthy 必须引用 draft\.\* 或 vars\.\* 变量/],
    [{ truthy: "title" }, /truthy 必须引用 draft\.\* 或 vars\.\* 变量/],
    [
      { truthy: "draft.unknown" },
      /truthy 不支持的上下文变量：draft\.unknown/,
    ],
    [
      { eq: ["draft.type"] },
      /eq 必须是 \[变量路径, 字面量\] 两元数组/,
    ],
    [
      { eq: ["draft.type", "video", "x"] },
      /eq 必须是 \[变量路径, 字面量\] 两元数组/,
    ],
    [
      { eq: ["draft.type", {}] },
      /eq\[1\] 必须是字符串、有限数字、布尔值或 null/,
    ],
    [
      { eq: ["draft.type", Number.NaN] },
      /eq\[1\] 必须是字符串、有限数字、布尔值或 null/,
    ],
    [
      { eq: ["draft.unknown", 1] },
      /eq\[0\] 不支持的上下文变量：draft\.unknown/,
    ],
    [{ eq: ["vars.1bad", 1] }, /eq\[0\] vars 变量路径格式不正确/],
    [{ eq: [1, "video"] }, /eq\[0\] 必须引用 draft\.\* 或 vars\.\* 变量/],
    [{ exists: {} }, /需要 selector 或 text/],
    [{ exists: { selector: 1 } }, /exists\.selector 必须是非空字符串/],
    [
      { exists: { selector: "x", visible: "yes" } },
      /exists\.visible 必须是布尔值/,
    ],
    [
      { exists: { selector: "x", extra: true } },
      /exists 含有未知字段：extra/,
    ],
    [{ text: {} }, /需要 includes 或 excludes/],
    [{ text: { includes: "" } }, /includes 必须是非空字符串/],
    [
      { text: { includes: "a", extra: 1 } },
      /text 含有未知字段：extra/,
    ],
    [{ url: { matches: "[" } }, /不是合法的正则表达式/],
    [{ url: { matches: 1 } }, /matches 必须是非空字符串/],
    [{ url: { matches: "x", extra: 1 } }, /url 含有未知字段：extra/],
  ];
  for (const [condition, pattern, path] of cases) {
    const raw = baseManifest();
    raw.publish.steps[1].when = condition;
    expectFail(raw, pattern, path);
  }

  let nested: Record<string, unknown> = { truthy: "draft.title" };
  for (let i = 0; i < 9; i++) nested = { not: nested };
  const raw = baseManifest();
  raw.publish.steps[1].when = nested;
  expectFail(raw, /条件嵌套过深/);
});

test("gates 校验 id 唯一、探测条件与等待上限", () => {
  const noGates = baseManifest();
  delete noGates.publish.gates;
  assert.deepEqual(parseOk(noGates).publish.gates, []);

  const emptyGates = baseManifest();
  emptyGates.publish.gates = [];
  assert.deepEqual(parseOk(emptyGates).publish.gates, []);

  const gate = (): Loose => ({
    id: "sms-verify",
    detect: { exists: { selector: "iframe[src*='verify-sms']" } },
    message: "请验证",
    maxWaitMs: 600000,
  });
  const invalid = (mutate: (value: Loose) => void, pattern: RegExp, path: string) => {
    const raw = baseManifest();
    const value = gate();
    const result = mutate(value) as unknown;
    raw.publish.gates = [result === undefined ? value : result];
    expectFail(raw, pattern, path);
  };
  invalid(() => "x", /publish\.gates\[0\] 必须是对象/, "publish.gates[0]");
  invalid((value) => {
    value.extra = 1;
  }, /含有未知字段：extra/, "publish.gates[0]");
  invalid((value) => {
    value.id = "Bad";
  }, /id 必须是小写字母/, "publish.gates[0].id");
  invalid((value) => {
    delete value.id;
  }, /id 必须是小写字母/, "publish.gates[0].id");
  invalid((value) => {
    delete value.detect;
  }, /detect 必须是条件对象/, "publish.gates[0].detect");
  invalid((value) => {
    value.detect = { truthy: "draft.unknown" };
  }, /truthy 不支持的上下文变量/, "publish.gates[0].detect.truthy");
  invalid((value) => {
    value.message = "";
  }, /message 必须是非空字符串/, "publish.gates[0].message");
  invalid((value) => {
    value.message = "x".repeat(501);
  }, /message 长度不能超过 500/, "publish.gates[0].message");
  for (const maxWaitMs of [0, -1, 1.5, "600"]) {
    invalid((value) => {
      value.maxWaitMs = maxWaitMs;
    }, /maxWaitMs 必须是正整数/, "publish.gates[0].maxWaitMs");
  }

  const duplication = baseManifest();
  duplication.publish.gates = [gate(), gate()];
  expectFail(
    duplication,
    /重复：sms-verify/,
    "publish.gates[1].id",
  );

  const badList = baseManifest();
  badList.publish.gates = [null];
  expectFail(badList, /publish\.gates\[0\] 必须是对象/, "publish.gates[0]");
});

test("verify 支持仅 url、搜索框简写与自定义配方", () => {
  const urlOnly = baseManifest();
  urlOnly.publish.verify = { url: "https://creator.example.com/manage" };
  const onlyUrl = parseOk(urlOnly).publish.verify as Loose;
  assert.deepEqual(onlyUrl, { url: "https://creator.example.com/manage" });

  const shorthand = baseManifest();
  shorthand.publish.verify = {
    url: "https://creator.example.com/manage",
    inputSelector: "input[placeholder*=搜索]",
    inputPlaceholder: "搜索作品",
    buttonSelector: "button.search",
    buttonText: "搜索",
    titleTrimLength: 30,
    intervalMs: 3000,
    timeoutMs: 60000,
  };
  assert.deepEqual(parseOk(shorthand).publish.verify, shorthand.publish.verify);

  const expectVariants: unknown[] = [
    { text: "{{draft.title}}" },
    { url: "/manage/" },
    {
      response: {
        urlPattern: "/manage/list",
        method: "post",
        bodyIncludes: "标题",
        bodyMatches: "\"title\"",
      },
    },
    {
      all: [
        { any: [{ text: "标题" }, { url: "/manage/" }] },
        { response: { urlPattern: "/list", bodyIncludes: "ok" } },
      ],
    },
  ];
  for (const expect of expectVariants) {
    const raw = baseManifest();
    raw.publish.verify = { url: "https://creator.example.com/manage", expect };
    const verify = parseOk(raw).publish.verify as Loose;
    assert.ok(verify.expect);
    if (
      typeof expect === "object" &&
      expect !== null &&
      "response" in expect
    ) {
      assert.equal(verify.expect.response.method, "POST");
    }
  }
});

test("verify 非法输入按路径报错", () => {
  const cases: Array<[unknown, RegExp, string?]> = [
    ["x", /publish\.verify 必须是对象/, "publish.verify"],
    [{}, /publish\.verify\.url 必须是非空字符串/, "publish.verify.url"],
    [
      { url: "ftp://example.com" },
      /publish\.verify\.url 必须是以 http/,
      "publish.verify.url",
    ],
    [
      { url: "https://creator.example.com/manage", unknown: 1 },
      /publish\.verify 含有未知字段：unknown/,
      "publish.verify",
    ],
    [
      { url: "https://creator.example.com/manage", matchUrl: "[" },
      /publish\.verify\.matchUrl 不是合法的正则表达式/,
      "publish.verify.matchUrl",
    ],
    [
      { url: "https://creator.example.com/manage", steps: [] },
      /publish\.verify\.steps 必须是非空数组/,
      "publish.verify.steps",
    ],
    [
      { url: "https://creator.example.com/manage", steps: "x" },
      /publish\.verify\.steps 必须是数组/,
      "publish.verify.steps",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        steps: [{ action: "wait", ms: 1, phase: "edit" }],
      },
      /publish\.verify\.steps\[0\]\.phase verify 步骤不支持 phase/,
      "publish.verify.steps[0].phase",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        steps: [
          { id: "dup", action: "wait", ms: 1 },
          { id: "dup", action: "wait", ms: 2 },
        ],
      },
      /重复：dup/,
      "publish.verify.steps[1].id",
    ],
    [
      { url: "https://creator.example.com/manage", expect: {} },
      /publish\.verify\.expect 必须且只能包含一个字段/,
      "publish.verify.expect",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { text: "a", url: "b" },
      },
      /publish\.verify\.expect 必须且只能包含一个字段/,
      "publish.verify.expect",
    ],
    [
      { url: "https://creator.example.com/manage", expect: { text: "" } },
      /publish\.verify\.expect\.text 必须是非空字符串/,
      "publish.verify.expect.text",
    ],
    [
      { url: "https://creator.example.com/manage", expect: { text: 1 } },
      /publish\.verify\.expect\.text 必须是非空字符串/,
      "publish.verify.expect.text",
    ],
    [
      { url: "https://creator.example.com/manage", expect: { url: "[" } },
      /publish\.verify\.expect\.url 不是合法的正则表达式/,
      "publish.verify.expect.url",
    ],
    [
      { url: "https://creator.example.com/manage", expect: { all: [] } },
      /publish\.verify\.expect\.all 必须是非空数组/,
      "publish.verify.expect.all",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { any: [{ text: "" }] },
      },
      /publish\.verify\.expect\.any\[0\]\.text 必须是非空字符串/,
      "publish.verify.expect.any[0].text",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { unknown: "x" },
      },
      /publish\.verify\.expect 不支持的验真期望字段：unknown/,
      "publish.verify.expect",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { response: "x" },
      },
      /publish\.verify\.expect\.response 必须是对象/,
      "publish.verify.expect.response",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { response: { urlPattern: "[" , bodyIncludes: "x" } },
      },
      /publish\.verify\.expect\.response\.urlPattern 不是合法的正则表达式/,
      "publish.verify.expect.response.urlPattern",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { response: { urlPattern: "/x" } },
      },
      /需要 bodyIncludes 或 bodyMatches 之一/,
      "publish.verify.expect.response",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: {
          response: { urlPattern: "/x", bodyIncludes: "ok", method: "TRACE" },
        },
      },
      /只能是 GET \/ POST/,
      "publish.verify.expect.response.method",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: { response: { urlPattern: "/x", bodyMatches: "[" } },
      },
      /publish\.verify\.expect\.response\.bodyMatches 不是合法的正则表达式/,
      "publish.verify.expect.response.bodyMatches",
    ],
    [
      {
        url: "https://creator.example.com/manage",
        expect: {
          response: { urlPattern: "/x", bodyIncludes: "ok", extra: 1 },
        },
      },
      /含有未知字段：extra/,
      "publish.verify.expect.response",
    ],
    [
      { url: "https://creator.example.com/manage", titleTrimLength: 0 },
      /titleTrimLength 必须是正整数/,
      "publish.verify.titleTrimLength",
    ],
    [
      { url: "https://creator.example.com/manage", titleTrimLength: 1.5 },
      /titleTrimLength 必须是正整数/,
      "publish.verify.titleTrimLength",
    ],
    [
      { url: "https://creator.example.com/manage", intervalMs: 0 },
      /intervalMs 必须是正数/,
      "publish.verify.intervalMs",
    ],
    [
      { url: "https://creator.example.com/manage", timeoutMs: -1 },
      /timeoutMs 必须是正数/,
      "publish.verify.timeoutMs",
    ],
    [
      { url: "https://creator.example.com/manage", inputSelector: "" },
      /inputSelector 必须是非空字符串/,
      "publish.verify.inputSelector",
    ],
  ];
  for (const [verify, pattern, path] of cases) {
    const raw = baseManifest();
    raw.publish.verify = verify;
    expectFail(raw, pattern, path);
  }
});
