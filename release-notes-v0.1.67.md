# MultiPublish v0.1.67

相对 v0.1.65 的功能版本，包含插件配置接入机制与检查更新功能。

**安装包**：`MultiPublish-Setup-0.1.67.exe`（Windows x64，约 114 MB）

---

## 新增：平台接入改为插件配置

内置 7 个平台（抖音、快手、小红书、头条号、视频号、哔哩哔哩、企鹅号）保持原有深度适配逻辑不变；其他视频平台无需改代码、无需重新打包，只需在插件目录放入 JSON 插件即可接入。

- 插件目录：`%APPDATA%\multipublish\plugins`，可在「添加账号」弹窗底部查看路径、打开目录、查看加载错误并「刷新插件列表」。
- 插件清单包含平台基础信息、登录态判定 `login`、发布配方 `publish.steps`（`waitFor` / `wait` / `waitUrl` / `goto` / `upload` / `fill` / `click` / `check` / `assertText` / `evaluate`）与作品管理页验真 `verify`。
- 引擎支持穿透 shadow DOM 查找元素、CDP 真实鼠标点击、CDP 注入上传文件、React 受控输入填充，发布后到作品管理页按标题轮询验真。
- 自定义平台账号可正常添加、登录、发布并持久化；自定义插件暂不支持定时发布（遇到定时草稿会明确失败提示，不会误按立即发布发出）。
- 详细字段说明与完整示例见仓库 `docs/plugins.md`。

## 新增：检查更新

- 顶栏新增「检查更新」按钮，调用 GitHub Releases API 对比当前版本与最新 Release。
- 有新版本时弹出更新说明，展示安装包文件名与大小，可点击「打开下载页」跳转 GitHub Release；已是最新版本时给出提示。
- 网络异常或超时（15 秒）会返回中文错误提示，不会影响正常使用。
- 更新源指向 `dawn-zeta/MultiPublish` 的最新 Release。

## 其他

- 设置数据校验放宽为插件 ID 规则，自定义平台账号与任务记录可正常加载。
- 修复 `browser-manager.ts` 中抖音 toast 判定处的一处隐式 `any`，类型检查通过。
- 新增插件配置校验与检查更新解析的单元测试（`npm test`）。

---

完整提交记录见 [v0.1.65...v0.1.67](https://github.com/dawn-zeta/MultiPublish/compare/v0.1.65...v0.1.67)。
