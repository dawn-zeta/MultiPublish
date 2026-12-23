import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { builtinPlatformIds } from "../shared/platforms.ts";
import { BUILTIN_PLUGIN_PRESETS } from "./builtin-plugin-presets.ts";
import { parsePluginText } from "./plugin-config.ts";
import {
  ALL_PRESET_PLUGINS,
  type PluginPreset,
} from "./plugin-presets.ts";
import {
  createPluginUpdateService,
  type LocalPluginInfo,
  type PluginUpdateSnapshot,
} from "./plugin-update-service.ts";
import { PluginFetchError, sha256Hex } from "./plugin-update.ts";

const REMOTE_REPO = "dawn-zeta/MultiPublish-Plugins";

function v1Plugin(
  id: string,
  name: string,
  version: string,
  extra: Record<string, unknown> = {},
): string {
  return (
    JSON.stringify(
      {
        id,
        name,
        color: "#3366ff",
        homeUrl: "https://example.com/",
        publishUrl: "https://example.com/upload",
        version,
        contentTypes: ["video"],
        publish: { steps: [{ action: "wait", ms: 10 }] },
        ...extra,
      },
      null,
      2,
    ) + "\n"
  );
}

const presetPlugin = (): PluginPreset =>
  ({
    id: "preset-a",
    name: "预设 A",
    color: "#112233",
    homeUrl: "https://preset.example.com/",
    publishUrl: "https://preset.example.com/upload",
    version: "0.1.0",
    contentTypes: ["video"],
    publish: { steps: [{ action: "wait", ms: 10 }] },
  }) as PluginPreset;

interface RemotePlugin {
  id: string;
  version: string;
  text: string;
  file?: string;
  engine?: string;
  sha256?: string;
  notes?: string;
}

interface RemoteOptions {
  tag?: string;
  plugins: RemotePlugin[];
  feedTags?: string[];
  indexOverride?: string;
  omitIndex?: boolean;
}

function buildRemote(options: RemoteOptions) {
  const tag = options.tag ?? "plugins-2026.12.23";
  const assetsBase = `https://github.com/${REMOTE_REPO}/releases/download/${tag}/`;
  const entries = options.plugins.map((plugin) => ({
    id: plugin.id,
    version: plugin.version,
    file: plugin.file ?? `${plugin.id}.json`,
    sha256: (plugin.sha256 ?? sha256Hex(plugin.text)).toLowerCase(),
    engine: plugin.engine ?? "^2.0.0",
    ...(plugin.notes !== undefined ? { notes: plugin.notes } : {}),
  }));
  const urls = new Map<string, string>();
  const feedEntries = (options.feedTags ?? [tag])
    .map(
      (feedTag) =>
        `<entry><title>${feedTag}</title><link rel="alternate" href="https://github.com/${REMOTE_REPO}/releases/tag/${feedTag}"/><updated>2026-12-23T08:00:00Z</updated></entry>`,
    )
    .join("");
  urls.set(
    `https://github.com/${REMOTE_REPO}/releases.atom`,
    `<?xml version="1.0"?><feed>${feedEntries}</feed>`,
  );
  if (!options.omitIndex)
    urls.set(
      assetsBase + "index.json",
      options.indexOverride ??
        JSON.stringify({
          schemaVersion: 1,
          generatedAt: "2026-12-23T08:00:00Z",
          plugins: entries,
        }),
    );
  for (const plugin of options.plugins) {
    urls.set(
      assetsBase + encodeURIComponent(plugin.file ?? `${plugin.id}.json`),
      plugin.text,
    );
  }
  return { tag, assetsBase, urls };
}

interface HarnessOptions {
  files?: Record<string, string>;
  presets?: PluginPreset[];
  state?: unknown;
  remote?: RemoteOptions;
  currentEngineVersion?: string;
  snapshotExtra?: LocalPluginInfo[];
  builtinsExtra?: LocalPluginInfo[];
  fetchError?: string;
  breakStateTmp?: boolean;
  reloadOverride?: (
    snapshot: PluginUpdateSnapshot,
  ) => Promise<PluginUpdateSnapshot> | PluginUpdateSnapshot;
}

