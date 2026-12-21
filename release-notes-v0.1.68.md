# MultiPublish v0.1.68

相对 v0.1.67 的修复与重构版本。

**安装包**：`MultiPublish-Setup-0.1.68.exe`（Windows x64，约 114 MB）

---

## 修复：检查更新一直返回 403

- 原因：检查更新调用 GitHub REST API（`api.github.com`），未认证接口按 IP 每小时限流 60 次，经代理出口访问时容易触发 `403 rate limit exceeded`。
- 修复：改为主数据源读取 GitHub Releases Atom 订阅（`releases.atom`），不受 API 限流影响；REST API 保留为失败时的兜底，并对 403 给出明确中文提示。
- 解析订阅时自动跳过 `-beta` 等预发布条目，将 HTML 更新说明转为纯文本，并按固定产物名拼出安装包下载地址；有新版本时通过 HEAD 请求获取安装包大小，获取失败不影响更新提示。

## 重构：内置平台统一迁移为插件模块（阶段 1）

- 新增 `src/main/platforms/` 目录，7 个内置平台（抖音、快手、小红书、头条号、视频号、哔哩哔哩、企鹅号）统一到同一插件接口与注册表，平台元数据以 `shared/platforms.ts` 为单一来源。
- 从 `browser-manager.ts` 迁出登录判定、编辑页就绪检测、定时发布、标题与原创验真、B 站上传与页面清理、头条封面注入与清理、微信作品列表录制、小红书发布就绪等待等平台专属逻辑（约 1450 行），`browser-manager.ts` 仅保留会话、窗口与任务编排。
- 发布行为保持与迁移前一致；新增内置平台插件单元测试（`src/main/platforms/platforms.test.ts`）。

## 其他

- 已知问题：B 站定时发布状态检测脚本存在一处原代码遗留的括号错误（被 `catch` 吞掉），为保持行为一致暂未修改，后续单独修复。
- 迁移后 `npm run typecheck`、`npm run build` 通过；`npm test` 除迁移前已存在的微信验真超时用例外全部通过。

---

完整提交记录见 [v0.1.67...v0.1.68](https://github.com/dawn-zeta/MultiPublish/compare/v0.1.67...v0.1.68)。
