import assert from "node:assert/strict";
import test from "node:test";
import {
  parseUploadProgressText,
  PublishUploadTracker,
  publishUploadWindow,
} from "./publish-upload-watchdog.ts";

test("解析页面进度、速度、剩余时间与传输量", () => {
  const parsed = parseUploadProgressText(
    "视频上传中 45% 1.2MB/s 剩余时间：2分30秒",
  );
  assert.equal(parsed.percent, 45);
  assert.ok(Math.abs((parsed.speedBytesPerSec ?? 0) - 1.2 * 1024 * 1024) < 1);
  assert.equal(parsed.etaMs, 150000);
  assert.equal(parsed.processing, false);
});

test("解析平台转码状态与已上传/总大小", () => {
  const parsed = parseUploadProgressText(
    "已上传 12.5MB / 100MB，文件解析中 100%",
  );
  assert.equal(parsed.uploadedBytes, 12.5 * 1024 * 1024);
  assert.equal(parsed.totalBytes, 100 * 1024 * 1024);
  assert.equal(parsed.percent, 100);
  assert.equal(parsed.processing, true);
});

test("上传进度未完成时解析中文案不误判为平台处理阶段", () => {
  const parsed = parseUploadProgressText(
    "上传过程中请不要删除/移动文件 0% 文件解析中，请稍等... 取消上传",
  );
  assert.equal(parsed.percent, 0);
  assert.equal(parsed.processing, false);
});

test("解析时钟格式与中文写法的剩余时间", () => {
  assert.equal(
    parseUploadProgressText("上传中 剩余时间 00:03:20").etaMs,
    200000,
  );
  assert.equal(
    parseUploadProgressText("上传中 预计还需 1 小时 5 分钟").etaMs,
    3900000,
  );
  assert.equal(
    parseUploadProgressText("预计 2 分钟后完成，当前进度 10%").etaMs,
    120000,
  );
});

test("忽略与上传无关的百分比", () => {
  const parsed = parseUploadProgressText("推荐评分 100%，原创度 80%");
  assert.equal(parsed.percent, undefined);
});

test("优先使用网站预估的剩余时间动态延长截止时间并受硬上限约束", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "douyin",
    now: () => now,
  });
  assert.equal(tracker.currentDeadline(), 10 * 60 * 1000);
  assert.equal(publishUploadWindow("douyin").hardCapMs, 20 * 60 * 1000);

  now = 9 * 60 * 1000;
  const first = tracker.observe({
    percent: 20,
    speedBytesPerSec: 1.2 * 1024 * 1024,
    etaMs: 300000,
    phase: "uploading",
  });
  assert.equal(first.keepWaiting, true);
  assert.equal(first.deadline, now + 300000 * 1.8 + 90000);
  assert.ok(first.deadline > 10 * 60 * 1000);

  now = 19 * 60 * 1000;
  assert.equal(
    tracker.observe({ percent: 25, etaMs: 300000, phase: "uploading" })
      .keepWaiting,
    true,
  );
  now = 20 * 60 * 1000;
  const capped = tracker.observe({
    percent: 30,
    etaMs: 300000,
    phase: "uploading",
  });
  assert.equal(capped.keepWaiting, false);
  assert.equal(capped.reason, "hard_cap");
});

test("网站预估停更且无新进度时判停滞，预估持续更新则继续等待", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "douyin",
    now: () => now,
  });
  now = 60000;
  tracker.observe({ percent: 20, etaMs: 300000, phase: "uploading" });
  now = 180000;
  const etaUpdated = tracker.observe({
    percent: 20,
    etaMs: 295000,
    phase: "uploading",
  });
  assert.equal(etaUpdated.keepWaiting, true);
  now = 300000;
  const stillUpdating = tracker.observe({
    percent: 20,
    etaMs: 290000,
    phase: "uploading",
  });
  assert.equal(stillUpdating.keepWaiting, true);
  now = 480000;
  const stalled = tracker.observe({
    percent: 20,
    etaMs: 290000,
    phase: "uploading",
  });
  assert.equal(stalled.keepWaiting, false);
  assert.equal(stalled.reason, "stalled");
});

test("缺少网站预估时按文件大小与滑动速度估算剩余时间", () => {
  let now = 0;
  const total = 100 * 1024 * 1024;
  const tracker = new PublishUploadTracker({
    platform: "xiaohongshu",
    fileSizeBytes: total,
    now: () => now,
  });
  now = 0;
  tracker.observe({ percent: 10, phase: "uploading" });
  now = 10000;
  const result = tracker.observe({ percent: 11, phase: "uploading" });
  assert.equal(result.keepWaiting, true);
  assert.ok(result.etaMs !== undefined);
  assert.ok(Math.abs(result.etaMs - 890000) < 100);
  assert.ok(Math.abs(result.deadline - (10000 + 890000 * 1.8 + 90000)) < 1000);
  assert.ok(result.deadline > 10 * 60 * 1000);
});

