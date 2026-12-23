import type { TaskStatus } from "../shared/types.ts";
import { publishUploadTimeout } from "./publish-verification.ts";

export const PUBLISH_UPLOAD_STALL_MS = 3 * 60 * 1000;
export const PUBLISH_UPLOAD_PROCESSING_BUDGET_MS = 10 * 60 * 1000;
export const PUBLISH_UPLOAD_HARD_CAP_MS = 30 * 60 * 1000;
export const PUBLISH_UPLOAD_DOUYIN_HARD_CAP_MS = 20 * 60 * 1000;
export const PUBLISH_UPLOAD_ETA_FACTOR = 1.8;
export const PUBLISH_UPLOAD_ETA_SLACK_MS = 90 * 1000;
export const PUBLISH_UPLOAD_NOTICE_INTERVAL_MS = 10 * 1000;

const SPEED_WINDOW_MS = 60 * 1000;
const DISPLAYED_SPEED_FRESH_MS = 30 * 1000;
const MIN_RATE_SPAN_SEC = 1;

export type PublishUploadPhase = "unknown" | "uploading" | "processing";
export type PublishUploadStopReason = "timeout" | "stalled" | "hard_cap";

export interface PublishUploadWindow {
  baseTimeoutMs: number;
  stallTimeoutMs: number;
  processingBudgetMs: number;
  hardCapMs: number;
}

export interface PublishReadyWaitOptions {
  tracker?: PublishUploadTracker;
  onNotice?: (status: TaskStatus, message: string) => Promise<void> | void;
  fileSizeBytes?: number;
  hardDeadline?: number;
}

export interface UploadProgressSample {
  percent?: number | null;
  uploadedBytes?: number | null;
  totalBytes?: number | null;
  speedBytesPerSec?: number | null;
  etaMs?: number | null;
  phase?: PublishUploadPhase | null;
  activity?: boolean;
}

export interface ParsedUploadProgressText {
  percent?: number;
  uploadedBytes?: number;
  totalBytes?: number;
  speedBytesPerSec?: number;
  etaMs?: number;
  processing: boolean;
}

export interface UploadWatchResult {
  keepWaiting: boolean;
  reason?: PublishUploadStopReason;
  progressed: boolean;
  phase: PublishUploadPhase;
  percent?: number;
  speedBytesPerSec?: number;
  etaMs?: number;
  deadline: number;
  hardDeadline: number;
  notice?: string;
}

export function publishUploadWindow(platform: string): PublishUploadWindow {
  return {
    baseTimeoutMs: publishUploadTimeout(platform),
    stallTimeoutMs: PUBLISH_UPLOAD_STALL_MS,
    processingBudgetMs: PUBLISH_UPLOAD_PROCESSING_BUDGET_MS,
    hardCapMs:
      platform === "douyin"
        ? PUBLISH_UPLOAD_DOUYIN_HARD_CAP_MS
        : PUBLISH_UPLOAD_HARD_CAP_MS,
  };
}

const UNIT_MULTIPLIERS: Record<string, number> = {
  B: 1,
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
};

function parseSizeValue(value: string, unit: string): number | undefined {
  const number = Number(value);
  const multiplier = UNIT_MULTIPLIERS[unit.toUpperCase()];
  if (!Number.isFinite(number) || number < 0 || !multiplier) return undefined;
  return number * multiplier;
}

