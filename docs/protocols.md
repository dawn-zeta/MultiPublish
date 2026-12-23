# MCP / ACP 协议接入指南

MultiPublish 支持以 **MCP（Model Context Protocol）** 和 **ACP（Agent Client Protocol v1）** 两种标准协议对外提供能力，外部 AI 客户端（IDE、桌面 Agent、命令行 Agent 等）可以直接查询平台与账号、创建草稿、预览或发布内容、管理插件，所有操作与桌面界面共用同一份本地数据和登录态。

除协议适配外，主进程业务逻辑已抽离为纯 Node 服务层（`src/main/app-service.ts`），桌面 IPC 与 MCP / ACP 协议共用同一套服务实现。

## 启动方式

安装版使用 `MultiPublish.exe`（macOS 为应用包内可执行文件），开发版使用 `node_modules/electron/dist/electron.exe` 加载项目目录，在参数中加上协议标识：

- **MCP 模式**：`MultiPublish.exe --mcp`
- **ACP 模式**：`MultiPublish.exe --acp`

协议模式规则：

- 只用 **stdio**（标准输入 / 标准输出）传输 NDJSON（每行一个 JSON-RPC 2.0 消息），stdout **只输出协议帧**，所有日志改写到 stderr（以 `[multipublish]` 开头）。
- 关闭标准输入后，协议进程会主动清理并退出。
- 协议模式下不显示主窗口（仅创建隐藏窗口供浏览器自动化使用）；首次以 `--mcp` / `--acp` 启动且没有其他实例时，该进程同时作为协议宿主运行。
- 可以通过环境变量 `MULTIPUBLISH_USER_DATA_DIR` 指定独立的数据目录（主要用于测试隔离）；正常使用无需设置，默认数据目录仍为 `%APPDATA%\multipublish`。

### 与桌面界面共存（桥接机制）

每个 MultiPublish 主实例都会在本机回环地址 `127.0.0.1` 的随机端口启动协议桥接服务，并把端口和随机访问令牌写入 `<userData>/protocol-bridge.json`（退出时自动删除，其他用户无法直接访问，请勿分享该文件）。

- 如果桌面界面或另一个协议宿主已经在运行，再次启动 `--mcp` / `--acp` 的进程会因单实例锁自动变为**转发器**：把自身 stdio 收到的协议消息经桥接服务转发到已运行的主实例，再把主实例的响应写回 stdout。
- 多个 MCP / ACP 客户端可以同时连接到同一个主实例，共享账号、草稿、任务与登录态；关闭任意转发器不会影响主实例和其他客户端。
- 桌面界面正在运行时，`show_account_browser`、`open_task` 等工具打开的官方页面会显示在桌面主窗口中；通过协议创建或修改的数据也会实时同步到界面。

## MCP 接入

### 客户端配置示例

通用 `mcpServers` 配置（把 `command` 换成实际可执行文件路径）：

```json
{
  "mcpServers": {
    "multipublish": {
      "command": "C:\\path\\to\\MultiPublish.exe",
      "args": ["--mcp"]
    }
  }
}
```

开发环境示例（Electron 可执行文件 + 项目目录）：

```json
{
  "mcpServers": {
    "multipublish": {
      "command": "C:\\path\\to\\MultiPublish\\node_modules\\electron\\dist\\electron.exe",
      "args": ["C:\\path\\to\\MultiPublish", "--mcp"]
    }
  }
}
```

### 协议能力