async function makeHarness(t: TestContext, options: HarnessOptions = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-plugin-update-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pluginDir = path.join(root, "plugins");
  const backupDir = path.join(root, "plugin-backups");
  const stateFile = path.join(root, "plugin-update-state.json");
  await fs.mkdir(pluginDir, { recursive: true });
  for (const [file, text] of Object.entries(options.files ?? {})) {
    await fs.writeFile(path.join(pluginDir, file), text, "utf8");
  }
  if (options.state !== undefined) {
    await fs.writeFile(
      stateFile,
      typeof options.state === "string"
        ? options.state
        : JSON.stringify(options.state, null, 2),
      "utf8",
    );
  }
  if (options.breakStateTmp) {
    await fs.mkdir(stateFile + ".tmp", { recursive: true });
  }
  const remote = options.remote ? buildRemote(options.remote) : undefined;
  const requests: string[] = [];
  const readPlugins = async (): Promise<PluginUpdateSnapshot> => {
    const plugins: LocalPluginInfo[] = [];
    const builtins: LocalPluginInfo[] = [];
    for (const file of await fs.readdir(pluginDir)) {
      if (!file.toLowerCase().endsWith(".json")) continue;
      try {
        const text = await fs.readFile(path.join(pluginDir, file), "utf8");
        const parsed = parsePluginText(text, builtinPlatformIds);
        if (!parsed.ok) continue;
        const info: LocalPluginInfo = {
          file,
          id: parsed.plugin.id,
          name: parsed.plugin.name,
          version: parsed.plugin.version,
        };
        if (builtinPlatformIds.has(parsed.plugin.id)) builtins.push(info);
        else plugins.push(info);
      } catch {
        continue;
      }
    }
    return { plugins, builtins };
  };
  let snapshot: PluginUpdateSnapshot = await readPlugins();
  const withExtra = (current: PluginUpdateSnapshot): PluginUpdateSnapshot => ({
    plugins: [...current.plugins, ...(options.snapshotExtra ?? [])],
    builtins: [
      ...(current.builtins ?? []),
      ...(options.builtinsExtra ?? []),
    ],
  });
  let reloadCalls = 0;
  const service = createPluginUpdateService({
    pluginDir,
    stateFile,
    backupDir,
    fetchText: async (url: string) => {
      requests.push(url);
      if (options.fetchError) throw new Error(options.fetchError);
      const text = remote?.urls.get(url);
      if (text === undefined)
        throw new PluginFetchError("资源不存在（404）：" + url, {
          status: 404,
          url,
        });
      return text;
    },
    getSnapshot: () => withExtra(snapshot),
    reload: async () => {
      reloadCalls++;
      snapshot = await readPlugins();
      const current = withExtra(snapshot);
      if (options.reloadOverride) return options.reloadOverride(current);
      return current;
    },
    now: () => new Date("2026-12-23T09:00:00Z"),
    currentEngineVersion: options.currentEngineVersion ?? "2.0.0",
    presets: options.presets ?? ALL_PRESET_PLUGINS,
  });
  const readPluginFile = (file: string) =>
    fs.readFile(path.join(pluginDir, file), "utf8");
  const readState = async () =>
    JSON.parse(await fs.readFile(stateFile, "utf8")) as {
      schemaVersion: number;
      records: Array<Record<string, string>>;
    };
  const listBackups = async () => {
    try {
      return await fs.readdir(backupDir);
    } catch {
      return [];
    }
  };
  return {
    root,
    pluginDir,
    backupDir,
    stateFile,
    service,
    requests,
    remote,
    readPluginFile,
    readState,
    listBackups,
    get reloadCalls() {
      return reloadCalls;
    },
  };
}

