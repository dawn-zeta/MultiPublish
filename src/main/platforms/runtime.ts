import { app } from "electron";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PlatformRuntime } from "./types.ts";
import { sleep } from "./utils.ts";

export const writeBrowserLog = async (message: string) => {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  await fs
    .appendFile(
      path.join(app.getPath("logs"), "multipublish-browser.log"),
      line,
    )
    .catch(() => undefined);
};

export const platformRuntime: PlatformRuntime = {
  sleep,
  log: writeBrowserLog,
};
