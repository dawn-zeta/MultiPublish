import assert from "node:assert/strict";
import test from "node:test";
import { builtinPlatforms } from "../shared/platforms.ts";
import { getDefaultKeywords } from "../shared/keywords.ts";
import {
  describePageVersionBuild,
  describePageVersionChange,
  PAGE_VERSION_SPECS,
  pageVersionKey,
  type PageVersionControlResult,
  type PageVersionObservation,
  type PageVersionSpec,
} from "../shared/page-versions.ts";
import {
  buildDomProbeScript,
  buildPageVersionReport,
  createUnavailableObservation,
  decideControls,
  evaluateControls,
  evaluatePageDom,
  evaluatePageHtml,
  extractMarkerValues,
  extractPageTitle,
  missingControlLabels,
  resolveControls,
} from "./page-version-check.ts";
import type { DomProbeResult } from "./page-version-check.ts";

const CHECKED_AT = "2026-12-23T08:00:00.000Z";

const fixtures: Record<string, string> = {
  "douyin:publish": `<!doctype html><html><head><title>抖音创作者中心</title></head><body><script>window.BUILD_VERSION="1.0.0.5166";</script></body></html>`,
  "douyin:manage":
    '<!doctype html><html><head><title>抖音创作者中心</title></head><body><script>window.BUILD_VERSION="1.0.0.5166";</script></body></html>',
  "kuaishou:publish": `<!doctype html><html><head><title>快手创作者服务平台</title><meta name="buildId" content="112584381"></head><body></body></html>`,
  "kuaishou:manage": `<!doctype html><html><head><title>快手创作者服务平台</title><meta name="buildId" content="112584381"></head><body></body></html>`,
  "xiaohongshu:publish": `<!doctype html><html><head><title>小红书创作服务平台</title><script src="https://fe-static.xhscdn.com/formula-static/xhs-pc-web/bundler-runtime.55ce7d1b.js"></script></head><body></body></html>`,
  "xiaohongshu:manage": `<!doctype html><html><head><title>小红书创作服务平台</title><script src="https://fe-static.xhscdn.com/formula-static/xhs-pc-web/bundler-runtime.55ce7d1b.js"></script></head><body></body></html>`,
  "xiaohongshu:publish-overseas": `<!doctype html><html><head><title>rednote creator</title><script src="https://fe-static.xhscdn.com/formula-static/xhs-pc-web/bundler-runtime.2c9106b4.js"></script></head><body></body></html>`,
  "xiaohongshu:manage-overseas": `<!doctype html><html><head><title>rednote creator</title><script src="https://fe-static.xhscdn.com/formula-static/xhs-pc-web/bundler-runtime.2c9106b4.js"></script></head><body></body></html>`,
  "toutiao:publish": `<!doctype html><html><head><title>头条号</title></head><body><script>window.garfishModuleInfo={"modules":{"app:@mp/xigua":{"consumerList":[],"buildVersion":"1.0.0.4007","version":"0.1.209"}},"shared":[]};</script></body></html>`,
  "toutiao:manage": `<!doctype html><html><head><title>头条号</title></head><body><script>window.garfishModuleInfo={"modules":{"app:@mp/manage":{"consumerList":[],"buildVersion":"1.0.0.575","version":"0.0.1252"}},"shared":[]};</script></body></html>`,
  "weixin:publish": `<!doctype html><html><head><title>视频号助手</title><script src="https://res.wx.qq.com/t/wx_fed/finder/web/static/js/chunk-common.42df990e.js"></script></head><body></body></html>`,
  "weixin:manage": `<!doctype html><html><head><title>视频号助手</title><script src="https://res.wx.qq.com/t/wx_fed/finder/web/static/js/chunk-common.42df990e.js"></script></head><body></body></html>`,
  "bilibili:publish": `<!doctype html><html><head><title>bilibili投稿 - ( ゜- ゜)つロ 乾杯~</title><script src="//s1.hdslb.com/bfs/static/creator-monorepo/videoup/static/js/index.41265807.js"></script></head><body></body></html>`,
  "bilibili:manage": `<!doctype html><html><head><title>哔哩哔哩创作中心</title><script src="//s1.hdslb.com/bfs/seed/jinkela/short/creativecenter-v3.index.52ac013e.js"></script></head><body></body></html>`,
  "qqmedia:publish": `<!doctype html><html><head><title>企鹅号</title><script src="https://mat1.gtimg.com/om/base_main_5de0f2e3.js"></script></head><body></body></html>`,
};

