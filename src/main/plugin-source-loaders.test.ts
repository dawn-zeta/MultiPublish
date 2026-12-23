import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test, { type TestContext } from "node:test";
import { spawnSync } from "node:child_process";
import { loadPluginSource } from "./plugin-source-loaders.ts";
import { sha256Hex } from "./plugin-update.ts";

const execFileAsync = promisify(execFile);
const gitAvailable = spawnSync("git", ["--version"], { windowsHide: true }).status === 0;

function v1Plugin(
  id: string,
  name: string,
  version?: string,
): string {
  const base: Record<string, unknown> = {
    id,
    name,
    color: "#3366ff",
    homeUrl: "https://example.com/",
    publishUrl: "https://example.com/upload",
    contentTypes: ["video"],
    publish: { steps: [{ action: "wait", ms: 10 }] },
  };
  if (version !== undefined) base.version = version;
  return JSON.stringify(base, null, 2) + "\n";
}

function loaderOptions(root: string) {
  return {
    fetchText: async () => {
      throw new Error("不应通过 fetch 访问本地/Git 插件库");
    },
    officialRepo: "dawn-zeta/MultiPublish-Plugins",
    gitCacheDir: path.join(root, "git-cache"),
  };
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args],
    {
      cwd,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
      },
    },
  );
}

test("本地插件库：存在 index.json 时按索引读取", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-local-index-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "repo");
  await fs.mkdir(dir, { recursive: true });
  const text = v1Plugin("custom-one", "自建一", "1.0.0");
  await fs.writeFile(path.join(dir, "custom-one.json"), text, "utf8");
  await fs.writeFile(
    path.join(dir, "index.json"),
    JSON.stringify({
      schemaVersion: 1,
      plugins: [
        {
          id: "custom-one",
          version: "1.0.0",
          file: "custom-one.json",
          sha256: sha256Hex(text),
          engine: "^2.0.0",
          notes: "本地索引",
        },
      ],
    }),
    "utf8",
  );
  const source = {
    id: "src-local",
    name: "本地仓库",
    type: "local" as const,
    location: dir,
  };
  const loaded = await loadPluginSource(source, loaderOptions(root));
  if (!loaded.ok) assert.fail(loaded.error);
  assert.equal(loaded.library.revision, "local");
  assert.equal(loaded.library.tag, undefined);
  assert.deepEqual(
    loaded.library.index.plugins.map((entry) => entry.id),
    ["custom-one"],
  );
  assert.equal(
    await loaded.library.readPlugin(loaded.library.index.plugins[0]),
    text,
  );
});

test("本地插件库：没有 index.json 时扫描合法且声明 version 的插件 JSON", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-local-scan-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "repo");
  await fs.mkdir(dir, { recursive: true });
  const goodA = v1Plugin("good-a", "合法 A", "1.0.0");
  const goodB = v1Plugin("good-b", "合法 B", "2.0.0");
  await fs.writeFile(path.join(dir, "good-a.json"), goodA, "utf8");
  await fs.writeFile(path.join(dir, "good-b.json"), goodB, "utf8");
  await fs.writeFile(path.join(dir, "no-version.json"), v1Plugin("no-version", "无版本"), "utf8");
  await fs.writeFile(path.join(dir, "broken.json"), "{not json", "utf8");
  await fs.writeFile(
    path.join(dir, "builtin-v1.json"),
    v1Plugin("douyin", "内置旧版", "1.0.0"),
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "z-duplicate-a.json"),
    v1Plugin("good-a", "重复 A", "9.9.9"),
    "utf8",
  );
  const loaded = await loadPluginSource(
    {
      id: "src-scan",
      name: "扫描目录",
      type: "local",
      location: dir,
    },
    loaderOptions(root),
  );
  if (!loaded.ok) assert.fail(loaded.error);
  const entries = loaded.library.index.plugins;
  assert.deepEqual(
    entries.map((entry) => [entry.id, entry.version, entry.file]),
    [
      ["good-a", "1.0.0", "good-a.json"],
      ["good-b", "2.0.0", "good-b.json"],
    ],
  );
  assert.equal(entries[0].sha256, sha256Hex(goodA));
  assert.equal(entries[0].engine, "^2.0.0");
  assert.equal(await loaded.library.readPlugin(entries[1]), goodB);
});