function parseEtaMs(source: string): number | undefined {
  const label = "(?:剩余时间|剩余|还需|预计还需|预计剩余|预计需要|大约还需|大约需要|预计)";
  const clockRe = new RegExp(
    `${label}\\s*[:：]?\\s*(\\d{1,2})\\s*[:：]\\s*(\\d{2})(?:\\s*[:：]\\s*(\\d{2}))?`,
  );
  const clockMatch = source.match(clockRe);
  if (clockMatch) {
    const totalSec = clockMatch[3]
      ? Number(clockMatch[1]) * 3600 +
        Number(clockMatch[2]) * 60 +
        Number(clockMatch[3])
      : Number(clockMatch[1]) * 60 + Number(clockMatch[2]);
    if (Number.isFinite(totalSec) && totalSec > 0)
      return Math.round(totalSec * 1000);
  }

  const wordRe = new RegExp(
    `${label}\\s*[:：]?\\s*(?=\\d)(?:(\\d+(?:\\.\\d+)?)\\s*(?:小时|时|hr|h))?\\s*(?:(\\d+(?:\\.\\d+)?)\\s*(?:分钟|分|min|m))?\\s*(?:(\\d+(?:\\.\\d+)?)\\s*(?:秒钟|秒|sec|s))?`,
    "gi",
  );
  for (const match of source.matchAll(wordRe)) {
    const hours = match[1] ? Number(match[1]) : 0;
    const minutes = match[2] ? Number(match[2]) : 0;
    const seconds = match[3] ? Number(match[3]) : 0;
    const totalMs = Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
    if (Number.isFinite(totalMs) && totalMs > 0) return totalMs;
  }
  return undefined;
}

export function parseUploadProgressText(text: string): ParsedUploadProgressText {
  const source = String(text || "");
  const result: ParsedUploadProgressText = { processing: false };

  const percentRe = /(\d{1,3}(?:\.\d+)?)\s*[%％]/g;
  let percent: number | undefined;
  for (const match of source.matchAll(percentRe)) {
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value < 0 || value > 100) continue;
    const index = match.index ?? 0;
    const surrounding = source.slice(
      Math.max(0, index - 60),
      Math.min(source.length, index + match[0].length + 60),
    );
    if (
      !/上传|进度|解析|转码|处理中|压缩|剩余|速度|预计|已传/.test(
        surrounding,
      )
    )
      continue;
    if (percent === undefined || value > percent) percent = value;
  }
  if (percent !== undefined) result.percent = percent;

  const pairRe =
    /(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)\s*\/\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)/gi;
  for (const match of source.matchAll(pairRe)) {
    const uploaded = parseSizeValue(match[1], match[2]);
    const total = parseSizeValue(match[3], match[4]);
    if (
      uploaded !== undefined &&
      total !== undefined &&
      uploaded >= 0 &&
      total > 0 &&
      uploaded <= total
    ) {
      result.uploadedBytes = uploaded;
      result.totalBytes = total;
    }
  }

  if (result.uploadedBytes === undefined) {
    const uploadedOnlyRe =
      /(?:已上传|已传)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)/i;
    const uploadedOnly = source.match(uploadedOnlyRe);
    if (uploadedOnly) {
      const uploaded = parseSizeValue(uploadedOnly[1], uploadedOnly[2]);
      if (uploaded !== undefined) result.uploadedBytes = uploaded;
    }
  }

  const speedRe =
    /(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)\s*(?:\/\s*(?:s|sec|秒)|每秒)/gi;
  let speed: number | undefined;
  for (const match of source.matchAll(speedRe)) {
    const parsed = parseSizeValue(match[1], match[2]);
    if (parsed !== undefined && parsed > 0) speed = parsed;
  }
  if (speed !== undefined) result.speedBytesPerSec = speed;

  const etaMs = parseEtaMs(source);
  if (etaMs !== undefined) result.etaMs = etaMs;

  const activeUpload =
    result.percent !== undefined
      ? result.percent < 100
      : result.uploadedBytes !== undefined &&
        result.totalBytes !== undefined &&
        result.totalBytes > 0 &&
        result.uploadedBytes < result.totalBytes;
  const strongProcessing = /转码中|正在转码|视频处理中|平台处理中/.test(source);
  const softProcessing = /文件解析中|正在解析|解析中|处理中/.test(source);
  result.processing =
    strongProcessing || (softProcessing && !activeUpload);

  return result;
}