- 传输：stdio NDJSON，JSON-RPC 2.0。
- 协议版本：默认 `2025-11-25`；客户端在 `initialize` 中传入 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`、`2024-10-07` 时会原样回显，未知版本回退到 `2025-11-25`。
- 支持方法：`initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`。
- `initialize` 返回 `serverInfo: { name: "multipublish", title: "MultiPublish", version }` 与使用指引 `instructions`；`capabilities.tools.listChanged` 为 `false`。

### 工具清单

`tools/list` 会暴露以下 27 个工具（`annotations` 中含 `readOnlyHint` / `destructiveHint` / `idempotentHint` / `openWorldHint`）：

| 工具 | 说明 | 主要参数 | 需 `confirm: true` |
| --- | --- | --- | --- |
| `get_app_status` | 查看版本、账号/草稿/任务统计与平台 | 无 | 否 |
| `list_platforms` | 列出内置及插件平台 | 无 | 否 |
| `list_accounts` | 列出账号及登录状态 | 无 | 否 |
| `add_account` | 新增账号条目（登录仍需用户本人完成） | `platform` | 否 |
| `remove_account` | 删除账号及关联任务、选择记录 | `accountId` | 是 |
| `show_account_browser` | 打开账号官方主页/发布页 | `accountId`、`target?`（`home`/`publish`） | 是 |
| `hide_browser` | 隐藏账号浏览器视图 | 无 | 否 |
| `list_drafts` | 列出发布草稿 | 无 | 否 |
| `get_draft` | 查看草稿详情 | `draftId` | 否 |
| `create_draft` | 创建草稿并为目标账号生成待发布任务（不会自动发布） | `title`、`mediaPaths`（本机绝对路径）、`accountIds`；可选 `type`、`description`、`topics`、`coverPath`、`declareOriginal`、`douyinSyncTargets`、`scheduledAt` | 否 |
| `list_tasks` | 查询发布任务（可按草稿、账号、状态筛选） | `draftId?`、`accountId?`、`status?`、`limit?`（默认 100，最大 500） | 否 |
| `get_task` | 查看单个任务状态与消息 | `taskId` | 否 |
| `publish_draft` | 预览或发布草稿 | `draftId`、`dryRun?`、`wait?`、`confirm?` | 真实发布需要；`dryRun: true` 预览免确认 |
| `retry_task` | 重新执行发布任务 | `taskId`、`wait?` | 是 |
| `open_task` | 打开任务对应官方发布页并标记为需人工处理 | `taskId` | 是 |
| `complete_task` | 手动标记任务成功 | `taskId` | 是 |
| `fail_task` | 手动标记任务失败并记录原因 | `taskId`、`reason` | 是 |
| `check_app_update` | 检查软件更新（只读网络请求） | 无 | 否 |
| `list_plugins` | 查看插件、内置平台覆盖状态与加载错误 | 无 | 否 |
| `reload_plugins` | 从磁盘重新加载插件 | 无 | 否 |
| `read_plugin_text` | 读取插件目录内的 JSON 文件原文 | `fileName`（仅文件名） | 否 |
| `check_plugin_updates` | 检查插件 Release 更新（只读网络请求） | 无 | 否 |
| `update_remote_plugins` | 下载并应用远程插件更新 | `ids?` | 是 |
| `import_plugin_text` | 校验并导入 JSON 插件文本 | `text`、`fileNameHint?` | 是 |
| `save_builtin_plugin` | 保存内置平台自定义清单覆盖 | `id`、`text` | 是 |
| `reset_builtin_plugin` | 删除内置平台覆盖清单，恢复默认 | `id` | 是 |
| `check_page_versions` | 抓取并比对内置平台页面版本（只读网络请求） | 无 | 否 |

### 二次确认与发布语义

- MCP 没有反向权限请求通道，因此写操作 / 危险操作采用 `confirm: true` 显式确认：
  - 未传 `confirm: true` 时，`tools/call` 不执行操作，返回 `isError: true` 和中文提示（包含需要确认的操作摘要，以及先向用户确认后重试的说明）。
  - `publish_draft` 例外：传 `dryRun: true` 只做发布预览（返回任务列表、缺失账号等），不需要确认；真实发布必须 `confirm: true`。
- `publish_draft` 与 `retry_task` 的 `wait` 默认为 `false`，会在后台启动并立即返回任务快照，后续用 `list_tasks` / `get_task` 查询进度；传 `wait: true` 则等待任务结束并返回最终状态。
- 未知工具、缺少 `name`、`arguments` 不是对象、非法枚举/类型等协议级问题返回 JSON-RPC 错误 `-32602`；工具执行失败（业务错误、参数校验错误等）返回 `isError: true`，文本以 `执行失败：` 开头（需要确认的提示除外）。
- 工具结果文本超过 12000 字符会截断并附带提示。

## ACP 接入

### 客户端配置示例

外部 ACP 客户端（Agent Client Protocol v1）把 MultiPublish 作为 agent 进程启动：

- 命令：`MultiPublish.exe`
- 参数：`--acp`

### 协议能力

- 协议版本：`1`（stable）；传输为双向 NDJSON JSON-RPC 2.0，不支持 JSON-RPC batch（返回 `-32600`）。
- 支持的客户端请求：`initialize`、`authenticate`、`session/new`、`session/prompt`、`session/close`；通知：`session/cancel`；通用取消通知：`$/cancel_request`。
- `initialize` 返回 `agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: false }, mcpCapabilities: { http: false, sse: false }, sessionCapabilities: {} }`，`authMethods: []`，`agentInfo: { name: "multipublish", title: "MultiPublish", version }`。`protocolVersion` 传入时必须为正整数，否则返回 `-32602`。
- `session/new` 必须提供绝对路径 `cwd`，返回 `{ sessionId: "mp-<uuid>" }`；随后通过 `session/update` 下发 `available_commands_update`，列出内置斜杠命令。
- `authenticate` 直接返回 `{}`（本软件自身不需要登录）。
- 错误码：`-32700` 解析失败、`-32600` 非法请求/批量请求、`-32601` 方法不存在、`-32602` 参数错误、`-32603` 内部错误、`-32002` 会话等资源不存在、`-32800` 请求已取消。

### 斜杠命令（无需配置模型即可使用）

| 命令 | 说明 |
| --- | --- |
| `/help` | 显示全部可用命令与说明 |
| `/status` | 查看应用版本、账号、草稿、任务统计（JSON） |
| `/platforms` | 列出内置及插件平台 |
| `/accounts` | 列出账号及登录状态 |
| `/drafts` | 列出发布草稿 |
| `/tasks [draftId\|status]` | 列出发布任务，可按草稿 id 或任务状态筛选 |
| `/plugins` | 列出插件与内置平台状态 |
| `/publish <draftId> [--dry-run\|--confirm] [--no-wait]` | 默认仅预览（等同 `--dry-run`）；加 `--confirm` 真实发布，会先发起 ACP 权限请求；默认等待任务完成，`--no-wait` 后台执行 |

未配置自然语言模型且输入不是 `/` 开头的命令时，会返回提示并列出模型环境变量说明；输入为空或未知命令也会给出对应提示。

### 工具调用、更新与权限确认

斜杠命令和自然语言模式都通过同一套工具实现，并通过 `session/update` 通知客户端：

- `tool_call`：`{ sessionUpdate: "tool_call", toolCallId, title, name, kind, status, rawInput }`；需要权限确认时初始状态为 `pending`，否则为 `in_progress`。
- `tool_call_update`：`{ sessionUpdate: "tool_call_update", toolCallId, status, content? }`，`status` 为 `in_progress` / `completed` / `failed`，`content` 形如 `[{ "type": "content", "content": { "type": "text", "text": "..." } }]`。
- `agent_message_chunk`：`{ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }`，用于输出最终回答或命令结果。
- `available_commands_update`：`{ sessionUpdate: "available_commands_update", availableCommands: [...] }`。

**需要确认的工具**（与 MCP 的 `confirm` 工具一致，含真实 `publish_draft`、`retry_task`、`remove_account`、`show_account_browser`、`open_task`、`complete_task`、`fail_task`、`update_remote_plugins`、`import_plugin_text`、`save_builtin_plugin`、`reset_builtin_plugin`）在执行前会向客户端发送反向请求：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "session/request_permission",
  "params": {
    "sessionId": "mp-...",
    "toolCall": {
      "toolCallId": "call_...",
      "title": "发布草稿",
      "kind": "execute",
      "status": "pending",
      "rawInput": { "draftId": "draft-1", "dryRun": false, "wait": true }
    },
    "options": [
      { "optionId": "allow", "name": "允许执行", "kind": "allow_once" },
      { "optionId": "reject", "name": "拒绝", "kind": "reject_once" }
    ]
  }
}
```

