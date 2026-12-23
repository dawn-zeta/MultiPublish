import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { builtinPlatformIds } from "../shared/platforms.ts";
import type { PluginSourceInfo } from "../shared/types.ts";
import { parsePluginText } from "./plugin-config.ts";
import { createPluginSourceLoader } from "./plugin-source-loaders.ts";
import { createPluginSourceStore } from "./plugin-sources.ts";
import {
  createPluginUpdateService,
  type PluginUpdateSnapshot,
} from "./plugin-update-service.ts";
import { sha256Hex } from "./plugin-update.ts";

function pluginText(id: string, name: string, version: string): string {
  return (
    JSON.stringify(
      {
        id,
        name,
        version,
        color: "#3366ff",
        homeUrl: "https://example.com/",
        publishUrl: "https://example.com/upload",
        contentTypes: ["video"],
        publish: { steps: [{ action: "wait", ms: 10 }] },
      },
      null,
      2,
    ) + "\n"
  );
}

interface IndexedPlugin {
  id: string;
  name: string;
  version: string;
  file?: string;
  schemaVersion?: number;
}

async function publishLocalIndex(
  dir: string,
  plugins: Array<IndexedPlugin & { shaOverride?: string; idOverride?: string }>,
): Promise<Record<string, string>> {
  await fs.mkdir(dir, { recursive: true });
  const texts: Record<string, string> = {};
  const indexPlugins = [];
  for (const item of plugins) {
    const file = item.file ?? `${item.id}.json`;
    const text = pluginText(item.id, item.name, item.version);
    texts[item.id] = text;
    await fs.writeFile(path.join(dir, file), text, "utf8");
    indexPlugins.push({
      id: item.idOverride ?? item.id,
      version: item.version,
      file,
      sha256: item.shaOverride ?? sha256Hex(text),
      engine: "^2.0.0",
    });
  }
  await fs.writeFile(
    path.join(dir, "index.json"),
    JSON.stringify({ schemaVersion: 1, plugins: indexPlugins }, null, 2) + "\n",
    "utf8",
  );
  return texts;
}

async function createHarness(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-source-import-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const pluginDir = path.join(root, "plugins");
  const sourceDir = path.join(root, "source");
  const backupDir = path.join(root, "backups");
  const stateFile = path.join(root, "plugin-updates.json");
  const sourcesFile = path.join(root, "plugin-sources.json");
  await fs.mkdir(pluginDir, { recursive: true });
  await fs.mkdir(sourceDir, { recursive: true });

  const store = createPluginSourceStore({
    file: sourcesFile,
    officialRepo: "demo/plugins",
    now: () => new Date("2026-12-23T10:00:00.000Z"),
  });
  const fetchText = async (url: string) => {
    throw new Error("不应发起网络请求：" + url);
  };
  const loadSource = createPluginSourceLoader({
    fetchText,
    officialRepo: "demo/plugins",
    gitCacheDir: path.join(root, "git-cache"),
  });

  const scan = async (): Promise<PluginUpdateSnapshot> => {
    const plugins: PluginUpdateSnapshot["plugins"] = [];
    const entries = await fs.readdir(pluginDir).catch(() => [] as string[]);
    for (const file of entries.filter((name) => name.endsWith(".json"))) {
      let text: string;
      try {
        text = await fs.readFile(path.join(pluginDir, file), "utf8");
      } catch {
        continue;
      }
      const parsed = parsePluginText(text, builtinPlatformIds);
      if (!parsed.ok) continue;
      plugins.push({
        file,
        id: parsed.plugin.id,
        name: parsed.plugin.name,
        version: parsed.plugin.version,
      });
    }
    return { plugins, builtins: [] };
  };

  let snapshot = await scan();
  let reloadImpl = async (): Promise<PluginUpdateSnapshot> => {
    snapshot = await scan();
    return snapshot;
  };

  const source = await store.add({
    type: "local",
    name: "自建插件库",
    location: sourceDir,
  });

  const service = createPluginUpdateService({
    pluginDir,
    stateFile,
    backupDir,
    fetchText,
    getSnapshot: () => snapshot,
    reload: () => reloadImpl(),
    now: () => new Date("2026-12-23T10:00:00.000Z"),
    sourceStore: store,
    loadSource,
  });

  return {
    root,
    pluginDir,
    sourceDir,
    backupDir,
    stateFile,
    store,
    source,
    service,
    setReload: (fn: () => Promise<PluginUpdateSnapshot>) => {
      reloadImpl = fn;
    },
  };
}

async function readStateRecords(stateFile: string) {
  const raw = JSON.parse(await fs.readFile(stateFile, "utf8")) as {
    records: Array<{
      id: string;
      file: string;
      version: string;
      sha256: string;
      sourceId: string;
    }>;
  };
  return raw.records;
}