test("checkUpdates reports update, up-to-date and skipped reasons", async (t) => {
  const preset = presetPlugin();
  const presetText = JSON.stringify(preset, null, 2) + "\n";
  const trackedText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const modifiedText = v1Plugin("modified-c", "修改 C", "1.0.0");
  const remoteText = (id: string, version: string) => v1Plugin(id, id, version);
  const h = await makeHarness(t, {
    files: {
      "preset-a.json": presetText,
      "tracked-b.json": trackedText,
      "modified-c.json": modifiedText,
      "untracked-d.json": v1Plugin("untracked-d", "未跟踪 D", "1.0.0"),
      "latest-e.json": v1Plugin("latest-e", "最新 E", "2.0.0"),
      "engine-f.json": v1Plugin("engine-f", "内核 F", "1.0.0"),
    },
    presets: [preset],
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(trackedText),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "modified-c",
          file: "modified-c.json",
          version: "1.0.0",
          sha256: "0".repeat(64),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    snapshotExtra: [
      {
        file: "missing-h.json",
        id: "missing-h",
        name: "缺失 H",
        version: "0.9.0",
      },
    ],
    remote: {
      plugins: [
        { id: "preset-a", version: "0.2.0", text: remoteText("preset-a", "0.2.0") },
        { id: "tracked-b", version: "1.1.0", text: remoteText("tracked-b", "1.1.0"), notes: "修复选择器" },
        { id: "modified-c", version: "1.1.0", text: remoteText("modified-c", "1.1.0") },
        { id: "untracked-d", version: "1.1.0", text: remoteText("untracked-d", "1.1.0") },
        { id: "latest-e", version: "2.0.0", text: remoteText("latest-e", "2.0.0") },
        { id: "engine-f", version: "1.1.0", text: remoteText("engine-f", "1.1.0"), engine: "^3.0.0" },
        { id: "uninstalled-g", version: "1.0.0", text: remoteText("uninstalled-g", "1.0.0") },
        { id: "missing-h", version: "1.0.0", text: remoteText("missing-h", "1.0.0") },
      ],
    },
  });

  const result = await h.service.checkUpdates();
  assert.equal(result.ok, true);
  assert.equal(result.tag, "plugins-2026.12.23");
  assert.equal(result.currentEngineVersion, "2.0.0");
  assert.equal(result.updates, 2);
  assert.equal(result.message, "发现 2 个插件可更新，发现 1 个插件可导入");
  assert.match(result.releaseUrl ?? "", /releases\/tag\/plugins-2026\.12\.23$/);
  const byId = new Map(result.items.map((item) => [item.id, item]));
  assert.equal(byId.get("preset-a")?.status, "update");
  assert.equal(byId.get("preset-a")?.installedVersion, "0.1.0");
  assert.equal(byId.get("preset-a")?.latestVersion, "0.2.0");
  assert.equal(byId.get("tracked-b")?.status, "update");
  assert.equal(byId.get("tracked-b")?.notes, "修复选择器");
  assert.equal(byId.get("modified-c")?.status, "skipped");
  assert.equal(byId.get("modified-c")?.skipReason, "modified");
  assert.equal(byId.get("untracked-d")?.skipReason, "untracked");
  assert.equal(byId.get("latest-e")?.status, "up-to-date");
  assert.equal(byId.get("engine-f")?.skipReason, "engine");
  assert.equal(byId.get("uninstalled-g")?.status, "available");
  assert.equal(byId.get("uninstalled-g")?.skipReason, undefined);
  assert.equal(byId.get("missing-h")?.skipReason, "missing-file");
});

test("updatePlugins updates tracked and untouched preset plugins with backup and state", async (t) => {
  const preset = presetPlugin();
  const presetText = JSON.stringify(preset, null, 2) + "\n";
  const trackedOld = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const trackedNew = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  const presetNew = v1Plugin("preset-a", "预设 A", "0.2.0");
  const h = await makeHarness(t, {
    files: {
      "preset-a.json": presetText,
      "tracked-b.json": trackedOld,
    },
    presets: [preset],
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(trackedOld),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [
        { id: "tracked-b", version: "1.1.0", text: trackedNew, sha256: sha256Hex(trackedNew).toUpperCase() },
        { id: "preset-a", version: "0.2.0", text: presetNew },
      ],
    },
  });

  const result = await h.service.updatePlugins();
  assert.equal(result.ok, true);
  assert.equal(result.tag, "plugins-2026.12.23");
  assert.equal(result.message, "已更新 2 个插件");
  assert.equal(result.items.length, 2);
  for (const item of result.items) {
    assert.equal(item.ok, true);
    assert.equal(item.status, "updated");
    assert.match(item.message, /已更新到 .*旧版已备份/);
  }
  assert.equal(await h.readPluginFile("tracked-b.json"), trackedNew);
  assert.equal(await h.readPluginFile("preset-a.json"), presetNew);
  assert.equal(h.reloadCalls, 2);

  const backups = await h.listBackups();
  assert.equal(backups.length, 2);
  assert.ok(backups.some((name) => name.startsWith("tracked-b-1.0.0-")));
  assert.ok(backups.some((name) => name.startsWith("preset-a-0.1.0-")));
  const trackedBackup = backups.find((name) => name.startsWith("tracked-b-"))!;
  assert.equal(
    await fs.readFile(path.join(h.backupDir, trackedBackup), "utf8"),
    trackedOld,
  );

  const state = await h.readState();
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.records.length, 2);
  const trackedRecord = state.records.find((record) => record.id === "tracked-b");
  assert.equal(trackedRecord?.version, "1.1.0");
  assert.equal(trackedRecord?.sha256, sha256Hex(trackedNew));
  assert.equal(trackedRecord?.tag, "plugins-2026.12.23");

  const checked = await h.service.checkUpdates();
  assert.equal(checked.ok, true);
  assert.equal(checked.updates, 0);
  for (const item of checked.items) {
    assert.equal(item.status, "up-to-date");
  }
});

