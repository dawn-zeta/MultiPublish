# 插件配置指南（新增视频平台）

MultiPublish 内置的 7 个平台（抖音、快手、小红书、头条号、视频号、哔哩哔哩、企鹅号）随安装包提供 v2 基础清单并写入插件目录，元数据、能力声明、验真参数、默认关键词与 `publish.steps: []` 均可直接编辑或在线更新；`publish.steps` 为空时沿用程序内的发布引擎，填写 `steps` 后由 v2 插件运行引擎接管。其他平台可以通过**声明式 JSON 插件**接入，无需改代码、无需重新打包。

首次启动时会在插件目录自动写入三个海外平台预设插件：`tiktok`（TikTok）、`youtube-shorts`（YouTube Shorts）、`instagram-reels`（Instagram Reels）。它们与普通 JSON 插件结构一致，可直接在插件管理界面查看、编辑、导出；若目录中已存在同 `id` 或同名文件，预设不会覆盖。初始选择器基于平台公开页面结构整理，实际页面改版或登录区域差异可在插件 JSON 中微调。

内置平台（特别是小红书海外站 rednote）发布页用于匹配按钮、输入框、提示文案的 UI 关键词已抽离为按平台分组的词表，可在内置平台 v2 基础清单中通过 `keywords` 字段调整，详见下文「内置平台关键词覆盖」。

## 快速上手

1. 打开应用 → **账号管理** → **添加账号**，在弹窗底部点击 **打开插件目录**（默认位于 `%APPDATA%\multipublish\plugins`，不存在会自动创建）。
2. 在目录里新建一个 `*.json` 文件（文件名随意，例如 `my-platform.json`），内容按下面的格式填写。
3. 回到弹窗点击 **刷新插件列表**。加载成功的插件会出现在平台选择区，并带有「插件」标记。
4. 点击插件平台即可打开官方登录页扫码登录，之后在「视频发布 / 图文发布」里像内置平台一样勾选发布。

> 插件目录下的文件由主进程启动时自动读取一次；改完 JSON 后需要在界面点「刷新插件列表」重新加载。解析失败或字段不合法的文件不会加载，错误信息会显示在弹窗底部。

## 插件清单结构

