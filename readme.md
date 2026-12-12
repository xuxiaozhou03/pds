# PDS

面向产品经理的 AI 原生产品设计工作台。

## 本地开发

要求：Node.js 20 或更高版本。

```bash
npm install
npm run dev
```

启动后访问：

- Web 工作台：http://127.0.0.1:5173
- 本地服务健康检查：http://127.0.0.1:4310/api/health

开发命令会同时启动 Vite 前端和 Hono 本地服务。

## 本地工作区

默认工作区位于仓库根目录的 `.pds-workspace/`，与 PDS 源码分离。首次启动时自动创建基础目录：

```text
.pds-workspace/
├── projects/
│   └── <project-id>/
│       ├── project.md
│       └── requirements/
│           └── <requirement-id>/
│               ├── requirement.md
│               ├── PRD.md
│               └── prototype/
│                   └── index.html
└── design-systems/
    └── mdss/
```

也可以通过环境变量 `PDS_WORKSPACE` 指定其他绝对或相对路径。Project 与 Requirement 使用唯一目录规则：需求只能放在所属项目的 `projects/<project-id>/requirements/<requirement-id>/` 下，不允许在工作区根目录创建独立 `requirements/`。每个 Project 包含 `project.md` 和 `requirements/`；每个 Requirement 至少包含 `requirement.md`，并可包含 `PRD.md` 与 `prototype/index.html`。

工作台左侧文件树读取磁盘实际目录。可以通过左侧「新建项目」入口手动创建 Project，填写项目名称和可选简介；PDS 自动创建 `project.md` 与 `requirements/`。选择 Markdown 文件会安全渲染文档，选择 HTML 文件会在不授予 `allow-same-origin` 权限的 sandbox iframe 中预览。外部修改文件后，使用文件树刷新或内容刷新按钮重新读取。

Node 服务提供的工作区接口：

- `GET /api/workspace`：初始化并返回工作区路径。
- `POST /api/projects`：手动创建 Project，参数为 `name` 和可选 `description`。
- `GET /api/workspace/tree`：读取 Project（含其 Requirement）文件树、MDSS 目录；无法安全判断归属的旧版根目录需求会作为未归属需求返回。
- `GET /api/workspace/file?path=<relative-path>`：读取文本文件。
- `GET /api/workspace/preview/<relative-path>`：为隔离的 HTML 预览提供页面和相对资源。

文件访问限制在工作区根目录内，拒绝路径穿越和符号链接；Markdown 原始 HTML 不会被执行。

## Codex Agent

PDS 通过本机 **Codex App Server** 使用 Codex Agent。PDS 不自行实现 Agent Runtime，也不直接调用模型 API；模型请求、工具调用、文件操作和审批由 Codex 负责。

先安装 Codex CLI：

```bash
npm install -g @openai/codex
codex --version
```

然后按自己的使用方式配置 Codex：

- 如果使用官方服务，按 Codex 提示完成官方账号登录。
- 如果使用第三方模型或企业模型网关，在 Codex 支持的配置中设置 Provider、模型和认证。
- 如果第三方模型只配置在 ChatGPT 桌面客户端或其他聊天客户端中，Codex 不会自动继承这些客户端的私有配置；需要在 Codex 中单独配置一次。

第三方 Provider 必须兼容 Codex 当前版本要求的 API 协议、认证和工具调用能力。仅支持普通聊天文本的接口不一定能完成 Codex Agent 任务。具体配置方式以 [Codex 配置文档](https://developers.openai.com/codex/config) 和 [自定义 Provider 文档](https://developers.openai.com/codex/config-advanced) 为准。

完成 Codex 自身配置后，启动 PDS：

```bash
npm run dev
```

打开工作台右侧 AI 助手，点击“连接 Codex”即可开始对话。PDS 会通过 stdio JSONL 管理 `codex app-server` 子进程，并通过 SSE 将 Agent 事件推送到浏览器。PDS 默认使用 Codex 当前配置的模型，不要求用户在 PDS 中再次填写 Provider 或 API Key。

对话区只保留连接状态、会话、消息、审批和输入等核心内容。模型服务诊断不占据聊天空间。历史会话从 Codex App Server 的 `thread/list` 读取，并保存会话与 Project / Requirement 的关联；恢复历史会话时会同步恢复对应工作上下文。Project 或 Requirement 切换后会创建独立会话，避免不同工作内容的历史上下文相互污染。


可选环境变量：

- `CODEX_BIN`：Codex CLI 可执行文件路径，默认 `codex`。
- `PDS_DATA_DIR`：PDS 本地会话元数据目录，默认用户主目录下的 `.pds/`。
- `PDS_WORKSPACE`：工作区根目录；Codex 以此目录作为当前工作目录，PDS 根据 Requirement 工作流阶段为每轮设置只读或限定目录写入沙箱。

Agent API：

- `GET /api/agent/status`：连接与当前会话状态。
- `POST /api/agent/connect`：启动/连接 Codex App Server，并尝试恢复最近会话。
- `GET /api/agent/info`：刷新并读取 Codex 当前认证、模型 Provider 和默认模型信息。
- `POST /api/agent/threads`：新建对话，可附带 `projectPath` 和 `requirementPath`。
- `GET /api/agent/threads`：读取工作区内 Codex 历史会话列表。
- `POST /api/agent/threads/:threadId/resume`：恢复指定历史会话及其关联上下文。
- `GET /api/agent/history`：读取当前会话最近 30 轮历史。
- `POST /api/agent/messages`：发送一条消息。
- `POST /api/agent/interrupt`：中断当前执行轮次。
- `POST /api/agent/approvals/:requestId`：响应当前已支持的审批请求。
- `GET /api/agent/events`：SSE 事件流。
- `POST /api/requirements/exploration`：开始或重新开始当前会话的需求探索（仅在 Agent 识别到新需求意图后调用）。
- `POST /api/requirements/proposals` / `GET /api/requirements/proposals/:threadId`：保存和恢复尚未确认的需求概要。
- `POST /api/requirements/confirm`：用户明确确认后创建 Requirement 目录和 `requirement.md`。
- `GET /api/requirements/workflow?path=<relative-path>`：读取 Requirement 阶段。
- `POST /api/requirements/workflow/transition`：提交评审、退回设计、完成或重新打开 Requirement。

DEV-04 中 Agent 每轮接收当前 Project、Requirement 与 MDSS 上下文；PDS 原生渲染 Markdown 与隔离预览 HTML，Agent 不启动预览服务或运行项目命令。

DEV-05 中，普通讨论不会创建需求草稿；Agent 识别到新需求意图后才进入探索，并使用 Codex read-only sandbox。PDS 展示结构化需求概要，只有用户点击确认后才创建 Requirement。进入设计阶段后，Agent 的写入范围限制在当前 Requirement 目录。工作流状态保存在本地应用数据中，需求正文仍以工作区文件为准。


运行 Requirement 工作流单元测试：

```bash
npm test
```