test("本地插件库：检查可导入项、导入、升级与其他来源隔离", async (t) => {
  const h = await createHarness(t);
  const firstText = await publishLocalIndex(h.sourceDir, [
    { id: "alpha", name: "Alpha 插件", version: "1.0.0" },
  ]);

  const firstCheck = await h.service.checkUpdates(h.source.id);
  assert.equal(firstCheck.ok, true);
  assert.equal(firstCheck.sourceId, h.source.id);
  assert.equal(firstCheck.sourceName, "自建插件库");
  assert.equal(firstCheck.tag, undefined);
  const alpha = firstCheck.items.find((item) => item.id === "alpha");
  assert.equal(alpha?.status, "available");
  assert.equal(alpha?.latestVersion, "1.0.0");
  assert.equal(firstCheck.updates, 0);
  assert.equal(firstCheck.message, "发现 1 个插件可导入");

  const imported = await h.service.importPlugins(["alpha"], h.source.id);
  assert.equal(imported.ok, true);
  assert.equal(imported.imported, 1);
  assert.equal(imported.items[0].status, "imported");
  assert.equal(
    imported.items[0].message,
    "已导入插件文件：alpha.json（来源：自建插件库）",
  );
  assert.equal(
    await fs.readFile(path.join(h.pluginDir, "alpha.json"), "utf8"),
    firstText.alpha,
  );
  const afterImport = await readStateRecords(h.stateFile);
  assert.equal(afterImport.length, 1);
  assert.equal(afterImport[0].sourceId, h.source.id);
  assert.equal(afterImport[0].file, "alpha.json");
  assert.equal(afterImport[0].version, "1.0.0");
  assert.equal(afterImport[0].sha256, sha256Hex(firstText.alpha));

  const afterCheck = await h.service.checkUpdates(h.source.id);
  assert.equal(
    afterCheck.items.find((item) => item.id === "alpha")?.status,
    "up-to-date",
  );
  assert.equal(afterCheck.message, "未发现可更新的插件");
  const importAgain = await h.service.importPlugins(["alpha"], h.source.id);
  assert.equal(importAgain.ok, true);
  assert.equal(importAgain.items[0].status, "skipped");
  assert.match(importAgain.items[0].message, /已安装且已是最新版本/);

  const secondText = await publishLocalIndex(h.sourceDir, [
    { id: "alpha", name: "Alpha 插件", version: "1.1.0" },
  ]);
  const updateCheck = await h.service.checkUpdates(h.source.id);
  const updateItem = updateCheck.items.find((item) => item.id === "alpha");
  assert.equal(updateItem?.status, "update");
  assert.equal(updateItem?.installedVersion, "1.0.0");
  assert.equal(updateItem?.latestVersion, "1.1.0");
  assert.equal(updateCheck.updates, 1);
  assert.equal(updateCheck.message, "发现 1 个插件可更新");

  const importUpdate = await h.service.importPlugins(["alpha"], h.source.id);
  assert.equal(importUpdate.ok, false);
  assert.equal(importUpdate.imported, 0);
  assert.equal(importUpdate.items[0].status, "skipped");
  assert.match(importUpdate.items[0].message, /请使用更新功能/);

  const updated = await h.service.updatePlugins(["alpha"], h.source.id);
  assert.equal(updated.ok, true);
  assert.equal(updated.items[0].status, "updated");
  assert.equal(updated.items[0].toVersion, "1.1.0");
  assert.equal(
    await fs.readFile(path.join(h.pluginDir, "alpha.json"), "utf8"),
    secondText.alpha,
  );
  const backups = await fs.readdir(h.backupDir);
  assert.equal(backups.length, 1);
  const afterUpdate = await readStateRecords(h.stateFile);
  assert.equal(afterUpdate[0].version, "1.1.0");
  assert.equal(afterUpdate[0].sourceId, h.source.id);

  const secondSourceDir = path.join(h.root, "source-2");
  await publishLocalIndex(secondSourceDir, [
    { id: "alpha", name: "Alpha 插件", version: "2.0.0" },
  ]);
  const secondSource = await h.store.add({
    type: "local",
    name: "第二插件库",
    location: secondSourceDir,
  });
  const otherCheck = await h.service.checkUpdates(secondSource.id);
  const otherItem = otherCheck.items.find((item) => item.id === "alpha");
  assert.equal(otherItem?.status, "skipped");
  assert.equal(otherItem?.skipReason, "other-source");
  assert.match(otherItem?.skipMessage ?? "", /来自其他插件库/);
  assert.match(otherItem?.skipMessage ?? "", new RegExp(h.source.id));

  const otherImport = await h.service.importPlugins(["alpha"], secondSource.id);
  assert.equal(otherImport.ok, false);
  assert.equal(otherImport.imported, 0);
  assert.equal(otherImport.items[0].status, "skipped");
  assert.match(otherImport.items[0].message, /来自其他插件库/);
  const otherUpdate = await h.service.updatePlugins(["alpha"], secondSource.id);
  assert.equal(otherUpdate.ok, false);
  assert.equal(otherUpdate.items[0].status, "skipped");
  assert.equal(
    await fs.readFile(path.join(h.pluginDir, "alpha.json"), "utf8"),
    secondText.alpha,
  );
});