test("本地插件库：缺失目录、非目录、无效索引给出明确错误", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-local-errors-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const missing = await loadPluginSource(
    { id: "src-a", name: "A", type: "local", location: path.join(root, "nope") },
    loaderOptions(root),
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.error, /目录不存在/);

  const filePath = path.join(root, "file.txt");
  await fs.writeFile(filePath, "x", "utf8");
  const notDir = await loadPluginSource(
    { id: "src-b", name: "B", type: "local", location: filePath },
    loaderOptions(root),
  );
  assert.equal(notDir.ok, false);
  if (!notDir.ok) assert.match(notDir.error, /不是目录/);

  const badDir = path.join(root, "bad");
  await fs.mkdir(badDir, { recursive: true });
  await fs.writeFile(path.join(badDir, "index.json"), "{}", "utf8");
  const invalid = await loadPluginSource(
    { id: "src-c", name: "C", type: "local", location: badDir },
    loaderOptions(root),
  );
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.error, /插件索引校验失败/);

  const emptyDir = path.join(root, "empty");
  await fs.mkdir(emptyDir, { recursive: true });
  const empty = await loadPluginSource(
    { id: "src-d", name: "D", type: "local", location: emptyDir },
    loaderOptions(root),
  );
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.error, /没有 index\.json，也没有可导入的插件 JSON/);
});

test("Git 插件库：浅克隆、保留原始换行、拉取更新并校验 index.json", async (t) => {
  if (!gitAvailable) {
    t.skip("当前环境未安装 Git");
    return;
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-git-source-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  await fs.mkdir(repo, { recursive: true });
  await git(repo, ["init", "-q"]);

  const writeRelease = async (version: string, label: string) => {
    const text = v1Plugin("git-plugin", label, version).replace(/\n/g, "\r\n");
    await fs.writeFile(path.join(repo, "git-plugin.json"), text, "utf8");
    await fs.writeFile(
      path.join(repo, "index.json"),
      JSON.stringify({
        schemaVersion: 1,
        plugins: [
          {
            id: "git-plugin",
            version,
            file: "git-plugin.json",
            sha256: sha256Hex(text),
            engine: "^2.0.0",
          },
        ],
      }),
      "utf8",
    );
    await git(repo, ["add", "-A"]);
    await git(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "release " + version,
    ]);
    return text;
  };

  const firstText = await writeRelease("1.0.0", "Git 插件一");
  const source = {
    id: "src-git",
    name: "Git 仓库",
    type: "git" as const,
    location: pathToFileURL(repo).toString(),
  };
  const first = await loadPluginSource(source, loaderOptions(root));
  if (!first.ok) assert.fail(first.error);
  assert.match(first.library.tag ?? "", /^git:[0-9a-f]{12}$/);
  assert.match(first.library.revision, /^git:[0-9a-f]{40}$/);
  assert.equal(
    await first.library.readPlugin(first.library.index.plugins[0]),
    firstText,
  );

  const secondText = await writeRelease("1.1.0", "Git 插件二");
  const second = await loadPluginSource(source, loaderOptions(root));
  if (!second.ok) assert.fail(second.error);
  assert.equal(second.library.index.plugins[0].version, "1.1.0");
  assert.equal(
    await second.library.readPlugin(second.library.index.plugins[0]),
    secondText,
  );

  const noIndexRepo = path.join(root, "no-index");
  await fs.mkdir(noIndexRepo, { recursive: true });
  await git(noIndexRepo, ["init", "-q"]);
  await fs.writeFile(path.join(noIndexRepo, "a.txt"), "x", "utf8");
  await git(noIndexRepo, ["add", "-A"]);
  await git(noIndexRepo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "init",
  ]);
  const missing = await loadPluginSource(
    {
      id: "src-git-missing",
      name: "缺少索引",
      type: "git",
      location: pathToFileURL(noIndexRepo).toString(),
    },
    loaderOptions(root),
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.match(missing.error, /缺少 index\.json/);
});

test("Git 插件库：不存在的仓库返回友好错误", async (t) => {
  if (!gitAvailable) {
    t.skip("当前环境未安装 Git");
    return;
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-git-missing-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const result = await loadPluginSource(
    {
      id: "src-git-404",
      name: "不存在",
      type: "git",
      location: pathToFileURL(path.join(root, "missing-repo")).toString(),
    },
    loaderOptions(root),
  );
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.match(result.error, /Git 仓库不存在|Git 操作失败|无法连接/);
  }
});