const specByKey = (key: string): PageVersionSpec => {
  const spec = PAGE_VERSION_SPECS.find(
    (item) => pageVersionKey(item.platform, item.page) === key,
  );
  assert.ok(spec, "缺少页面版本定义：" + key);
  return spec;
};

const keywordsOf = (spec: PageVersionSpec) => {
  const table = getDefaultKeywords(spec.platform);
  return (group: string) => table[group] ?? [];
};

/** 造一份"全部元素都命中"的验真结果 */
const allFound = (spec: PageVersionSpec): PageVersionControlResult[] =>
  resolveControls(spec, keywordsOf(spec)).map((control) => ({
    label: control.label,
    required: control.required,
    found: true,
    evidence: "测试命中",
  }));

test("页面验真表覆盖所有内置平台且定义完整", () => {
  const keys = PAGE_VERSION_SPECS.map((spec) =>
    pageVersionKey(spec.platform, spec.page),
  );
  assert.equal(new Set(keys).size, keys.length);
  for (const platform of builtinPlatforms) {
    assert.ok(
      PAGE_VERSION_SPECS.some((spec) => spec.platform === platform.id),
      "平台缺少页面版本定义：" + platform.id,
    );
  }
  for (const spec of PAGE_VERSION_SPECS) {
    const key = pageVersionKey(spec.platform, spec.page);
    assert.ok(spec.platformName && spec.pageName && spec.notes);
    assert.match(spec.url, /^https:\/\//);
    assert.match(spec.alignedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(spec.adapterVersion, /^\d+\.\d+\.\d+$/);
    assert.match(spec.alignedAppVersion, /^\d+\.\d+\.\d+$/);
    assert.ok(spec.markers.length > 0, key);
    for (const marker of spec.markers) {
      assert.ok(marker.label && marker.expected);
      assert.doesNotThrow(() => new RegExp(marker.pattern));
    }
    const resolved = resolveControls(spec, keywordsOf(spec));
    assert.ok(
      resolved.some((control) => control.required),
      "页面缺少必查元素：" + key,
    );
    for (const control of resolved)
      assert.ok(
        control.selectors.length ||
          control.placeholderWords.length ||
          control.textWords.length,
        `元素没有任何定位方式：${key} ${control.label}`,
      );
  }
});

test("关键词分组名都必须能解析到生效词表", () => {
  for (const spec of PAGE_VERSION_SPECS) {
    const table = getDefaultKeywords(spec.platform);
    for (const control of spec.controls) {
      for (const group of [
        ...(control.placeholderGroups ?? []),
        ...(control.textGroups ?? []),
      ])
        assert.ok(
          (table[group] ?? []).length,
          `${pageVersionKey(spec.platform, spec.page)} ${control.label} 引用了无效关键词分组：${group}`,
        );
    }
  }
});

test("探针脚本可执行且带上全部元素定义", () => {
  const spec = specByKey("douyin:publish");
  const script = buildDomProbeScript(
    resolveControls(spec, keywordsOf(spec)),
    getDefaultKeywords("douyin").loginTextWords ?? [],
  );
  assert.doesNotThrow(() => new Function("return " + script));
  for (const control of spec.controls)
    assert.ok(script.includes(JSON.stringify(control.label)), control.label);
});

test("隐藏的上传控件仍算命中，失效定位算未命中", () => {
  const hiddenInput = {
    tagName: "INPUT",
    className: "hide",
    textContent: "",
    matches: (sel: string) => sel === "input[type=file]",
    getAttribute: () => "",
    getBoundingClientRect: () => ({ width: 0, height: 0 }),
  };
  const titleInput = {
    tagName: "INPUT",
    className: "",
    textContent: "",
    matches: () => false,
    getAttribute: (name: string) =>
      name === "placeholder" ? "请输入作品标题" : "",
    getBoundingClientRect: () => ({ width: 320, height: 36 }),
  };
  const script = buildDomProbeScript(
    [
      {
        label: "视频上传入口",
        required: true,
        selectors: ["input[type=file]"],
        placeholderWords: [],
        textWords: [],
      },
      {
        label: "标题输入框",
        required: true,
        selectors: [],
        placeholderWords: ["标题"],
        textWords: [],
      },
      {
        label: "发布提交按钮",
        required: true,
        selectors: [],
        placeholderWords: [],
        textWords: ["发布"],
      },
      {
        label: "已被官方删除的按钮",
        required: true,
        selectors: ["#gone"],
        placeholderWords: ["不存在"],
        textWords: ["不存在"],
      },
    ],
    ["扫码登录"],
  );
  const run = new Function(
    "document",
    "location",
    "return " + script,
  ) as (doc: unknown, loc: unknown) => DomProbeResult;
  const probe = run(
    {
      body: { innerText: "创作中心 发布视频 写标题" },
      title: "抖音创作者中心",
      documentElement: { outerHTML: "<html><body></body></html>" },
      querySelectorAll: () => [hiddenInput, titleInput],
    },
    { href: "https://creator.douyin.com/creator-micro/content/upload" },
  );
  assert.equal(probe.login, false);
  assert.deepEqual(
    probe.controls.map((item) => item.found),
    [true, true, true, false],
  );
  assert.match(probe.controls[0]!.evidence!, /隐藏控件/);
  assert.deepEqual(
    missingControlLabels(
      evaluateControls(
        [
          {
            label: "视频上传入口",
            required: true,
            selectors: ["input[type=file]"],
            placeholderWords: [],
            textWords: [],
          },
          {
            label: "标题输入框",
            required: true,
            selectors: [],
            placeholderWords: ["标题"],
            textWords: [],
          },
          {
            label: "发布提交按钮",
            required: true,
            selectors: [],
            placeholderWords: [],
            textWords: ["发布"],
          },
          {
            label: "已被官方删除的按钮",
            required: true,
            selectors: ["#gone"],
            placeholderWords: ["不存在"],
            textWords: ["不存在"],
          },
        ],
        probe.controls,
      ),
    ),
    ["已被官方删除的按钮"],
  );
});

test("每个页面的取证 HTML 都能提取到基线版号", () => {
  const keys = PAGE_VERSION_SPECS.map((spec) =>
    pageVersionKey(spec.platform, spec.page),
  );
  assert.deepEqual(Object.keys(fixtures).sort(), [...keys].sort());
  for (const spec of PAGE_VERSION_SPECS)
    assert.deepEqual(
      extractMarkerValues(fixtures[pageVersionKey(spec.platform, spec.page)]!, spec.markers).map(
        (marker) => marker.observed,
      ),
      spec.markers.map((marker) => marker.expected),
      pageVersionKey(spec.platform, spec.page),
    );
});

test("元素全部命中时判定一致，官方只发新版号不算改版", () => {
  const spec = specByKey("bilibili:manage");
  const observation = evaluatePageDom(
    spec,
    {
      html: fixtures["bilibili:manage"]!.replace("52ac013e", "0efaec90"),
      pageTitle: "哔哩哔哩创作中心",
      controls: allFound(spec),
      missStreak: 0,
      checkedAt: CHECKED_AT,
    },
    fixtures["bilibili:manage"],
  );
  assert.equal(observation.status, "aligned");
  assert.equal(observation.buildChanged, true);
  assert.equal(observation.missStreak, 0);
  assert.equal(observation.markers[0]?.observed, "0efaec90");
  assert.match(describePageVersionBuild({ key: "bilibili:manage", spec, observation }), /52ac013e → 0efaec90/);
});

test("静态 HTML 抓不到版号时回退渲染后 HTML", () => {
  const spec = specByKey("kuaishou:publish");
  const observation = evaluatePageDom(
    spec,
    {
      html: `<html><head><title>快手创作者服务平台</title><meta name="buildId" content="112584381"></head><body></body></html>`,
      pageTitle: "快手创作者服务平台",
      controls: allFound(spec),
      missStreak: 0,
      checkedAt: CHECKED_AT,
    },
    "<html><head><title>快手</title></head><body></body></html>",
  );
  assert.equal(observation.status, "aligned");
  assert.equal(observation.buildChanged, false);
  assert.equal(observation.markers[0]?.observed, "112584381");
});

test("必查元素首次缺失记为待确认，连续两次才判定改版", () => {
  const spec = specByKey("douyin:publish");
  const controls = allFound(spec);
  const target = controls.find((control) => control.required)!;
  target.found = false;
  target.evidence = undefined;
  const first = decideControls(controls, 0);
  assert.equal(first.status, "suspect");
  assert.deepEqual(first.missing, [target.label]);
  const second = decideControls(controls, first.missStreak);
  assert.equal(second.status, "changed");
  assert.equal(second.missStreak, 2);
  const observation = evaluatePageDom(spec, {
    html: fixtures["douyin:publish"]!,
    pageTitle: "抖音创作者中心",
    controls,
    missStreak: 1,
    checkedAt: CHECKED_AT,
  });
  assert.equal(observation.status, "changed");
  assert.ok(
    describePageVersionChange({ key: "douyin:publish", spec, observation }).includes(
      target.label,
    ),
  );
});

test("可选元素缺失不影响判定", () => {
  const spec = specByKey("xiaohongshu:publish");
  const controls = allFound(spec);
  const optional = controls.find((control) => !control.required)!;
  optional.found = false;
  const verdict = decideControls(controls, 0);
  assert.equal(verdict.status, "aligned");
  assert.deepEqual(verdict.missing, []);
});

test("无登录账号时只更新版号信息，不判定改版", () => {
  const spec = specByKey("qqmedia:publish");
  const observation = evaluatePageHtml(
    spec,
    fixtures["qqmedia:publish"]!.replace("5de0f2e3", "bc192f70"),
    CHECKED_AT,
    "未添加该平台账号，本次仅更新官方页面版号信息",
    undefined,
  );
  assert.equal(observation.status, "unavailable");
  assert.equal(observation.markers[0]?.observed, "bc192f70");
  assert.match(observation.error ?? "", /未添加该平台账号/);
  const report = buildPageVersionReport([spec], { "qqmedia:publish": observation });
  assert.deepEqual(report.changed, []);
});

test("元素抓取失败时保留上次验真结论", () => {
  const spec = specByKey("weixin:publish");
  const aligned = evaluatePageDom(spec, {
    html: fixtures["weixin:publish"]!,
    pageTitle: "视频号助手",
    controls: allFound(spec),
    missStreak: 0,
    checkedAt: CHECKED_AT,
  });
  const observation: PageVersionObservation = createUnavailableObservation(
    spec,
    "该账号登录态已失效（页面被重定向到登录页）",
    "2026-12-23T09:00:00.000Z",
    aligned,
  );
  assert.equal(observation.status, "unavailable");
  assert.equal(observation.controls.length, aligned.controls.length);
  assert.equal(observation.markers[0]?.observed, "42df990e");
});

test("evaluateControls 按定义顺序补齐缺失项", () => {
  const spec = specByKey("toutiao:manage");
  const controls = resolveControls(spec, keywordsOf(spec));
  const results = evaluateControls(controls, [
    { label: controls[0]!.label, found: true, evidence: "页面文案含“已发布”" },
  ]);
  assert.deepEqual(
    results.map((item) => item.label),
    controls.map((item) => item.label),
  );
  assert.equal(results[0]?.found, true);
  assert.equal(results[1]?.found, false);
});

test("非法正则不会抛出异常，按未找到处理", () => {
  const result = extractMarkerValues("<html></html>", [
    { label: "坏正则", pattern: "([", expected: "1" },
    { label: "无捕获组", pattern: "abc", expected: "1" },
  ]);
  assert.deepEqual(result, [
    { label: "坏正则", expected: "1", observed: "" },
    { label: "无捕获组", expected: "1", observed: "" },
  ]);
});

test("提取不到标题时返回 undefined", () => {
  assert.equal(extractPageTitle("<html><body></body></html>"), undefined);
  assert.equal(
    extractPageTitle("<html><head><title>  标题  </title></head></html>"),
    "标题",
  );
});

test("汇总报告分别列出改版与待确认", () => {
  const specs = [
    specByKey("douyin:publish"),
    specByKey("bilibili:publish"),
    specByKey("weixin:publish"),
  ];
  const aligned = evaluatePageDom(specs[0]!, {
    html: fixtures["douyin:publish"]!,
    pageTitle: "抖音创作者中心",
    controls: allFound(specs[0]!),
    missStreak: 0,
    checkedAt: CHECKED_AT,
  });
  const changedControls = allFound(specs[1]!);
  changedControls.find((control) => control.required)!.found = false;
  const changed = evaluatePageDom(specs[1]!, {
    html: fixtures["bilibili:publish"]!.replace("41265807", "deadbeef"),
    pageTitle: "bilibili投稿",
    controls: changedControls,
    missStreak: 3,
    checkedAt: CHECKED_AT,
  });
  const report = buildPageVersionReport(
    specs,
    {
      "douyin:publish": aligned,
      "bilibili:publish": changed,
    },
    "2026-12-23T08:00:05.000Z",
  );
  assert.equal(report.items.length, 3);
  assert.equal(report.checkedAt, "2026-12-23T08:00:05.000Z");
  assert.deepEqual(
    report.changed.map((item) => item.key),
    ["bilibili:publish"],
  );
  assert.deepEqual(report.suspect, []);
  assert.equal(report.items[0]?.observation?.status, "aligned");
  assert.equal(report.items[2]?.observation, undefined);
  assert.equal(
    describePageVersionChange(report.items[2]!),
    "视频号「视频发布页」：尚未检测",
  );
  assert.match(
    describePageVersionChange(report.changed[0]!),
    /页面元素变化，以下控件定位不到/,
  );
});
