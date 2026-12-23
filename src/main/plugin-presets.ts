import { promises as fs } from "node:fs";
import path from "node:path";
import type { PlatformPluginConfig } from "./plugin-config";
import { BUILTIN_PLUGIN_PRESETS } from "./builtin-plugin-presets.ts";
import type { PluginManifestV2 } from "./plugin-schema.ts";

/**
 * 海外平台预设插件：首次启动时自动写入 userData/plugins/，与内置 7 个平台
 * 一样可在插件管理界面查看、编辑、导出。选择器基于平台公开页面结构与常见
 * 布局整理，首次登录实测后可按实际页面微调（修改插件 JSON 即可实时生效）。
 */
export const OVERSEAS_PRESET_PLUGINS: PlatformPluginConfig[] = [
  {
    id: "tiktok",
    name: "TikTok",
    color: "#fe2c55",
    homeUrl: "https://www.tiktok.com/tiktokstudio",
    publishUrl:
      "https://www.tiktok.com/tiktokstudio/upload?from=upload&tab=video",
    version: "0.1.0",
    author: "MultiPublish",
    contentTypes: ["video"],
    login: {
      hosts: ["www.tiktok.com", "tiktok.com"],
      loggedOutPathPattern: "^/(login|signup|passport|auth)(/|$)",
      loginSelectors: [
        '[data-e2e="login-modal"]',
        '[data-e2e="login-container"]',
        'form[action*="login"]',
      ],
      loginTextPatterns: [
        "Log in to TikTok",
        "Sign up for TikTok",
        "Log in or sign up",
      ],
    },
    publish: {
      steps: [
        {
          action: "upload",
          file: "video",
          selector: 'input[type="file"]',
          accept: "video",
          timeout: 60000,
        },
        {
          action: "waitFor",
          selector:
            'div[contenteditable="true"], .public-DraftEditor-content, div[data-e2e="caption-input"]',
          timeout: 180000,
        },
        {
          action: "fill",
          selector:
            'div[data-e2e="caption-input"] [contenteditable="true"], div[contenteditable="true"]',
          target: "contenteditable",
          text: "{{title}} {{description}} {{topics}}",
          timeout: 60000,
          verify: false,
        },
        {
          action: "click",
          text: "Post",
          exact: true,
          timeout: 300000,
          waitAfter: 3000,
        },
      ],
      verify: {
        url: "https://www.tiktok.com/tiktokstudio/content",
        timeout: 180000,
        interval: 5000,
      },
      timeouts: { pageLoad: 60000, default: 20000, upload: 600000, verify: 240000 },
    },
  },
  {
    id: "youtube-shorts",
    name: "YouTube Shorts",
    color: "#ff0000",
    homeUrl: "https://studio.youtube.com/",
    publishUrl: "https://studio.youtube.com/",
    version: "0.1.0",
    author: "MultiPublish",
    contentTypes: ["video"],
    login: {
      hosts: ["studio.youtube.com"],
      loggedOutPathPattern: "^/(signin|ServiceLogin|logout|login)(/|$)",
      loginSelectors: [
        'form[action*="ServiceLogin"]',
        'a[href*="ServiceLogin"]',
        'ytcp-button[id="sign-in"]',
      ],
      loginTextPatterns: [
        "Sign in to YouTube Studio",
        "Use your Google Account",
        "Sign in with your Google Account",
      ],
    },
    publish: {
      steps: [
        {
          action: "upload",
          file: "video",
          selector: 'input[type="file"]',
          accept: "video",
          timeout: 60000,
        },
        {
          action: "waitFor",
          selector:
            'ytcp-uploads-dialog, ytcp-video-upload-panel, #title-textbox [contenteditable="true"]',
          timeout: 180000,
        },
        {
          action: "fill",
          selector:
            '#title-textbox [contenteditable="true"], #title-textarea #textbox, #title-textbox #textbox',
          target: "contenteditable",
          text: "{{title}}",
          timeout: 60000,
          verify: false,
        },
        {
          action: "fill",
          selector:
            '#description-textbox [contenteditable="true"], #description-textarea #textbox, #description-textbox #textbox',
          target: "contenteditable",
          text: "{{description}}\n{{topics}}",
          timeout: 30000,
          verify: false,
          optional: true,
        },
        {
          action: "click",
          text: "No, it's not made for kids",
          exact: true,
          timeout: 10000,
          optional: true,
        },
        {
          action: "click",
          text: "Next",
          exact: true,
          timeout: 20000,
          waitAfter: 1500,
        },
        {
          action: "click",
          text: "Next",
          exact: true,
          timeout: 20000,
          waitAfter: 1500,
        },
        {
          action: "click",
          text: "Next",
          exact: true,
          timeout: 15000,
          optional: true,
          waitAfter: 1500,
        },
        {
          action: "click",
          selector: "ytcp-button#done-button, #done-button",
          timeout: 60000,
          waitAfter: 3000,
        },
      ],
      verify: {
        url: "https://studio.youtube.com/",
        timeout: 180000,
        interval: 5000,
      },
      timeouts: { pageLoad: 60000, default: 20000, upload: 600000, verify: 240000 },
    },
  },
  {
    id: "instagram-reels",
    name: "Instagram Reels",
    color: "#e1306c",
    homeUrl: "https://www.instagram.com/",
    publishUrl: "https://www.instagram.com/",
    version: "0.1.0",
    author: "MultiPublish",
    contentTypes: ["video"],
    login: {
      hosts: ["www.instagram.com", "instagram.com"],
      loggedOutPathPattern: "^/(accounts/login|accounts/emailsignup|login|signup)(/|$)",
      loginSelectors: [
        "form#loginForm",
        'input[name="username"]',
        'a[href="/accounts/login/"]',
      ],
      loginTextPatterns: [
        "Log into Instagram",
        "Log in to Instagram",
        "Create new account",
      ],
    },
    publish: {
      steps: [
        {
          action: "waitFor",
          selector:
            'svg[aria-label="New post"], svg[aria-label="Create"], [aria-label="New post"]',
          timeout: 60000,
        },
        {
          action: "click",
          selector:
            'svg[aria-label="New post"], svg[aria-label="Create"], [aria-label="New post"]',
          timeout: 20000,
          waitAfter: 1200,
        },
        {
          action: "click",
          text: "Post",
          exact: true,
          timeout: 8000,
          optional: true,
          waitAfter: 800,
        },
        {
          action: "click",
          text: "Select from computer",
          timeout: 8000,
          optional: true,
          waitAfter: 800,
        },
        {
          action: "upload",
          file: "video",
          selector: 'input[type="file"]',
          accept: "video",
          timeout: 60000,
        },
        {
          action: "click",
          text: "Next",
          exact: true,
          timeout: 60000,
          waitAfter: 1500,
        },
        {
          action: "click",
          text: "Next",
          exact: true,
          timeout: 20000,
          optional: true,
          waitAfter: 1500,
        },
        {
          action: "waitFor",
          selector:
            'textarea[aria-label*="caption" i], div[contenteditable="true"][aria-label*="caption" i], div[contenteditable="true"][data-lexical-editor="true"]',
          timeout: 30000,
        },
        {
          action: "fill",
          selector:
            'textarea[aria-label*="caption" i], div[contenteditable="true"][aria-label*="caption" i], div[contenteditable="true"][data-lexical-editor="true"]',
          text: "{{title}}\n{{description}}\n{{topics}}",
          timeout: 30000,
          verify: false,
        },
        {
          action: "click",
          text: "Share",
          exact: true,
          timeout: 300000,
          waitAfter: 3000,
        },
      ],
      verify: {
        url: "https://www.instagram.com/",
        timeout: 180000,
        interval: 5000,
        titleTrimLength: 30,
      },
      timeouts: { pageLoad: 60000, default: 20000, upload: 600000, verify: 240000 },
    },
  },
];