客户端需要回复：

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "outcome": { "outcome": "selected", "optionId": "allow" } } }
```

- 只有 `outcome.outcome === "selected"` 且 `optionId === "allow"` 才会执行工具；选择 `reject`、返回 `{ "outcome": { "outcome": "cancelled" } }` 或权限请求失败都会标记工具 `failed`，不会执行操作（如发布不会触发浏览器自动化）。
- 通过 `session/prompt` 发起请求，返回 `{ stopReason: "end_turn" | "cancelled" | "max_turn_requests" }`。同一会话同时只能有一个进行中的请求，重复请求返回 `-32603` 并提示等待或发送 `session/cancel`。
- 客户端发送通知 `session/cancel`（参数 `{ sessionId }`）会中止当前请求：正在等待的权限请求被取消，`session/prompt` 返回 `{ stopReason: "cancelled" }`，未完成的工具调用不会收到完成更新。
- `session/close`（参数 `{ sessionId }`）会中止并删除会话，之后对该会话调用 `session/prompt` 返回 `-32002`。

### 自然语言模式（可选 OpenAI 兼容模型）

ACP 模式内置一个轻量的工具调用循环，会话中先输入 `/` 开头的内容始终走内置斜杠命令，其余文本在配置以下环境变量后交给 OpenAI 兼容的 Chat Completions 接口处理：

| 环境变量 | 说明 |
| --- | --- |
| `MULTIPUBLISH_ACP_LLM_BASE_URL` | 必填。接口基础地址，例如 `https://api.example.com/v1`；程序会自动补 `/chat/completions`（已以 `/chat/completions` 结尾时不再重复拼接） |
| `MULTIPUBLISH_ACP_LLM_MODEL` | 必填。模型名称 |
| `MULTIPUBLISH_ACP_LLM_API_KEY` | 可选。设置后以 `Authorization: Bearer <key>` 发送 |
| `MULTIPUBLISH_ACP_LLM_TIMEOUT_MS` | 可选。单次模型请求超时毫秒数，默认 `120000` |