export function parseUploadProgressSample(text: string): UploadProgressSample {
  const parsed = parseUploadProgressText(text);
  return {
    percent: parsed.percent,
    uploadedBytes: parsed.uploadedBytes,
    totalBytes: parsed.totalBytes,
    speedBytesPerSec: parsed.speedBytesPerSec,
    etaMs: parsed.etaMs,
    phase: parsed.processing ? "processing" : "uploading",
  };
}

function validPercent(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0) return undefined;
  return Math.min(100, value);
}

function validBytes(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value >= 0 ? value : undefined;
}

function validPositive(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return value > 0 ? value : undefined;
}

export function formatUploadSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0B/s";
  if (bytesPerSec >= 1024 ** 3) return `${(bytesPerSec / 1024 ** 3).toFixed(2)}GB/s`;
  if (bytesPerSec >= 1024 ** 2)
    return `${(bytesPerSec / 1024 ** 2).toFixed(1)}MB/s`;
  if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)}KB/s`;
  return `${Math.round(bytesPerSec)}B/s`;
}

export function formatUploadDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0 秒";
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} 秒`;
  const totalMin = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (totalMin < 60) {
    return sec >= 5 ? `${totalMin} 分 ${sec} 秒` : `${totalMin} 分钟`;
  }
  const hours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

function formatPercent(percent: number): string {
  if (percent >= 100) return "100";
  return String(Math.max(0, Math.floor(percent)));
}

export class PublishUploadTracker {
  readonly platform: string;
  readonly window: PublishUploadWindow;
  readonly startedAt: number;
  hardDeadline: number;
  latest?: UploadWatchResult;

  private readonly now: () => number;
  private deadline: number;
  private lastProgressAt: number;
  private lastSignalAt: number;
  private signalObserved = false;
  private progressObserved = false;
  private percent?: number;
  private uploadedBytes?: number;
  private totalBytes?: number;
  private phase: PublishUploadPhase = "unknown";
  private processingSince?: number;
  private speedSamples: Array<{ at: number; bytes: number }> = [];
  private percentSamples: Array<{ at: number; percent: number }> = [];
  private displayedSpeed?: number;
  private displayedSpeedAt?: number;
  private lastKnownSpeed?: number;
  private lastEstimatedEta?: number;
  private lastDisplayedEta?: number;
  private lastNoticeAt = 0;
  private lastNoticeText = "";
  private lastNoticePhase?: PublishUploadPhase;
  private attempts = 1;

  constructor(options: {
    platform: string;
    baseTimeoutMs?: number;
    startedAt?: number;
    hardDeadline?: number;
    fileSizeBytes?: number;
    now?: () => number;
  }) {
    this.platform = options.platform;
    this.window = publishUploadWindow(options.platform);
    this.now = options.now ?? Date.now;
    this.startedAt = options.startedAt ?? this.now();
    const baseTimeoutMs =
      options.baseTimeoutMs && options.baseTimeoutMs > 0
        ? options.baseTimeoutMs
        : this.window.baseTimeoutMs;
    this.hardDeadline =
      options.hardDeadline ??
      this.startedAt + this.window.hardCapMs;
    this.deadline = Math.min(
      this.startedAt + baseTimeoutMs,
      this.hardDeadline,
    );
    this.lastProgressAt = this.startedAt;
    this.lastSignalAt = this.startedAt;
    const fileSizeBytes = validPositive(options.fileSizeBytes);
    if (fileSizeBytes !== undefined) this.totalBytes = fileSizeBytes;
  }

  currentDeadline(): number {
    return Math.min(this.deadline, this.hardDeadline);
  }

