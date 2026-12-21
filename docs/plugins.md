# 插件配置指南（新增视频平台）

MultiPublish 内置的 7 个平台（抖音、快手、小红书、头条号、视频号、哔哩哔哩、企鹅号）仍由程序内的深度适配代码驱动；其他平台可以通过**声明式 JSON 插件**接入，无需改代码、无需重新打包。

## 快速上手

1. 打开应用 → **账号管理** → **添加账号**，在弹窗底部点击 **打开插件目录**（默认位于 `%APPDATA%\multipublish\plugins`，不存在会自动创建）。
2. 在目录里新建一个 `*.json` 文件（文件名随意，例如 `my-platform.json`），内容按下面的格式填写。
3. 回到弹窗点击 **刷新插件列表**。加载成功的插件会出现在平台选择区，并带有「插件」标记。
4. 点击插件平台即可打开官方登录页扫码登录，之后在「视频发布 / 图文发布」里像内置平台一样勾选发布。

> 插件目录下的文件由主进程启动时自动读取一次；改完 JSON 后需要在界面点「刷新插件列表」重新加载。解析失败或字段不合法的文件不会加载，错误信息会显示在弹窗底部。

## 插件清单结构

```jsonc
{
  "id": "my-platform",                 // 必填。小写字母开头，2~40 位小写字母/数字/-/_；不能与内置平台重名
  "name": "我的平台",                   // 必填。显示名称，1~30 字符
  "color": "#3366ff",                  // 必填。#RRGGBB 颜色，用于图标
  "homeUrl": "https://creator.example.com/",        // 必填。账号管理页地址
  "publishUrl": "https://creator.example.com/upload", // 必填。发布页地址
  "version": "1.0.0",                  // 可选
  "author": "your-name",               // 可选
  "contentTypes": ["video"],           // 可选。支持的内容类型：video / image_text，默认 ["video"]
  "declareOriginal": false,            // 可选。是否在发布选项里对「声明原创」生效
  "login": { },                        // 可选。登录态判定配置，见下文
  "publish": {                         // 必填
    "steps": [ /* 依次执行的步骤，非空数组 */ ],
    "verify": { },                     // 可选。作品管理页验真配置
    "timeouts": { }                    // 可选。超时配置（毫秒）
  }
}
```

### login：登录态判定

不填时会按 `publishUrl` / `homeUrl` 的域名 + 内置默认登录特征判断，多数平台可直接工作。需要更精确时可配置：

| 字段 | 说明 |
| --- | --- |
| `hosts` | 已登录时应停留的域名数组（如 `["creator.example.com"]`），子域名也匹配；留空取 `homeUrl` / `publishUrl` 的域名 |
| `loggedOutPathPattern` | 未登录 URL 路径正则，默认 `^/(login|passport|signin|auth)(/|$)` |
| `loginSelectors` | 出现任一**可见**元素即视为未登录（登录框 / 二维码） |
| `loggedInSelectors` | 配置后需出现任一可见元素才视为已登录 |
| `loginTextPatterns` | 页面文案命中任一正则即视为未登录 |
| `nameSelectors` | 读取账号昵称的选择器数组（取第一个可见且长度 2~40 的文本） |

### publish.steps：发布步骤

所有步骤按顺序执行；失败的步骤会中止整个发布并记录原因。除 `wait` / `waitUrl` / `goto` / `assertText` / `evaluate` 外，每个步骤都支持 `optional: true`（找不到元素时跳过而不报错）和 `timeout`（毫秒，默认取 `publish.timeouts.default`，兜底 15000）。

| action | 字段 | 说明 |
| --- | --- | --- |
| `waitFor` | `selector` 或 `text`，`exact?`，`timeout?`，`optional?` | 等待元素可见 / 页面出现文本 |
| `wait` | `ms` | 固定等待毫秒数 |
| `waitUrl` | `pattern`（正则字符串），`timeout?` | 等待当前地址命中正则 |
| `goto` | `url` | 打开指定地址（支持模板变量） |
| `upload` | `file`（`video`/`images`/`cover`），`selector?`，`nearText?`，`accept?`（`video`/`image`），`timeout?`，`optional?` | 给页面中的文件输入框设置文件：`video` 取 `mediaPaths[0]`，`images` 取全部素材图，`cover` 取 `coverPath`。`nearText` 表示在包含该文案的区域附近找上传控件 |
| `fill` | `selector` / `placeholder` / `label` 至少一个，`target?`（`input`/`textarea`/`contenteditable`），`text`，`verify?`，`timeout?`，`optional?` | 填写输入框或富文本编辑器（兼容 React 受控组件）；`verify` 默认 `true`，会回读内容校验是否写入成功 |
| `click` | `selector` 或 `text`，`exact?`，`within?`，`waitAfter?`（毫秒），`timeout?`，`optional?` | 点击按钮/链接；`within` 限定在某个容器内按文案查找；优先使用 CDP 真实鼠标事件 |
| `check` | `selector` 或 `text`，`timeout?`，`optional?` | 勾选复选框（按选择器或文案定位） |
| `assertText` | `text`，`timeout?` | 等待页面出现指定文案，否则失败 |
| `evaluate` | `script`，`optional?` | 在页面主文档执行一段 JS，用于特殊交互兜底 |