test("updatePlugins honors requested ids and reports skipped entries", async (t) => {
  const trackedOld = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const trackedNew = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  const h = await makeHarness(t, {
    files: {
      "tracked-b.json": trackedOld,
      "modified-c.json": v1Plugin("modified-c", "修改 C", "1.0.0"),
      "latest-e.json": v1Plugin("latest-e", "最新 E", "2.0.0"),
    },
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(trackedOld),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          id: "modified-c",
          file: "modified-c.json",
          version: "1.0.0",
          sha256: "0".repeat(64),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [
        { id: "tracked-b", version: "1.1.0", text: trackedNew },
        { id: "modified-c", version: "1.1.0", text: v1Plugin("modified-c", "修改 C", "1.1.0") },
        { id: "latest-e", version: "2.0.0", text: v1Plugin("latest-e", "最新 E", "2.0.0") },
      ],
    },
  });

  const result = await h.service.updatePlugins([
    "tracked-b",
    "modified-c",
    "latest-e",
    "unknown-id",
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.items.length, 4);
  const byId = new Map(result.items.map((item) => [item.id, item]));
  assert.equal(byId.get("tracked-b")?.status, "updated");
  const modified = byId.get("modified-c");
  assert.equal(modified?.status, "skipped");
  assert.equal(modified?.ok, false);
  assert.match(modified?.message ?? "", /手动修改/);
  const latest = byId.get("latest-e");
  assert.equal(latest?.status, "skipped");
  assert.equal(latest?.ok, true);
  assert.match(latest?.message ?? "", /已是最新版本/);
  const unknown = byId.get("unknown-id");
  assert.equal(unknown?.status, "skipped");
  assert.equal(unknown?.ok, false);
  assert.match(unknown?.message ?? "", /索引中没有该插件/);
  assert.match(result.message, /已更新 1 个插件，跳过 3 个/);
  assert.equal(await h.readPluginFile("tracked-b.json"), trackedNew);
  assert.equal(h.reloadCalls, 1);
});

test("updatePlugins keeps the old plugin when sha256 does not match", async (t) => {
  const oldText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const newText = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  const h = await makeHarness(t, {
    files: { "tracked-b.json": oldText },
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(oldText),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [
        { id: "tracked-b", version: "1.1.0", text: newText, sha256: "b".repeat(64) },
      ],
    },
  });

  const result = await h.service.updatePlugins(["tracked-b"]);
  assert.equal(result.ok, false);
  assert.equal(result.items[0].status, "failed");
  assert.match(result.items[0].message, /SHA-256 校验失败/);
  assert.match(result.message, /成功 0 个，失败 1 个/);
  assert.equal(await h.readPluginFile("tracked-b.json"), oldText);
  assert.equal(h.reloadCalls, 0);
  assert.deepEqual(await h.listBackups(), []);
  const state = await h.readState();
  assert.equal(state.records[0].version, "1.0.0");
});