test("没有文件大小时也可按进度变化速度估算剩余时间", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "qqmedia",
    now: () => now,
  });
  tracker.observe({ percent: 10, phase: "uploading" });
  now = 10000;
  const result = tracker.observe({ percent: 12, phase: "uploading" });
  assert.equal(result.keepWaiting, true);
  assert.ok(result.etaMs !== undefined);
  assert.ok(Math.abs(result.etaMs - 440000) < 100);
  assert.ok(Math.abs(result.deadline - (10000 + 440000 * 1.8 + 90000)) < 1000);
});

test("有进度时按停滞宽限延长，连续无进度超过宽限才判停滞", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "qqmedia",
    now: () => now,
  });
  now = 60000;
  tracker.observe({ percent: 20, phase: "uploading" });
  now = 200000;
  const stillWaiting = tracker.observe({ percent: 20, phase: "uploading" });
  assert.equal(stillWaiting.keepWaiting, true);
  now = 240000;
  const stopped = tracker.observe({ percent: 20, phase: "uploading" });
  assert.equal(stopped.keepWaiting, false);
  assert.equal(stopped.reason, "stalled");
});

test("进入平台处理阶段后使用独立的处理预算", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "douyin",
    now: () => now,
  });
  now = 8 * 60 * 1000;
  tracker.observe({
    percent: 90,
    etaMs: 600000,
    phase: "uploading",
  });
  assert.equal(tracker.currentDeadline(), 20 * 60 * 1000);

  now = 9 * 60 * 1000;
  const processing = tracker.observe({ percent: 100, phase: "processing" });
  assert.equal(processing.phase, "processing");
  assert.equal(processing.keepWaiting, true);
  assert.equal(processing.deadline, now + 10 * 60 * 1000);
  assert.match(processing.notice ?? "", /平台处理中/);

  now = 18 * 60 * 1000;
  assert.equal(
    tracker.observe({ percent: 100, phase: "processing" }).keepWaiting,
    true,
  );
  now = 19 * 60 * 1000;
  const stopped = tracker.observe({ percent: 100, phase: "processing" });
  assert.equal(stopped.keepWaiting, false);
  assert.equal(stopped.reason, "timeout");
  assert.match(tracker.failureDetail(), /平台仍在处理中/);
});

test("自动重试重置进度但共享同一上传硬上限", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "douyin",
    now: () => now,
  });
  now = 10 * 60 * 1000;
  tracker.markRetry();
  assert.equal(tracker.currentDeadline(), 20 * 60 * 1000);

  now = 15 * 60 * 1000;
  const resumed = tracker.observe({ percent: 5, phase: "uploading" });
  assert.equal(resumed.keepWaiting, true);
  now = 20 * 60 * 1000;
  const stopped = tracker.observe({ percent: 10, phase: "uploading" });
  assert.equal(stopped.keepWaiting, false);
  assert.equal(stopped.reason, "hard_cap");
  const detail = tracker.failureDetail();
  assert.match(detail, /最后进度 10%/);
  assert.match(detail, /已自动重试 1 次/);
});

test("失败摘要包含最后进度、速度和预计剩余", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "qqmedia",
    now: () => now,
  });
  now = 60000;
  tracker.observe({
    percent: 45,
    speedBytesPerSec: 1.2 * 1024 * 1024,
    etaMs: 180000,
    phase: "uploading",
  });
  now = 500000;
  const stopped = tracker.observe({ phase: "uploading" });
  assert.equal(stopped.keepWaiting, false);
  const detail = tracker.failureDetail();
  assert.match(detail, /最后进度 45%/);
  assert.match(detail, /速度 1\.2MB\/s/);
  assert.match(detail, /预计还需 3 分钟/);
});

test("进度提示按节流输出并包含进度、速度和预计剩余", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "douyin",
    fileSizeBytes: 100 * 1024 * 1024,
    now: () => now,
  });
  const first = tracker.observe({
    percent: 45,
    speedBytesPerSec: 1.2 * 1024 * 1024,
    etaMs: 180000,
    phase: "uploading",
  });
  assert.equal(first.notice, "视频上传中：45% · 1.2MB/s · 预计还需 3 分钟");

  const second = tracker.observe({
    percent: 46,
    speedBytesPerSec: 1.2 * 1024 * 1024,
    etaMs: 170000,
    phase: "uploading",
  });
  assert.equal(second.notice, undefined);

  now = 10000;
  const third = tracker.observe({
    percent: 47,
    speedBytesPerSec: 1.2 * 1024 * 1024,
    etaMs: 160000,
    phase: "uploading",
  });
  assert.ok(third.notice?.includes("47%"));
  assert.ok(third.notice?.includes("1.2MB/s"));
  assert.ok(third.notice?.includes("预计还需"));
});

test("等待用户完成平台验证的时间不占用上传窗口", () => {
  let now = 0;
  const tracker = new PublishUploadTracker({
    platform: "kuaishou",
    now: () => now,
  });
  const baseDeadline = tracker.currentDeadline();
  const baseHardDeadline = tracker.hardDeadline;
  tracker.extendForVerification(120000);
  assert.equal(tracker.currentDeadline(), baseDeadline + 120000);
  assert.equal(tracker.hardDeadline, baseHardDeadline + 120000);
});