**模板变量**：`fill.text`、`goto.url` 中可使用 `{{title}}`、`{{description}}`、`{{topics}}`；`{{topics}}` 会把话题数组渲染成 `#标签1 #标签2`。

**元素查找规则**：支持穿透 shadow DOM，`selector` 或 `text` 会在主文档及可见子 frame 中按「最接近目标且面积最小」的可见启用元素定位。

### publish.verify：发布结果确认

自动发布完成后会轮询作品管理页，在页面文本里找到草稿标题才算成功。

| 字段 | 说明 |
| --- | --- |
| `url` | 作品管理页地址。**留空则无法自动确认**，发布后任务返回「待人工确认」 |
| `inputSelector` / `inputPlaceholder` | 可选。作品管理页有搜索框时先填入标题并搜索 |
| `buttonSelector` / `buttonText` | 可选。搜索按钮选择器或文案 |
| `titleTrimLength` | 可选正整数。平台会截断长标题时，只比对标题前 N 个字符 |
| `timeout` / `interval` | 验真总超时与轮询间隔（毫秒），默认取 `timeouts.verify`（兜底 180000）/ 5000 |

如果验真时被重定向到登录页，任务会结束为「待人工确认」并提示重新登录，不会误报成功或失败。

### publish.timeouts

`pageLoad`、`default`、`upload`、`verify`，单位毫秒，均可省略。

## 完整示例

```json
{
  "id": "example-video",
  "name": "示例视频站",
  "color": "#3366ff",
  "homeUrl": "https://creator.example.com/",
  "publishUrl": "https://creator.example.com/upload",
  "version": "1.0.0",
  "author": "demo",
  "contentTypes": ["video"],
  "declareOriginal": true,
  "login": {
    "hosts": ["creator.example.com"],
    "loginSelectors": [".login-panel", ".qrcode-box"],
    "loginTextPatterns": ["扫码登录", "手机号登录"],
    "nameSelectors": [".user-nickname", ".account-name"]
  },
  "publish": {
    "steps": [
      { "action": "waitFor", "selector": "input[type=file]", "timeout": 30000 },
      { "action": "upload", "file": "video", "selector": "input[type=file]", "timeout": 90000 },
      { "action": "waitFor", "text": "上传成功", "timeout": 180000, "optional": true },
      { "action": "fill", "placeholder": "请输入标题", "text": "{{title}}", "timeout": 15000 },
      { "action": "fill", "label": "作品简介", "target": "textarea", "text": "{{description}} {{topics}}" },
      { "action": "upload", "file": "cover", "nearText": "封面", "accept": "image", "optional": true },
      { "action": "click", "text": "声明原创", "optional": true },
      { "action": "click", "text": "立即发布", "waitAfter": 1500 },
      { "action": "waitUrl", "pattern": "/(manage|content|list)", "timeout": 30000, "optional": true },
      { "action": "assertText", "text": "发布成功", "timeout": 10000, "optional": true }
    ],
    "verify": {
      "url": "https://creator.example.com/manage",
      "inputSelector": "input[placeholder*=搜索]",
      "buttonText": "搜索",
      "timeout": 120000,
      "interval": 5000,
      "titleTrimLength": 30
    },
    "timeouts": { "default": 15000, "upload": 90000, "verify": 120000 }
  }
}
```

## 排查与限制

- **插件没出现**：打开「添加账号」弹窗看底部红色错误提示；常见原因是 JSON 语法错误、`id` 与内置平台重名、步骤字段拼写错误或 URL 不是 `http(s)://` 开头。
- **步骤超时**：失败信息会带出是哪个步骤、哪个 `selector` / `text` 没找到，并附带失败瞬间的页面截图（保存在用户数据目录的 `task-artifacts` 下）。可先在应用内手动打开发布页，用浏览器开发者工具确认选择器后调整 JSON。
- **发布页运行日志**：`logs/multipublish-browser.log` 中带 `plugin[插件id]` 前缀的行会记录每一步执行情况，便于定位。
- **能力边界**：声明式步骤覆盖常规「上传 → 填写 → 点击发布 → 后台验真」流程。跨域 iframe 内的上传控件、平台私有签名/加密参数、复杂风控验证等场景，声明式步骤无法直接处理；需要时用 `evaluate` 步骤做页面内兜底，或把该平台作为内置适配实现。
- 定时发布（`scheduledAt`）目前只在内置平台分支中实现，自定义插件遇到定时草稿会直接失败并提示取消定时，不会按立即发布误发。