行为说明：

- 请求为非流式（`stream: false`）、携带全部 27 个工具定义、`tool_choice: "auto"`；单轮最多 8 次模型调用，超过后返回 `max_turn_requests` 并提示继续。
- 模型发起的写工具同样经过 `session/request_permission` 权限确认，用户拒绝时结果会如实回传给模型且不会执行。
- 工具参数不是合法 JSON、未知工具、业务失败都会作为 tool 结果返回给模型继续处理，不会导致进程崩溃。
- 模型接口报错、格式不符合 OpenAI 兼容协议（缺少 `choices` 等）、超时或网络错误时会以 `处理请求失败：...` 作为消息返回给客户端。
- 每个会话保留多轮上下文（最多约 40 条消息，按用户轮次裁剪）；模型服务地址、账号名、草稿标题等会话与工具结果会发送到你配置的模型服务商，请自行评估隐私与网络环境。

## 登录与安全说明

- **登录、扫码、短信验证码必须由用户本人完成**：`add_account` 只创建账号条目；需要登录时调用 `show_account_browser` / `open_task` 打开官方页面，由用户在 MultiPublish 窗口中完成操作。工具、使用指引和模型系统提示均明确禁止索取或代输账号密码、验证码等凭据。
- 所有写操作都要求 MCP 的 `confirm: true` 或 ACP 的用户权限批准；发布前可先用 `dryRun: true` 或 `/publish <draftId>` 预览目标账号与缺失账号。
- 自动发布与桌面界面完全一致：真实操作平台官方页面，发布结果通过作品管理页标题验真；失败、超时或需要人工处理时任务状态和消息会如实返回。
- 协议桥接服务仅监听 `127.0.0.1`，每个连接都需要 `protocol-bridge.json` 中的随机令牌，令牌只保存在本机用户数据目录中；退出时会同步删除端口文件。
- 协议调用与桌面界面共享同一份 `multipublish-data.json` 与持久化登录会话，请像保护桌面数据一样保护该目录。

## 常见问题排查

- **客户端收不到响应或进程立刻退出**：确认启动参数中包含 `--mcp` 或 `--acp`，并确保客户端保持标准输入打开；错误与诊断日志都在 stderr，以 `[multipublish]` 开头，stdout 只会有 NDJSON 协议帧。
- **提示「未找到已运行实例的协议桥接信息」**：单实例锁被已有实例占用，但主实例尚未完成桥接服务启动或桥接启动失败。查看主实例 stderr 中的「协议桥接服务启动失败」日志，稍后重试。
- **重启后仍有旧的 `protocol-bridge.json`**：主实例退出会清理；异常终止留下的旧文件会在下一次成功启动主实例时被覆盖，无需手动处理。
- **希望隔离调试而不影响真实账号与任务**：设置 `MULTIPUBLISH_USER_DATA_DIR` 指向临时目录，并用同一目录启动主实例与转发器。

## 实现位置（开发者）

- `src/main/app-service.ts`：与 Electron / GUI 解耦的业务服务层。
- `src/main/protocols/rpc.ts`、`ndjson.ts`：JSON-RPC 2.0 与 NDJSON 传输。
- `src/main/protocols/tools.ts`：27 个共享工具定义与二次确认逻辑。
- `src/main/protocols/mcp-server.ts`、`acp-server.ts`：MCP 与 ACP 协议适配。
- `src/main/protocols/bridge.ts`：单实例共存的本机桥接服务与转发器。
- 协议实现不依赖额外第三方 SDK；相关单元测试位于 `src/main/protocols/*.test.ts` 与 `src/main/app-service.test.ts`。