```jsonc
{
  "id": "my-platform",                 // 必填。小写字母开头，2~40 位小写字母/数字/-/_；内置平台 id 仅用于配置内置平台（v2 或 v1 覆盖）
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

## 内置平台关键词覆盖

内置平台的 v2 基础清单（以及兼容旧版的 v1 覆盖 JSON）支持 `keywords` 字段，用于覆盖该平台发布/验真/登录流程中匹配页面文案的关键词分组：

```json
{
  "schemaVersion": 2,
  "engine": "^2.0.0",
  "id": "xiaohongshu",
  "name": "小红书",
  "color": "#ff2442",
  "homeUrl": "https://creator.xiaohongshu.com/",
  "publishUrl": "https://creator.xiaohongshu.com/publish/publish",
  "keywords": {
    "publishButtons": ["发布", "Publish"],
    "verifyNotesEntries": ["笔记管理", "Notes"]
  }
}
```

- **适用范围**：仅内置平台允许配置 `keywords`；自定义插件带该字段会校验失败，请在 `publish.steps` 中直接填写页面文案。
- **分组键**：必须是该平台已知的分组名（通用分组 + 平台专属分组），写错分组会明确报错。导出的默认配置已包含完整分组与默认关键词，可直接修改。
- **取值规则**：每个分组是非空字符串数组，单组最多 50 个词、单词最长 100 字符，保存时会去除首尾空白并去重。
- **覆盖语义**：写了的分组整体替换默认词表，未写的分组继续使用默认值；修改保存（刷新插件列表）后立即生效，无需重启，「恢复默认」会恢复为软件内置的默认 v2 基础清单。
- **匹配算法不变**：词表只决定「匹配哪些文案」，匹配方式（精确匹配、包含匹配、忽略大小写等）仍由程序按原有逻辑执行；正则元字符会自动转义。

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

## 插件 v2 配方（schemaVersion: 2）

v1 插件只支持线性步骤；需要条件分支、重试、人工门禁（验证码/手机号验证）、网络响应追踪和新版验真时，使用 `schemaVersion: 2` 的声明式配方。当前内核版本为 `2.0.0`，清单通过 `engine` 声明兼容范围（如 `^2.0.0`），内核不满足的插件不会加载或更新。

```jsonc
{
  "schemaVersion": 2,
  "engine": "^2.0.0",
  "id": "example-video",
  "version": "2026.12.23.1",
  "name": "示例视频站",
  "color": "#3366ff",
  "homeUrl": "https://creator.example.com/",
  "publishUrl": "https://creator.example.com/upload",
  "author": "demo",                     // 可选
  "contentTypes": ["video"],            // video / image_text
  "capabilities": {
    "schedule": true,                   // 声明支持定时发布（scheduledAt），未声明时会拒绝定时草稿
    "declareOriginal": true,
    "cover": true,
    "verifyOriginal": false
  },
  "login": { },                         // 同 v1 login 字段
  "publish": {
    "gates": [ /* 可选的人工门禁，见下文 */ ],
    "steps": [ /* 非空步骤数组，至少一个 submit 阶段步骤 */ ],
    "verify": { "url": "https://creator.example.com/manage" },
    "timeouts": { "default": 15000, "upload": 90000, "verify": 120000 }
  }
}
```

- 内置平台允许使用 `id` 的 v2 清单，并额外支持 `keywords` 与空的 `publish.steps`（空 steps 表示沿用内置发布引擎，仅应用元数据、能力声明与验真参数）；自定义 v2 插件不接受 `keywords` 字段，且 `publish.steps` 必须非空并至少包含一个 `submit` 阶段步骤。
- 每个步骤都支持公共字段：`id?`、`phase?`（`upload` / `edit` / `options` / `submit` / `verify`）、`when?`（条件不满足时跳过）、`optional?`（最终失败时跳过，但 `submit` 阶段不可标记 optional）、`timeoutMs?`、`retry?`（`{ times, intervalMs? }`，`submit` 阶段不可重试）、`saveAs?`（保存步骤结果到 `vars.<name>`）。

### 步骤原语

| action | 字段 | 说明 |
| --- | --- | --- |
| `waitFor` | `selector?` / `text?`，`exact?` | 等待元素可见或页面出现文本 |
| `wait` | `ms` | 固定等待（期间仍会检查人工门禁） |
| `waitUrl` | `pattern`（正则） | 等待当前地址命中正则 |
| `waitForResponse` | `urlPattern`（正则），`method?`，`status?`（数字或数组），`bodyIncludes?` | 等待匹配的网络响应（通过 CDP 追踪，包含状态码与响应体匹配） |
| `goto` | `url` | 打开地址 |
| `upload` | `file`（`video`/`images`/`cover`），`selector?` / `nearText?`，`accept?`，`strategy?`（`auto` / `input` / `drop`） | 设置文件；`auto` 先走 file input，失败再用拖拽事件投放 |
| `fill` | `selector?` / `placeholder?` / `label?`，`target?`，`value`，`verify?`（默认 true） | 填写输入框或富文本，`value` 支持模板变量 |
| `click` | `selector?` / `text?`，`exact?`，`within?`，`waitAfterMs?` | 点击按钮/链接 |
| `check` | `selector?` / `text?` | 勾选复选框 |
| `press` | `key`（如 `Enter`、`Escape`、`Ctrl+A`、`Meta+Enter`），`selector?` | 发送按键；带 `selector` 时先聚焦该元素 |
| `hover` | `selector?` / `text?`，`exact?`，`within?` | 悬停触发菜单/浮层 |
| `scroll` | `selector?` / `text?`，`direction?`（`up`/`down`/`top`/`bottom`），`amount?` | 滚动页面或指定可滚动容器 |
| `assertText` | `text` | 断言页面文本包含指定文案 |
| `setDateTime` | `selector?` / `placeholder?` / `label?`，`value` | 按输入框类型（date/time/datetime-local/month）格式化并填写日期时间 |
| `evaluate` | `script` | 执行页面脚本并返回结果 |

### 模板变量

`fill.value`、`goto.url`、`setDateTime.value`、`evaluate.script` 等支持 `{{ draft.xxx }}` 与 `{{ vars.xxx }}`：

- `draft` 字段：`id`、`type`、`title`、`description`、`topics`、`topicsText`（`#标签1 #标签2`）、`mediaPaths`、`videoPath`、`imagePaths`、`coverPath`、`accountIds`、`declareOriginal`、`scheduledAt`、`scheduledDate`、`scheduledTime`。
- `vars` 字段来自之前步骤的 `saveAs`（例如 `waitForResponse` 保存响应体文本、`evaluate` 保存脚本返回值）。
- 兼容旧占位符 `{{title}}`、`{{description}}`、`{{topics}}`；未知占位符原样保留，已声明但未赋值的 `draft.*` / `vars.*` 渲染为空字符串。

