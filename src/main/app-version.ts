import packageJson from "../../package.json" with { type: "json" };

/**
 * 应用版本号统一取自 package.json：未打包运行（electron . / electron-vite dev）时
 * app.getVersion() 会返回 Electron 自身的版本号，不能用于界面展示和更新比较。
 */
export const APP_VERSION: string = String(packageJson.version ?? "").trim();