  markRetry(options?: { freshBase?: boolean }): void {
    const now = this.now();
    this.progressObserved = false;
    this.percent = undefined;
    this.uploadedBytes = undefined;
    this.phase = "unknown";
    this.processingSince = undefined;
    this.speedSamples = [];
    this.percentSamples = [];
    this.displayedSpeed = undefined;
    this.displayedSpeedAt = undefined;
    this.lastKnownSpeed = undefined;
    this.lastEstimatedEta = undefined;
    this.lastDisplayedEta = undefined;
    this.lastNoticeAt = 0;
    this.lastNoticeText = "";
    this.lastNoticePhase = undefined;
    this.lastProgressAt = now;
    this.lastSignalAt = now;
    this.signalObserved = false;
    this.attempts += 1;
    this.latest = undefined;
    if (options?.freshBase !== false) {
      this.deadline = Math.min(
        this.hardDeadline,
        Math.max(this.deadline, now + this.window.baseTimeoutMs),
      );
    }
  }

  extendForVerification(ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    this.deadline += ms;
    this.hardDeadline += ms;
    this.lastProgressAt += ms;
    this.lastSignalAt += ms;
    if (this.processingSince !== undefined) this.processingSince += ms;
  }

  observe(sample: UploadProgressSample): UploadWatchResult {
    const now = this.now();
    let progressed = false;

    const samplePercent = validPercent(sample.percent);
    if (samplePercent !== undefined) {
      if (
        samplePercent > 0 &&
        (this.percent === undefined || samplePercent > this.percent + 0.01)
      )
        progressed = true;
      if (this.percent === undefined || samplePercent > this.percent)
        this.percent = samplePercent;
    }

    const sampleTotal = validPositive(sample.totalBytes);
    if (sampleTotal !== undefined) this.totalBytes = sampleTotal;
    let uploaded = validBytes(sample.uploadedBytes);
    if (
      uploaded === undefined &&
      samplePercent !== undefined &&
      this.totalBytes !== undefined
    ) {
      uploaded = (this.totalBytes * Math.min(100, samplePercent)) / 100;
    }
    if (uploaded !== undefined) {
      if (
        uploaded > 0 &&
        (this.uploadedBytes === undefined ||
          uploaded > this.uploadedBytes + 0.5)
      )
        progressed = true;
      if (this.uploadedBytes === undefined || uploaded > this.uploadedBytes)
        this.uploadedBytes = uploaded;
    }

    if (sample.activity === true) progressed = true;

    if (sample.phase === "processing") {
      if (this.phase !== "processing") {
        this.phase = "processing";
        this.processingSince = now;
        progressed = true;
      }
    } else if (this.phase === "unknown") {
      if (
        sample.phase === "uploading" ||
        samplePercent !== undefined ||
        uploaded !== undefined
      )
        this.phase = "uploading";
    }

    const displayedSpeed = validPositive(sample.speedBytesPerSec);
    if (displayedSpeed !== undefined) {
      const changed =
        this.displayedSpeed === undefined ||
        Math.abs(displayedSpeed - this.displayedSpeed) >
          Math.max(1024, this.displayedSpeed * 0.01);
      if (changed) {
        this.displayedSpeed = displayedSpeed;
        this.displayedSpeedAt = now;
      } else if (progressed && this.displayedSpeedAt !== undefined) {
        this.displayedSpeedAt = now;
      }
      this.lastKnownSpeed = displayedSpeed;
    }

    if (uploaded !== undefined) {
      const last = this.speedSamples[this.speedSamples.length - 1];
      if (!last || uploaded > last.bytes) {
        if (last && last.at === now) last.bytes = uploaded;
        else this.speedSamples.push({ at: now, bytes: uploaded });
      }
    }
    if (samplePercent !== undefined) {
      const last = this.percentSamples[this.percentSamples.length - 1];
      if (!last || samplePercent > last.percent) {
        if (last && last.at === now) last.percent = samplePercent;
        else this.percentSamples.push({ at: now, percent: samplePercent });
      }
    }
    const sampleCutoff = now - SPEED_WINDOW_MS;
    this.speedSamples = this.speedSamples.filter((item) => item.at >= sampleCutoff);
    this.percentSamples = this.percentSamples.filter(
      (item) => item.at >= sampleCutoff,
    );

    let observedSpeed: number | undefined;
    let percentRatePerSec: number | undefined;
    if (this.percentSamples.length >= 2) {
      const first = this.percentSamples[0];
      const last = this.percentSamples[this.percentSamples.length - 1];
      const span = (last.at - first.at) / 1000;
      if (span >= MIN_RATE_SPAN_SEC && last.percent > first.percent) {
        percentRatePerSec = (last.percent - first.percent) / span;
        if (this.totalBytes !== undefined)
          observedSpeed = (this.totalBytes * percentRatePerSec) / 100;
      }
    }
    if (observedSpeed === undefined && this.speedSamples.length >= 2) {
      const first = this.speedSamples[0];
      const last = this.speedSamples[this.speedSamples.length - 1];
      const span = (last.at - first.at) / 1000;
      if (span >= MIN_RATE_SPAN_SEC && last.bytes > first.bytes) {
        observedSpeed = (last.bytes - first.bytes) / span;
        if (this.totalBytes !== undefined)
          percentRatePerSec =
            (observedSpeed / this.totalBytes) * 100;
      }
    }

    let speed: number | undefined;
    if (
      this.displayedSpeed !== undefined &&
      this.displayedSpeedAt !== undefined &&
      now - this.displayedSpeedAt <= DISPLAYED_SPEED_FRESH_MS
    ) {
      speed = this.displayedSpeed;
    } else if (observedSpeed !== undefined) {
      speed = observedSpeed;
    }
    if (speed !== undefined) this.lastKnownSpeed = speed;

    let eta: number | undefined;
    let etaFresh = false;
    let etaChanged = false;
    const displayedEta = validPositive(sample.etaMs);
    if (this.phase !== "processing") {
      if (displayedEta !== undefined) {
        eta = displayedEta;
        etaChanged =
          this.lastDisplayedEta === undefined ||
          Math.abs(displayedEta - this.lastDisplayedEta) >= 1000;
        if (etaChanged) this.lastDisplayedEta = displayedEta;
        etaFresh = progressed || etaChanged;
      } else {
        this.lastDisplayedEta = undefined;
        if (
          this.uploadedBytes !== undefined &&
          this.totalBytes !== undefined &&
          this.uploadedBytes < this.totalBytes &&
          speed !== undefined &&
          speed > 0
        ) {
          eta = ((this.totalBytes - this.uploadedBytes) / speed) * 1000;
        } else if (
          this.percent !== undefined &&
          this.percent < 100 &&
          percentRatePerSec !== undefined &&
          percentRatePerSec > 0
        ) {
          eta = ((100 - this.percent) / percentRatePerSec) * 1000;
        }
        etaFresh = progressed;
      }
    }
    if (eta !== undefined && eta > 0) this.lastEstimatedEta = eta;

    if (progressed) {
      this.lastProgressAt = now;
      this.progressObserved = true;
    }
    if (progressed || etaChanged) {
      this.lastSignalAt = now;
      this.signalObserved = true;
    }

    if (this.phase === "processing") {
      if (this.processingSince === undefined) this.processingSince = now;
      this.deadline = Math.min(
        this.hardDeadline,
        this.processingSince + this.window.processingBudgetMs,
      );
    } else {
      if (eta !== undefined && eta > 0 && etaFresh) {
        const candidate =
          now +
          eta * PUBLISH_UPLOAD_ETA_FACTOR +
          PUBLISH_UPLOAD_ETA_SLACK_MS;
        this.deadline = Math.max(
          this.deadline,
          Math.min(this.hardDeadline, candidate),
        );
      }
      if (this.progressObserved) {
        const stallDeadline = this.lastProgressAt + this.window.stallTimeoutMs;
        this.deadline = Math.max(
          this.deadline,
          Math.min(this.hardDeadline, stallDeadline),
        );
      }
    }
    this.deadline = Math.min(this.deadline, this.hardDeadline);

    let reason: PublishUploadStopReason | undefined;
    if (now >= this.hardDeadline) reason = "hard_cap";
    else if (
      this.phase !== "processing" &&
      this.signalObserved &&
      now - this.lastSignalAt >= this.window.stallTimeoutMs
    )
      reason = "stalled";
    else if (now >= this.deadline) reason = "timeout";

    let message: string | undefined;
    if (this.phase === "processing") {
      message =
        this.percent !== undefined && this.percent > 0
          ? `平台处理中：已上传 ${formatPercent(this.percent)}%`
          : "平台处理中，等待平台完成转码或校验";
    } else {
      const parts: string[] = [];
      if (this.percent !== undefined && this.percent > 0)
        parts.push(`${formatPercent(this.percent)}%`);
      if (speed !== undefined && speed > 0) parts.push(formatUploadSpeed(speed));
      if (eta !== undefined && eta > 0)
        parts.push(`预计还需 ${formatUploadDuration(eta)}`);
      if (parts.length) message = `视频上传中：${parts.join(" · ")}`;
    }

    let notice: string | undefined;
    if (message && message !== this.lastNoticeText) {
      const phaseChanged = this.lastNoticePhase !== this.phase;
      if (phaseChanged || now - this.lastNoticeAt >= PUBLISH_UPLOAD_NOTICE_INTERVAL_MS) {
        notice = message;
        this.lastNoticeAt = now;
        this.lastNoticeText = message;
        this.lastNoticePhase = this.phase;
      }
    }

    const result: UploadWatchResult = {
      keepWaiting: reason === undefined,
      reason,
      progressed,
      phase: this.phase,
      percent: this.percent,
      speedBytesPerSec: speed,
      etaMs: this.phase === "processing" ? undefined : eta,
      deadline: this.currentDeadline(),
      hardDeadline: this.hardDeadline,
      notice,
    };
    this.latest = result;
    return result;
  }

