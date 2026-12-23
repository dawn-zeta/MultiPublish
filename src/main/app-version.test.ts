import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import test from "node:test";
import { APP_VERSION } from "./app-version.ts";

test("应用版本号与 package.json 发布版本一致", async () => {
  const raw = await fs.readFile(
    path.resolve(import.meta.dirname, "../../package.json"),
    "utf8",
  );
  const pkg = JSON.parse(raw) as { version?: string };
  assert.ok(pkg.version, "package.json 缺少 version");
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_VERSION, pkg.version);
});
