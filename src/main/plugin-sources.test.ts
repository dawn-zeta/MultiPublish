import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createPluginSourceStore,
  normalizeGitHubSource,
  normalizeGitSource,
  normalizeLocalSource,
} from "./plugin-sources.ts";

test("normalizeGitHubSource 支持 owner/repo 与 GitHub 链接", () => {
  assert.equal(normalizeGitHubSource("demo/plugins"), "demo/plugins");
  assert.equal(
    normalizeGitHubSource("https://github.com/demo/plugins"),
    "demo/plugins",
  );
  assert.equal(
    normalizeGitHubSource("https://github.com/demo/plugins.git"),
    "demo/plugins",
  );
  assert.equal(
    normalizeGitHubSource("github.com/demo/plugins/"),
    "demo/plugins",
  );
  assert.throws(
    () => normalizeGitHubSource("https://user:token@github.com/demo/plugins"),
    /不能包含账号密码或令牌/,
  );
  assert.throws(
    () => normalizeGitHubSource("https://gitlab.com/demo/plugins"),
    /必须指向 github\.com/,
  );
  assert.throws(
    () => normalizeGitHubSource("https://github.com/demo/plugins/tree/main"),
    /owner\/repo/,
  );
  assert.throws(
    () => normalizeGitHubSource("https://github.com/../plugins"),
    /名称不合法|owner\/repo/,
  );
});

test("normalizeGitSource 支持常见协议并拒绝地址内嵌凭据", () => {
  assert.equal(
    normalizeGitSource("https://example.com/plugins.git/"),
    "https://example.com/plugins.git",
  );
  assert.equal(
    normalizeGitSource("ssh://git@example.com/demo/plugins.git"),
    "ssh://git@example.com/demo/plugins.git",
  );
  assert.equal(
    normalizeGitSource("git@example.com:demo/plugins.git"),
    "git@example.com:demo/plugins.git",
  );
  assert.equal(normalizeGitSource("file:///C:/plugins/repo"), "file:///C:/plugins/repo");
  assert.throws(
    () => normalizeGitSource("https://user:pass@example.com/demo/plugins.git"),
    /不能包含密码或令牌/,
  );
  assert.throws(
    () => normalizeGitSource("https://token@example.com/demo/plugins.git"),
    /不能包含账号或令牌/,
  );
  assert.throws(
    () => normalizeGitSource("ftp://example.com/demo/plugins.git"),
    /仅支持/,
  );
  assert.throws(
    () => normalizeGitSource("https://example.com/repo\n--upload-pack=evil"),
    /非法字符/,
  );
});

test("normalizeLocalSource 解析为绝对路径并去除首尾引号", () => {
  assert.equal(normalizeLocalSource('"./plugins"'), path.resolve("./plugins"));
  assert.throws(() => normalizeLocalSource("   "), /请填写本地插件库目录/);
  assert.throws(() => normalizeLocalSource("bad\u0000path"), /非法字符/);
});

test("插件库存储：官方内置、新增去重、持久化与移除", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-sources-store-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "plugin-sources.json");
  const now = () => new Date("2026-12-23T09:00:00Z");
  const store = createPluginSourceStore({
    file,
    officialRepo: "dawn-zeta/MultiPublish-Plugins",
    now,
  });
  const initial = await store.list();
  assert.equal(initial.length, 1);
  assert.deepEqual(initial[0], {
    id: "official",
    name: "官方插件库",
    type: "github",
    location: "dawn-zeta/MultiPublish-Plugins",
    builtin: true,
  });
  await assert.rejects(
    store.add({ type: "github", location: "dawn-zeta/MultiPublish-Plugins" }),
    /插件库已存在：官方插件库/,
  );
  await assert.rejects(
    store.add({ type: "git", location: "https://u:p@example.com/x.git" }),
    /不能包含密码或令牌/,
  );
  await assert.rejects(store.add({ type: "unknown", location: "x" }), /类型仅支持/);

  const github = await store.add({
    type: "github",
    location: "https://github.com/demo/plugins.git",
  });
  assert.equal(github.id.startsWith("src-"), true);
  assert.equal(github.location, "demo/plugins");
  assert.equal(github.addedAt, "2026-12-23T09:00:00.000Z");
  await assert.rejects(
    store.add({ type: "github", location: "demo/plugins" }),
    /插件库已存在：demo\/plugins/,
  );
  const localDir = path.join(root, "my-plugins");
  const local = await store.add({
    type: "local",
    name: "  自建插件  ",
    location: localDir,
  });
  assert.equal(local.name, "自建插件");
  assert.equal(local.location, path.resolve(localDir));
  await assert.rejects(
    store.add({ type: "local", name: "x".repeat(41), location: path.join(root, "other") }),
    /不能超过 40/,
  );

  const reloaded = createPluginSourceStore({
    file,
    officialRepo: "dawn-zeta/MultiPublish-Plugins",
  });
  const listed = await reloaded.list();
  assert.deepEqual(
    listed.map((source) => [source.id, source.type, source.location]),
    [
      ["official", "github", "dawn-zeta/MultiPublish-Plugins"],
      [github.id, "github", "demo/plugins"],
      [local.id, "local", path.resolve(localDir)],
    ],
  );
  assert.equal((await reloaded.get(github.id))?.name, "demo/plugins");
  await assert.rejects(reloaded.remove("official"), /官方插件库不可移除/);
  await assert.rejects(reloaded.remove("src-missing"), /插件库不存在/);
  await reloaded.remove(github.id);
  assert.deepEqual(
    (await reloaded.list()).map((source) => source.id),
    ["official", local.id],
  );
});

test("损坏或含非法条目的插件库配置回退为仅官方插件库", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "mp-sources-corrupt-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "plugin-sources.json");
  const store = createPluginSourceStore({
    file,
    officialRepo: "dawn-zeta/MultiPublish-Plugins",
  });
  await fs.writeFile(file, "{broken", "utf8");
  assert.equal((await store.list()).length, 1);
  await fs.writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      sources: [
        { id: "legacy", name: "bad", type: "github", location: "a/b" },
        { id: "src-ok", name: "OK", type: "github", location: "a/b" },
        { id: "src-bad", name: "Bad", type: "git", location: "https://u:p@x.com/a.git" },
      ],
    }),
    "utf8",
  );
  const listed = await store.list();
  assert.deepEqual(
    listed.map((source) => source.id),
    ["official", "src-ok"],
  );
});