test("updatePlugins rejects invalid schema, mismatched id and mismatched version", async (t) => {
  const oldText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const cases: Array<{ name: string; text: string; version?: string; pattern: RegExp }> = [
    { name: "invalid schema", text: "{not json", pattern: /插件文件校验失败/ },
    {
      name: "schema violation",
      text: v1Plugin("tracked-b", "跟踪 B", "1.1.0", { publish: { steps: [] } }),
      pattern: /插件文件校验失败/,
    },
    {
      name: "id mismatch",
      text: v1Plugin("other-plugin", "其他", "1.1.0"),
      pattern: /插件 id 不一致/,
    },
    {
      name: "version mismatch",
      text: v1Plugin("tracked-b", "跟踪 B", "9.9.9"),
      version: "1.1.0",
      pattern: /插件版本不一致/,
    },
  ];
  for (const item of cases) {
    await t.test(item.name, async (st) => {
      const h = await makeHarness(st, {
        files: { "tracked-b.json": oldText },
        state: {
          schemaVersion: 1,
          records: [
            {
              id: "tracked-b",
              file: "tracked-b.json",
              version: "1.0.0",
              sha256: sha256Hex(oldText),
              tag: "plugins-2026.12.01",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          ],
        },
        remote: {
          plugins: [
            {
              id: "tracked-b",
              version: item.version ?? "1.1.0",
              text: item.text,
            },
          ],
        },
      });
      const result = await h.service.updatePlugins(["tracked-b"]);
      assert.equal(result.ok, false);
      assert.equal(result.items[0].status, "failed");
      assert.match(result.items[0].message, item.pattern);
      assert.equal(await h.readPluginFile("tracked-b.json"), oldText);
      assert.equal(h.reloadCalls, 0);
      assert.deepEqual(await h.listBackups(), []);
    });
  }
});

test("updatePlugins restores the old plugin when reload fails", async (t) => {
  const oldText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const newText = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  let firstReload = true;
  const h = await makeHarness(t, {
    files: { "tracked-b.json": oldText },
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(oldText),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [{ id: "tracked-b", version: "1.1.0", text: newText }],
    },
    reloadOverride: async (snapshot) => {
      if (firstReload) {
        firstReload = false;
        throw new Error("reload boom");
      }
      return snapshot;
    },
  });

  const result = await h.service.updatePlugins(["tracked-b"]);
  assert.equal(result.ok, false);
  assert.equal(result.items[0].status, "failed");
  assert.match(result.items[0].message, /重载插件失败，已恢复旧版/);
  assert.equal(await h.readPluginFile("tracked-b.json"), oldText);
  assert.equal(h.reloadCalls, 2);
  const state = await h.readState();
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].version, "1.0.0");
  assert.equal((await h.listBackups()).length, 1);
});

test("updatePlugins restores the old plugin when reloaded version is wrong", async (t) => {
  const oldText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const newText = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  let firstReload = true;
  const h = await makeHarness(t, {
    files: { "tracked-b.json": oldText },
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(oldText),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [{ id: "tracked-b", version: "1.1.0", text: newText }],
    },
    reloadOverride: (snapshot) => {
      if (firstReload) {
        firstReload = false;
        return {
          plugins: snapshot.plugins.map((plugin) =>
            plugin.id === "tracked-b" ? { ...plugin, version: "0.1.0" } : plugin,
          ),
        };
      }
      return snapshot;
    },
  });

  const result = await h.service.updatePlugins(["tracked-b"]);
  assert.equal(result.ok, false);
  assert.equal(result.items[0].status, "failed");
  assert.match(result.items[0].message, /重载后未加载到新版本，已恢复旧版/);
  assert.equal(await h.readPluginFile("tracked-b.json"), oldText);
  assert.equal(h.reloadCalls, 2);
});