### 条件（when / gates / expect 通用）

条件可任意组合（最多 8 层嵌套）：`all: []`、`any: []`、`not: {}`、`truthy: "draft.title"`、`eq: ["draft.type", "video"]`、`ne: ["draft.type", "image_text"]`、`exists: { selector?, text?, visible? }`、`text: { includes?, excludes? }`（读取当前页面文本）、`url: { matches }`（正则匹配当前地址）。

### 人工门禁（publish.gates）

`gates` 在步骤执行、等待与上传轮询期间持续检测，命中即进入 `manual_required` 并显式显示窗口等待人工处理（例如手机号验证），处理后自动恢复继续执行：

```json
{
  "id": "sms-verify",
  "detect": { "exists": { "selector": "iframe[src*='verify-sms']" } },
  "message": "请在打开的窗口中完成手机号验证",
  "maxWaitMs": 180000
}
```

### publish.verify（v2）

| 字段 | 说明 |
| --- | --- |
| `url` | 作品管理页地址（必填） |
| `matchUrl` | 可选。当前地址命中该正则才算到达管理页 |
| `steps` | 可选。验真前在管理页执行的步骤（不写 `phase`），通常用于搜索/筛选 |
| `expect` | 可选。期望条件：`text`（页面包含）、`url`（地址正则）、`response`（`urlPattern` + `method?`/`bodyIncludes?`/`bodyMatches?`，基于已追踪的网络响应）、或 `all` / `any` 组合；不填时默认按标题匹配（可配合 `titleTrimLength` 截断比对） |
| `inputSelector` / `inputPlaceholder` / `buttonSelector` / `buttonText` | 可选。沿用 v1 的搜索框 + 搜索按钮逻辑 |
| `titleTrimLength` | 可选正整数。平台截断长标题时只比对标题前 N 个字符 |
| `intervalMs` / `timeoutMs` | 轮询间隔与总超时（毫秒），分别默认取 `timeouts.verify` 相关兜底 |

验真时若被重定向到登录页（`login.loggedOutPathPattern` 或默认登录路径正则），任务会结束为 `manual_required` 并提示重新登录。

## 插件库与在线更新

自定义插件、海外预设插件（`tiktok`、`youtube-shorts`、`instagram-reels`）与内置 7 个平台（v2 基础清单及后续 v2 配方）支持从多个插件库检查更新和导入自建插件，与软件本体更新互不影响。

### 插件库来源

- **官方插件库**始终存在且不可移除（`id: "official"`，仓库为 `dawn-zeta/MultiPublish-Plugins`，可通过环境变量 `MULTIPUBLISH_PLUGIN_REPO` 覆盖为 `owner/repo`）。也可用 `MULTIPUBLISH_PLUGIN_FEED_URL` 直接指定官方订阅地址。
- 在「添加账号」弹窗的插件管理区可通过插件库下拉框切换来源，点击 **添加插件库** 新增自定义来源，已添加的非官方来源可点击 **移除插件库** 删除。自定义来源持久化在用户数据目录根部的 `plugin-sources.json`（`schemaVersion: 1`），重复的类型 + 地址会被拒绝。
- 支持三类自定义来源：