test("导入校验：SHA 不一致、id 不一致与内置平台 v1 均不写入文件", async (t) => {
  const h = await createHarness(t);
  await publishLocalIndex(h.sourceDir, [
    {
      id: "bad-sha",
      name: "坏校验",
      version: "1.0.0",
      shaOverride: "0".repeat(64),
    },
    {
      id: "bad-id",
      name: "坏 ID",
      version: "1.0.0",
      idOverride: "index-id",
    },
  ]);
  await fs.writeFile(
    path.join(h.sourceDir, "douyin.json"),
    pluginText("douyin", "旧内置", "1.0.0"),
    "utf8",
  );
  const douyinText = pluginText("douyin", "旧内置", "1.0.0");
  const index = JSON.parse(
    await fs.readFile(path.join(h.sourceDir, "index.json"), "utf8"),
  ) as { schemaVersion: number; plugins: Array<Record<string, unknown>> };
  index.plugins.push({
    id: "douyin",
    version: "1.0.0",
    file: "douyin.json",
    sha256: sha256Hex(douyinText),
    engine: "^2.0.0",
  });
  await fs.writeFile(
    path.join(h.sourceDir, "index.json"),
    JSON.stringify(index, null, 2) + "\n",
    "utf8",
  );

  const checked = await h.service.checkUpdates(h.source.id);
  assert.equal(checked.ok, true);
  assert.deepEqual(
    checked.items.map((item) => [item.id, item.status]),
    [
      ["bad-sha", "available"],
      ["index-id", "available"],
      ["douyin", "available"],
    ],
  );

  const run = await h.service.importPlugins(
    ["bad-sha", "index-id", "douyin"],
    h.source.id,
  );
  assert.equal(run.ok, false);
  assert.equal(run.imported, 0);
  const messageOf = (id: string) =>
    run.items.find((item) => item.id === id)?.message ?? "";
  assert.match(messageOf("bad-sha"), /SHA-256 校验失败/);
  assert.match(messageOf("index-id"), /插件 id 不一致/);
  assert.match(messageOf("douyin"), /内置平台插件必须使用 v2 清单格式/);
  assert.deepEqual(await fs.readdir(h.pluginDir), []);
  await assert.rejects(fs.readFile(h.stateFile, "utf8"));
});

test("导入重载失败时移除新文件并且不写入记录", async (t) => {
  const h = await createHarness(t);
  await publishLocalIndex(h.sourceDir, [
    { id: "rollback", name: "回滚插件", version: "1.0.0" },
  ]);
  h.setReload(async () => {
    throw new Error("模拟重载失败");
  });
  const run = await h.service.importPlugins(["rollback"], h.source.id);
  assert.equal(run.ok, false);
  assert.equal(run.imported, 0);
  assert.equal(run.items[0].status, "failed");
  assert.match(run.items[0].message, /重载插件失败，已移除导入文件/);
  assert.deepEqual(await fs.readdir(h.pluginDir), []);
  await assert.rejects(fs.readFile(h.stateFile, "utf8"));
});

test("导入文件重名时自动改名，不覆盖已有文件", async (t) => {
  const h = await createHarness(t);
  await publishLocalIndex(h.sourceDir, [
    { id: "delta", name: "Delta 插件", version: "1.0.0", file: "delta.json" },
  ]);
  const existing = path.join(h.pluginDir, "delta.json");
  await fs.writeFile(existing, "{}", "utf8");
  const run = await h.service.importPlugins(["delta"], h.source.id);
  assert.equal(run.ok, true);
  assert.equal(run.imported, 1);
  assert.equal(run.items[0].message, "已导入插件文件：delta-2.json（来源：自建插件库）");
  assert.equal(await fs.readFile(existing, "utf8"), "{}");
  const records = await readStateRecords(h.stateFile);
  assert.equal(records[0].file, "delta-2.json");
  const parsed = parsePluginText(
    await fs.readFile(path.join(h.pluginDir, "delta-2.json"), "utf8"),
    builtinPlatformIds,
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.equal(parsed.plugin.version, "1.0.0");
  const recheck = await h.service.checkUpdates(h.source.id);
  assert.equal(
    recheck.items.find((item) => item.id === "delta")?.status,
    "up-to-date",
  );
});

test("本地加载器可识别任意来源类型的 GitHub 来源走网络加载", async () => {
  const source: PluginSourceInfo = {
    id: "src-gh",
    name: "GitHub 库",
    type: "github",
    location: "demo/plugins",
  };
  const urls: string[] = [];
  const loader = createPluginSourceLoader({
    fetchText: async (url) => {
      urls.push(url);
      throw new Error("模拟网络不可用");
    },
    officialRepo: "demo/plugins",
    gitCacheDir: path.join(os.tmpdir(), "mp-unused-git-cache"),
  });
  const result = await loader(source);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /模拟网络不可用/);
  assert.equal(
    urls[0],
    "https://github.com/demo/plugins/releases.atom",
  );
});