const stripBom = (text: string) => text.replace(/^\uFEFF/, "");

export type PluginPreset = PlatformPluginConfig | PluginManifestV2;

/** 全部初始预设：海外平台 v1 预设 + 7 个内置平台 v2 基础清单 */
export const ALL_PRESET_PLUGINS: PluginPreset[] = [
  ...OVERSEAS_PRESET_PLUGINS,
  ...BUILTIN_PLUGIN_PRESETS,
];

async function writePresetPlugins(
  dir: string,
  presets: readonly PluginPreset[],
): Promise<string[]> {
  await fs.mkdir(dir, { recursive: true });
  let entries: string[] = [];
  try {
    entries = (await fs.readdir(dir)).filter((name) =>
      name.toLowerCase().endsWith(".json"),
    );
  } catch {
    return [];
  }
  const existingIds = new Set<string>();
  const existingNames = new Set(
    entries.map((name) => name.toLowerCase()),
  );
  for (const file of entries) {
    try {
      const raw = JSON.parse(
        stripBom(await fs.readFile(path.join(dir, file), "utf8")),
      );
      if (raw && typeof raw === "object" && typeof raw.id === "string")
        existingIds.add(raw.id);
    } catch {
      // 损坏或非 JSON 文件不参与 id 去重，但仍按文件名保护
    }
  }
  const written: string[] = [];
  for (const preset of presets) {
    const fileName = preset.id + ".json";
    if (
      existingIds.has(preset.id) ||
      existingNames.has(fileName.toLowerCase())
    )
      continue;
    await fs.writeFile(
      path.join(dir, fileName),
      JSON.stringify(preset, null, 2) + "\n",
      "utf8",
    );
    existingIds.add(preset.id);
    existingNames.add(fileName.toLowerCase());
    written.push(fileName);
  }
  return written;
}

/**
 * 安装海外预设插件：目录中已存在同 id 插件或同名文件时跳过，绝不覆盖
 * 用户修改过的文件。返回本次实际写入的文件名列表。
 */
export async function installPresetPlugins(dir: string): Promise<string[]> {
  return writePresetPlugins(dir, OVERSEAS_PRESET_PLUGINS);
}

/** 安装内置平台 v2 基础清单（空 publish.steps 表示沿用内置发布引擎） */
export async function installBuiltinPresetPlugins(
  dir: string,
): Promise<string[]> {
  return writePresetPlugins(dir, BUILTIN_PLUGIN_PRESETS);
}