| 类型 | 填写方式 | 加载规则 |
| --- | --- | --- |
| GitHub Release（`github`） | `owner/repo` 或 `https://github.com/owner/repo`（可带 `.git` 或尾斜杠） | 读取该仓库的 `releases.atom`，只取 tag 以 `plugins-` 开头的最新正式 Release，要求 Release 资产包含 `index.json` 与各插件 JSON；预发布 tag 规则与官方库一致。 |
| Git 仓库（`git`） | `https://`、`http://`、`ssh://`、`git://`、`file://` 地址，或 `git@host:owner/repo.git` | 浅克隆（`--depth 1 --no-tags`）到用户数据目录 `plugin-source-cache/<来源id>` 并保留原始换行，要求仓库根目录存在 `index.json`；再次检查时对缓存执行 `fetch` + `reset --hard FETCH_HEAD` 拉取最新提交。 |
| 本地目录（`local`） | 本机目录绝对或相对路径，也可在界面点击 **选择目录** | 目录存在 `index.json` 时严格按索引读取；没有 `index.json` 时扫描目录内 `*.json`，自动为合法插件且声明 `version` 的文件生成索引（跳过无效 JSON、未声明版本、非 v2 的内置平台和重复 id），修改文件后无需重启即可重新检查。 |

- 地址安全限制：GitHub 地址不能包含账号、密码或令牌；Git HTTPS/HTTP 地址不能内嵌用户名、密码或令牌（请使用系统 Git 凭据管理器）；含控制字符的地址会被拒绝。Git 命令使用 `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`，不会弹出交互式认证。
- 本地目录缺失、路径不是目录、`index.json` 校验失败、Git 仓库缺少 `index.json` 等情况都会返回明确中文错误。

