import assert from "node:assert/strict";
import test from "node:test";
import { builtinPlatforms } from "../shared/platforms.ts";
import {
  describePageVersionChange,
  PAGE_VERSION_SPECS,
  pageVersionKey,
  type PageVersionSpec,
} from "../shared/page-versions.ts";
import {
  buildPageVersionReport,
  createUnavailableObservation,
  evaluatePageHtml,
  extractMarkerValues,
  extractPageTitle,
} from "./page-version-check.ts";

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

test("页面版本对照表覆盖所有内置平台且定义完整", () => {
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
    assert.ok(spec.platformName && spec.pageName && spec.notes);
    assert.match(spec.url, /^https:\/\//);
    assert.match(spec.alignedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(spec.adapterVersion, /^\d+\.\d+\.\d+$/);
    assert.match(spec.alignedAppVersion, /^\d+\.\d+\.\d+$/);
    assert.ok(spec.markers.length > 0);
    for (const marker of spec.markers) {
      assert.ok(marker.label && marker.expected);
      assert.doesNotThrow(() => new RegExp(marker.pattern));
    }
  }
});

test("每个页面的取证 HTML 都能提取到基线版号并判定已对齐", () => {
  const keys = PAGE_VERSION_SPECS.map((spec) =>
    pageVersionKey(spec.platform, spec.page),
  );
  assert.deepEqual(Object.keys(fixtures).sort(), [...keys].sort());
  for (const spec of PAGE_VERSION_SPECS) {
    const key = pageVersionKey(spec.platform, spec.page);
    const html = fixtures[key];
    assert.ok(html, "缺少测试 HTML：" + key);
    const observation = evaluatePageHtml(spec, html, CHECKED_AT);
    assert.equal(observation.status, "aligned", key);
    assert.equal(observation.key, key);
    assert.equal(observation.checkedAt, CHECKED_AT);
    assert.ok(observation.pageTitle);
    for (const marker of observation.markers) {
      assert.equal(marker.observed, marker.expected, key);
    }
  }
});

test("官方版号变化时判定改版并生成差异提示", () => {
  const spec = specByKey("douyin:publish");
  const html = fixtures["douyin:publish"]!.replace(
    "1.0.0.5166",
    "1.0.0.6000",
  );
  const observation = evaluatePageHtml(spec, html, CHECKED_AT);
  assert.equal(observation.status, "changed");
  assert.equal(observation.markers[0]?.observed, "1.0.0.6000");
  const item = { key: "douyin:publish", spec, observation };
  const text = describePageVersionChange(item);
  assert.match(text, /抖音/);
  assert.match(text, /视频发布页/);
  assert.match(text, /1\.0\.0\.5166/);
  assert.match(text, /1\.0\.0\.6000/);
});

test("找不到版号标记时判定改版", () => {
  const spec = specByKey("kuaishou:publish");
  const observation = evaluatePageHtml(
    spec,
    "<!doctype html><html><head><title>新版发布页</title></head><body></body></html>",
    CHECKED_AT,
  );
  assert.equal(observation.status, "changed");
  assert.equal(observation.markers[0]?.observed, "");
  const text = describePageVersionChange({
    key: "kuaishou:publish",
    spec,
    observation,
  });
  assert.match(text, /未找到/);
  assert.match(text, /112584381/);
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

test("检测失败生成 unavailable 记录并保留基线", () => {
  const spec = specByKey("qqmedia:publish");
  const observation = createUnavailableObservation(
    spec,
    "请求超时（15 秒）",
    CHECKED_AT,
  );
  assert.equal(observation.status, "unavailable");
  assert.equal(observation.error, "请求超时（15 秒）");
  assert.equal(observation.markers[0]?.expected, "5de0f2e3");
  assert.equal(observation.markers[0]?.observed, "");
});

test("汇总报告只把 changed 列为改版并通过 key 关联观测", () => {
  const specs = [
    specByKey("douyin:publish"),
    specByKey("bilibili:publish"),
    specByKey("weixin:publish"),
  ];
  const aligned = evaluatePageHtml(
    specs[0]!,
    fixtures["douyin:publish"]!,
    CHECKED_AT,
  );
  const changed = evaluatePageHtml(
    specs[1]!,
    fixtures["bilibili:publish"]!.replace("41265807", "deadbeef"),
    CHECKED_AT,
  );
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
  assert.equal(report.items[0]?.observation?.status, "aligned");
  assert.equal(report.items[2]?.observation, undefined);
  assert.equal(
    describePageVersionChange(report.items[2]!),
    "视频号「视频发布页」：尚未检测",
  );
});