test("updatePlugins restores the old plugin when state write fails", async (t) => {
  const oldText = v1Plugin("tracked-b", "跟踪 B", "1.0.0");
  const newText = v1Plugin("tracked-b", "跟踪 B", "1.1.0");
  const h = await makeHarness(t, {
    files: { "tracked-b.json": oldText },
    state: {
      schemaVersion: 1,
      records: [
        {
          id: "tracked-b",
          file: "tracked-b.json",
          version: "1.0.0",
          sha256: sha256Hex(oldText),
          tag: "plugins-2026.12.01",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
    remote: {
      plugins: [{ id: "tracked-b", version: "1.1.0", text: newText }],
    },
    breakStateTmp: true,
  });

  const result = await h.service.updatePlugins(["tracked-b"]);
  assert.equal(result.ok, false);
  assert.equal(result.items[0].status, "failed");
  assert.match(result.items[0].message, /写入更新记录失败，已恢复旧版/);
  assert.equal(await h.readPluginFile("tracked-b.json"), oldText);
  assert.equal(h.reloadCalls, 2);
});

test("updatePlugins updates untouched builtin v2 baseline from remote release", async (t) => {
  const baseline = BUILTIN_PLUGIN_PRESETS.find(
    (preset) => preset.id === "douyin",
  )!;
  const baselineText = JSON.stringify(baseline, null, 2) + "\n";
  const next = structuredClone(baseline);
  next.version = "2.1.0";
  next.keywords = {
    ...next.keywords,
    publishButtons: ["发布", "立即发布"],
  };
  next.publish.steps = [
    { action: "wait", ms: 10 },
    {
      id: "submit",
      action: "click",
      phase: "submit",
      selector: "button.publish",
    },
  ];
  const nextText = JSON.stringify(next, null, 2) + "\n";
  const h = await makeHarness(t, {
    files: { "douyin.json": baselineText },
    presets: BUILTIN_PLUGIN_PRESETS,
    remote: {
      plugins: [
        {
          id: "douyin",
          version: "2.1.0",
          text: nextText,
          notes: "内置平台 v2 配方更新",
        },
      ],
    },
  });

  const checked = await h.service.checkUpdates();
  assert.equal(checked.ok, true);
  assert.equal(checked.updates, 1);
  assert.equal(checked.items[0].id, "douyin");
  assert.equal(checked.items[0].status, "update");
  assert.equal(checked.items[0].installedFile, "douyin.json");
  assert.equal(checked.items[0].installedVersion, "2.0.0");
  assert.equal(checked.items[0].latestVersion, "2.1.0");
  assert.equal(checked.items[0].notes, "内置平台 v2 配方更新");

  const updated = await h.service.updatePlugins(["douyin"]);
  assert.equal(updated.ok, true);
  assert.equal(updated.items.length, 1);
  assert.equal(updated.items[0].status, "updated");
  assert.equal(updated.items[0].fromVersion, "2.0.0");
  assert.equal(updated.items[0].toVersion, "2.1.0");
  assert.equal(await h.readPluginFile("douyin.json"), nextText);
  assert.equal(h.reloadCalls, 1);
  const backups = await h.listBackups();
  assert.ok(backups.some((name) => name.startsWith("douyin-2.0.0-")));
  const state = await h.readState();
  const record = state.records.find((item) => item.id === "douyin");
  assert.equal(record?.version, "2.1.0");
  assert.equal(record?.sha256, sha256Hex(nextText));
  assert.equal(record?.tag, "plugins-2026.12.23");

  const checkedAgain = await h.service.checkUpdates();
  assert.equal(checkedAgain.ok, true);
  assert.equal(checkedAgain.updates, 0);
  assert.equal(checkedAgain.items[0].status, "up-to-date");
});

test("updatePlugins rejects non-v2 remote file for builtin platform", async (t) => {
  const baseline = BUILTIN_PLUGIN_PRESETS.find(
    (preset) => preset.id === "douyin",
  )!;
  const baselineText = JSON.stringify(baseline, null, 2) + "\n";
  const legacyText = v1Plugin("douyin", "抖音", "2.1.0");
  const h = await makeHarness(t, {
    files: { "douyin.json": baselineText },
    presets: BUILTIN_PLUGIN_PRESETS,
    remote: {
      plugins: [{ id: "douyin", version: "2.1.0", text: legacyText }],
    },
  });

  const checked = await h.service.checkUpdates();
  assert.equal(checked.items[0].status, "update");

  const updated = await h.service.updatePlugins(["douyin"]);
  assert.equal(updated.ok, false);
  assert.equal(updated.items[0].status, "failed");
  assert.match(updated.items[0].message, /内置平台插件必须使用 v2 清单格式/);
  assert.equal(await h.readPluginFile("douyin.json"), baselineText);
  assert.equal(h.reloadCalls, 0);
  assert.deepEqual(await h.listBackups(), []);
  await assert.rejects(fs.readFile(h.stateFile, "utf8"));
});

test("checkUpdates skips untracked builtin v1 override by default", async (t) => {
  const baseline = BUILTIN_PLUGIN_PRESETS.find(
    (preset) => preset.id === "douyin",
  )!;
  const legacyText = v1Plugin("douyin", "抖音", "1.0.0");
  const next = structuredClone(baseline);
  next.version = "2.1.0";
  const nextText = JSON.stringify(next, null, 2) + "\n";
  const h = await makeHarness(t, {
    files: { "douyin.json": legacyText },
    presets: BUILTIN_PLUGIN_PRESETS,
    remote: {
      plugins: [{ id: "douyin", version: "2.1.0", text: nextText }],
    },
  });

  const checked = await h.service.checkUpdates();
  assert.equal(checked.ok, true);
  assert.equal(checked.updates, 0);
  assert.equal(checked.items[0].status, "skipped");
  assert.equal(checked.items[0].skipReason, "untracked");

  const updated = await h.service.updatePlugins(["douyin"]);
  assert.equal(updated.ok, false);
  assert.equal(updated.items[0].status, "skipped");
  assert.equal(await h.readPluginFile("douyin.json"), legacyText);
  assert.equal(h.reloadCalls, 0);
});

test("checkUpdates and updatePlugins surface network, feed and index errors", async (t) => {
  await t.test("network error", async (st) => {
    const h = await makeHarness(st, { fetchError: "connect ECONNREFUSED" });
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, false);
    assert.equal(checked.error, "connect ECONNREFUSED");
    assert.equal(checked.message, "检查插件更新失败：connect ECONNREFUSED");
    assert.equal(checked.updates, 0);
    assert.deepEqual(checked.items, []);
    const updated = await h.service.updatePlugins();
    assert.equal(updated.ok, false);
    assert.equal(updated.message, "更新插件失败：connect ECONNREFUSED");
    assert.deepEqual(updated.items, []);
  });

  await t.test("plugin repository missing", async (st) => {
    const h = await makeHarness(st);
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, false);
    assert.equal(checked.unavailable, true);
    assert.match(checked.error ?? "", /插件仓库尚未创建或尚未发布插件版本/);
    assert.match(checked.message, /插件仓库尚未创建或尚未发布插件版本/);
    assert.match(checked.message, /dawn-zeta\/MultiPublish-Plugins/);
    assert.match(checked.message, /plugins-/);
    assert.match(checked.message, /index\.json/);
    assert.doesNotMatch(checked.message, /检查插件更新失败/);
    assert.equal(checked.updates, 0);
    assert.deepEqual(checked.items, []);
    const updated = await h.service.updatePlugins();
    assert.equal(updated.ok, false);
    assert.equal(updated.unavailable, true);
    assert.equal(updated.message, checked.message);
    assert.deepEqual(updated.items, []);
  });

  await t.test("no stable plugin release", async (st) => {
    const h = await makeHarness(st, {
      remote: { plugins: [], feedTags: ["v0.2.0", "plugins-2026.12.24-beta"] },
    });
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, false);
    assert.equal(checked.unavailable, true);
    assert.match(checked.error ?? "", /插件仓库尚未创建或尚未发布插件版本/);
    assert.match(checked.message, /插件仓库尚未创建或尚未发布插件版本/);
    assert.match(checked.message, /plugins-/);
    assert.doesNotMatch(checked.message, /检查插件更新失败/);
    const updated = await h.service.updatePlugins();
    assert.equal(updated.ok, false);
    assert.equal(updated.unavailable, true);
    assert.equal(updated.message, checked.message);
  });

  await t.test("plugin release missing index.json", async (st) => {
    const h = await makeHarness(st, {
      remote: { plugins: [], omitIndex: true },
    });
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, false);
    assert.equal(checked.unavailable, undefined);
    assert.match(checked.message, /缺少索引文件 index\.json/);
    assert.match(checked.message, /plugins-2026\.12\.23/);
    assert.match(checked.message, /index\.json 与各插件 JSON 文件/);
  });

  await t.test("invalid index", async (st) => {
    const h = await makeHarness(st, {
      remote: { plugins: [], indexOverride: "{}" },
    });
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, false);
    assert.match(checked.message, /插件索引校验失败/);
  });

  await t.test("corrupted state file is treated as empty", async (st) => {
    const h = await makeHarness(st, {
      files: { "tracked-b.json": v1Plugin("tracked-b", "跟踪 B", "1.0.0") },
      state: "{broken json",
      remote: {
        plugins: [
          {
            id: "tracked-b",
            version: "1.1.0",
            text: v1Plugin("tracked-b", "跟踪 B", "1.1.0"),
          },
        ],
      },
    });
    const checked = await h.service.checkUpdates();
    assert.equal(checked.ok, true);
    assert.equal(checked.updates, 0);
    assert.equal(checked.items[0].status, "skipped");
    assert.equal(checked.items[0].skipReason, "untracked");
  });
});