`index.json` 格式（官方库、GitHub Release、Git 仓库与本地目录的索引通用，所有字段严格校验，未知字段会报错）：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-23T08:00:00Z",
  "plugins": [
    {
      "id": "example-video",
      "version": "2026.12.23.1",
      "file": "example-video.json",
      "sha256": "<插件文件 UTF-8 文本的 SHA-256 小写十六进制>",
      "engine": "^2.0.0",
      "notes": "修复选择器（可选，≤1000 字）"
    }
  ]
}
```

- 官方库 Release 约定：只读取 `releases.atom` 中 tag 以 `plugins-` 开头的最新正式 Release（如 `plugins-2026.12.23`），带 `-alpha` / `-beta` / `-rc` / `-pre` / `-dev` / `-draft` / `-test` 后缀的预发布会被跳过；不调用 GitHub API、不依赖 raw.githubusercontent.com，不受 API 限流影响。每个插件 Release 需上传 `index.json` 与各插件 JSON 文件（文件名与索引中的 `file` 一致）。
- **切勿把插件 Release 发布到软件仓库 `dawn-zeta/MultiPublish`**：软件更新解析该仓库的 Atom 订阅，非 `v*` 插件 tag 会被旧版更新逻辑误判。
- `version` 需与插件 JSON 内的 `version` 完全一致；`id` 与 `file`（大小写不敏感）在索引内唯一；`file` 必须是安全的 `.json` 文件名。索引允许内置平台 id，但内置平台 id 对应的远程插件文件必须使用 v2 清单格式。
- `sha256` 按插件 JSON 文件**原始字节（UTF-8 文本）**计算（可用 `sha256sum example-video.json` 或 `Get-FileHash -Algorithm SHA256`），客户端读取后逐个比对。
- `engine` 为内核版本范围，需与当前内核 `2.0.0` 兼容（例如 `^2.0.0`），否则该插件在检查结果中标记为跳过。

### 检查、更新与导入行为

- 在「添加账号」弹窗的插件管理区选择插件库后点击 **检查插件更新**：读取当前来源的最新索引并展示每个插件的 `available`（可导入）/ `update`（可更新）/ `up-to-date`（已是最新）/ `skipped`（跳过）状态、已安装版本与最新版本、更新说明；结果标题会显示来源名称。发现可更新时可点 **更新全部** 或单插件 **更新**；发现可导入时可点 **导入全部** 或单插件 **导入**。
- 如果官方插件库尚未创建/未公开（订阅地址返回 404），或仓库里还没有 tag 以 `plugins-` 开头的正式 Release，会提示“插件仓库尚未创建或尚未发布插件版本”，并引导先在 GitHub 创建公开仓库、发布包含 `index.json` 与插件 JSON 的正式 Release；Release 缺少 `index.json` 时会明确提示缺少索引文件。
- **导入流程**：读取插件 JSON → 校验 SHA-256、v1/v2 schema、id/版本一致、内核兼容（内置平台必须为 v2 清单）→ 若目标文件名已存在则自动改名为 `文件名-2.json` 等避免覆盖 → 原子写入新文件并重载插件 → 确认重载后加载到同 id 与版本 → 写入更新记录（含 `sourceId`）。任一步失败会删除刚写入的新文件并重载恢复，不会留下半导入状态，也不会覆盖已有插件文件。
- **更新流程**：下载插件 JSON → 执行同样的内容校验 → 备份旧文件到用户数据目录 `plugin-backups/`（文件名 `插件id-旧版本-时间戳.json`）→ 原子写入并重载插件 → 确认新版本加载成功 → 写入记录到用户数据目录根部的 `plugin-update-state.json`（记录 id、文件、版本、sha256、tag、时间与 `sourceId`）。任一步失败都会自动恢复旧版插件并重载。
- **来源隔离**：更新记录保存来源 `sourceId`（旧记录缺失时视为官方 `official`）。在来源 A 检查已由来源 B 安装的插件时，该插件显示为跳过（原因 `other-source`），不会用其他来源的文件覆盖；只有同来源的插件才会参与更新。
- **跳过规则**：内核不兼容、同来源下文件缺失、本地内容与上次更新记录不一致（被手动修改过）的插件默认跳过；未被更新通道跟踪的同 id 插件默认跳过以免误覆盖，唯一例外是内容与海外预设（`OVERSEAS_PRESET_PLUGINS`）或内置平台 v2 基础清单（`BUILTIN_PLUGIN_PRESETS`）默认序列化文本（`JSON.stringify(preset, null, 2) + "\n"`）完全一致的预设文件。
- 更新记录中的 `tag` 对 GitHub 来源为 Release tag，对 Git 来源为 `git:<提交短哈希>`，对本地来源为 `local`。
- 正在导入的插件会显示 loading 状态；导入完成后界面会刷新插件列表并重新检查当前来源，状态直接反映最新安装结果。
- 更新状态文件 `plugin-update-state.json` 放在用户数据目录根部而不是 `plugins/` 下，避免被当作插件加载。

## 排查与限制

- **插件没出现**：打开「添加账号」弹窗看底部红色错误提示；常见原因是 JSON 语法错误、非内置插件 `publish.steps` 为空、步骤字段拼写错误或 URL 不是 `http(s)://` 开头。
- **步骤超时**：失败信息会带出是哪个步骤、哪个 `selector` / `text` 没找到，并附带失败瞬间的页面截图（保存在用户数据目录的 `task-artifacts` 下）。可先在应用内手动打开发布页，用浏览器开发者工具确认选择器后调整 JSON。
- **发布页运行日志**：`logs/multipublish-browser.log` 中带 `plugin[插件id]` 前缀的行会记录每一步执行情况，便于定位。
- **能力边界**：声明式步骤覆盖常规「上传 → 填写 → 点击发布 → 后台验真」流程。跨域 iframe 内的上传控件、平台私有签名/加密参数、复杂风控验证等场景，声明式步骤无法直接处理；需要时用 `evaluate` 步骤做页面内兜底，或把该平台作为内置适配实现。
- 定时发布（`scheduledAt`）在空 `publish.steps` 的内置平台分支中由程序内发布引擎实现；填写了 `publish.steps` 的 v2 插件（含内置平台 v2 配方）只有声明 `capabilities.schedule: true` 时才会按定时方式发布，否则遇到定时草稿会直接失败并提示取消定时，不会按立即发布误发。
- 内置 7 个平台的 v2 基础清单（`publish.steps: []`）已随安装包落盘，并支持仅靠插件 Release 更新；`publish.steps` 非空时由 v2 插件运行引擎接管。尚未验证的复杂平台流程仍由程序内发布引擎作为兜底，后续可逐个平台将 TS 流程迁移为 v2 配方并通过 Release 下发。