  failureDetail(): string {
    const now = this.now();
    const reason = this.latest?.reason;
    const bits: string[] = [];
    if (reason === "stalled") {
      bits.push(
        `连续 ${formatUploadDuration(this.window.stallTimeoutMs)} 无进度`,
      );
    } else if (reason === "hard_cap" || now >= this.hardDeadline) {
      bits.push(
        `已达到上传阶段硬上限 ${Math.max(1, Math.round((this.hardDeadline - this.startedAt) / 60000))} 分钟`,
      );
    } else if (this.phase === "processing") {
      bits.push(
        `已等待 ${Math.max(1, Math.round((now - this.startedAt) / 60000))} 分钟，平台仍在处理中`,
      );
    } else {
      bits.push(
        `已等待 ${Math.max(1, Math.round((now - this.startedAt) / 60000))} 分钟`,
      );
    }

    const details: string[] = [];
    if (this.percent !== undefined && this.percent > 0)
      details.push(`最后进度 ${formatPercent(this.percent)}%`);
    if (this.lastKnownSpeed !== undefined && this.lastKnownSpeed > 0)
      details.push(`速度 ${formatUploadSpeed(this.lastKnownSpeed)}`);
    if (
      this.phase !== "processing" &&
      this.lastEstimatedEta !== undefined &&
      this.lastEstimatedEta > 0
    )
      details.push(`预计还需 ${formatUploadDuration(this.lastEstimatedEta)}`);
    if (details.length) bits.push(details.join("、"));
    else
      bits.push(
        this.progressObserved
          ? "未检测到具体上传进度或网站预估"
          : "未检测到上传进度或网站预估",
      );
    if (this.attempts > 1) bits.push(`已自动重试 ${this.attempts - 1} 次`);
    return bits.join("；");
  }
}
