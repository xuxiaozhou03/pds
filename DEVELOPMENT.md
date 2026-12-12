# PDS 开发方案

## 1. 技术路线

第一阶段采用 **React + TypeScript 前端、Node.js + TypeScript 本地服务、Codex App Server 作为 Agent 运行时**。先以本地 Web 应用交付；后续通过 Tauri 2 增加桌面应用形态。

| 层次 | 选择 | 职责 |
|---|---|---|
| 前端 | React + TypeScript | 工作台、对话、文件树、Markdown 与原型预览 |
| 前端构建 | Vite | 本地开发和前端静态资源构建 |
| 服务端 | Node.js + TypeScript + Hono | 本地 HTTP API、工作区、文件访问、Agent 生命周期 |
| Agent | Codex App Server | 对话线程、执行轮次、流式事件、审批和恢复 |
| 通信 | HTTP + SSE（必要时 WebSocket） | 前端调用服务端 API、接收 Agent 事件 |
| 设计体系 | 固定版本的 MDSS | 为 Agent 提供设计规则、组件和页面资产 |
| 桌面端（后续） | Tauri 2 | 桌面窗口、应用生命周期和系统集成 |

第一阶段不引入微服务、复杂消息队列或多包工作区。保持单仓库、单 Node 服务和清晰的模块边界。

## 2. 总体架构

```text
React Web UI
    |
    | HTTP API + SSE
    v
Node.js Local Server
    ├── Project / Requirement
    ├── Workspace
    ├── Filesystem
    └── Agent Manager
            |
            | JSON-RPC over stdio
            v
       Codex App Server

Node.js Local Server
    |
    └── Local Workspace
          ├── projects/
          └── design-systems/
                └── mdss/
```

React 不直接启动 Codex、不直接访问任意本地路径。所有工作区访问和 Agent 管理都经由 Node 服务完成。Node 服务使用 Hono 提供轻量 HTTP API；不引入独立微服务或复杂服务框架。

Node 服务作为独立进程运行，不绑定浏览器页面生命周期。浏览器刷新或关闭不应导致 Agent 会话和正在执行的任务被意外终止。

## 3. 面向 Tauri 的架构约束

虽然第一阶段只交付 Web，但从一开始遵循以下约束：

- React 前端只依赖 PDS 定义的 HTTP API 和事件协议，不依赖浏览器之外的 Node API。
- 业务逻辑、文件系统和 Codex 集成都放在 Node 服务，不写进 React 页面。
- Node 服务可独立启动，也可由未来的 Tauri 应用启动和管理。
- 前端通过可替换的 API 客户端访问后端，不直接依赖特定运行容器。
- 不为桌面化提前引入 Rust 业务层；未来 Tauri 主要承担桌面外壳和系统集成。

未来桌面形态为 Tauri 启动 React WebView 和 Node 服务进程。Codex 仍由 Node 服务管理。Node 服务应保持独立可启动，并通过明确的启动参数/健康检查暴露就绪状态。Tauri 负责服务进程生命周期和桌面系统集成；Node 的打包与分发方式留到桌面化任务再验证。除非有明确的系统集成需求，不把现有 Node 业务迁移到 Rust。

## 4. 建议目录

```text
pds/
├── apps/
│   ├── web/                  # React 前端
│   │   └── src/
│   │       ├── components/
│   │       ├── features/
│   │       ├── pages/
│   │       └── services/     # PDS API 客户端
│   └── server/               # Node 服务
│       └── src/
│           ├── modules/
│           │   ├── project/
│           │   ├── requirement/
│           │   ├── workspace/
│           │   ├── filesystem/
│           │   └── agent/
│           └── index.ts
├── desktop/                  # 后续增加 Tauri 2
├── docs/
│   ├── PRODUCT.md
│   └── DEVELOPMENT.md
└── package.json
```

这是目标组织建议，实施时应结合仓库现状调整，不为追求目录形式而进行无价值搬迁。第一阶段不要求建立 pnpm workspace。

## 5. 本地工作区与文件约定

本地文件是需求文档、原型和设计体系的真实数据源。Node 服务负责管理工作区根目录，并对文件访问做路径边界校验。

建议的运行时工作区结构：

```text
pds-workspace/
├── design-systems/
│   └── mdss/                 # 固定版本的 MDSS
└── projects/
    └── <project-id>/
        ├── project.md
        └── requirements/
            └── <requirement-id>/
                ├── requirement.md
                ├── PRD.md
                └── prototype/
                    ├── index.html
                    ├── styles.css
                    └── assets/
```

说明：

- 工作区数据与 PDS 源码仓库分离。
- MDSS 应固定到明确的 Git commit 或 release，不跟随上游自动漂移。
- 第一阶段选择并记录一个实际可用的 MDSS Product Pack；不能假设仅克隆 MDSS 仓库就已经完成产品视觉体系配置。
- Agent 的文件读写范围必须限制在当前授权工作区及必要的设计体系目录。
- 文件预览读取文件系统中的最新内容；不把 PRD 或原型正文重复保存到数据库。
- 会话标识、项目元数据等结构化状态可保存在本地应用数据中，但不得形成与文件内容冲突的第二数据源。

## 6. Codex App Server 集成

使用官方 Codex App Server 作为第一阶段 Agent 接口，不通过模拟 ChatGPT 网页或读取非公开认证数据来接入。

Node 服务负责：

1. 启动并监控 codex app-server 子进程。
2. 按官方协议完成初始化。
3. 创建或恢复 Thread。
4. 向 Thread 发起 Turn，并接收流式事件。
5. 将消息、执行状态和审批请求转换为 PDS 前端事件。
6. 支持中断执行和应用重启后的会话恢复。
7. 将工作目录和执行权限限制在用户授权范围内。

通信初期使用 JSON-RPC over stdio。前端与 Node 服务之间使用 HTTP API 和 SSE 转发事件。

安全与权限要求：

- 使用 Codex 官方支持的登录和认证流程。
- 不复制、解析或上传用户的 Codex 凭据。
- 对文件修改、命令执行等需要审批的操作，保留 Codex 的审批机制，并在 PDS 中清楚呈现。
- 不默认向 Agent 授予整个磁盘的访问权限。
- 进程异常退出时向前端报告明确状态，允许用户恢复或重新发起会话。

官方参考：
- Codex App Server：<https://learn.chatgpt.com/docs/app-server>
- Codex SDK：<https://developers.openai.com/codex/sdk/>

App Server 是面向自定义客户端深度集成的接口；SDK 更偏向脚本化和自动化任务。PDS 需要呈现持续对话、流式事件和审批，因此优先采用 App Server。

## 7. 第一阶段模块边界

### Web

- 工作台布局和当前 Project / Requirement 上下文。
- Agent 对话消息、输入、运行状态和审批提示。
- 文件树和文件选择。
- Markdown 文档预览。
- HTML 原型隔离预览。
- 文件变化后刷新预览。

### Node Server

- Project 与 Requirement 的最小元数据管理。
- 工作区初始化、路径解析和访问控制。
- 文件列表、读取、变化通知。
- Codex App Server 进程管理和 JSON-RPC 通信。
- Thread 与 Requirement 的关联和恢复。
- Agent 事件向前端转发。

### MDSS

- 固定版本检出到本地工作区。
- 选择并固定一个 Product Pack。
- 将 MDSS 的使用规则和相关资产路径提供给 Agent。
- 不在第一阶段开发 MDSS 编辑器或切换器。

## 8. 第一阶段实施顺序

### DEV-01：本地应用骨架

需求：
- 建立 React 前端和 Node 本地服务。
- 提供本地启动命令和健康检查。
- 前后端通过明确的 API 边界通信。

验收：
- 一条命令或清晰的开发命令可以启动前后端。
- 浏览器可以访问工作台。
- 前端能读取 Node 服务健康状态。
- 服务不依赖 ChatGPT 网页或客户端。

### DEV-02：工作区与文件展示

需求：
- 配置本地工作区根目录。
- 支持 Project / Requirement 的最小目录结构。
- 展示文件树并读取 Markdown、HTML 文件。
- 实现 Markdown 预览和隔离的 HTML 原型预览。

验收：
- 文件树反映真实磁盘文件。
- 外部修改文件后可刷新看到新内容。
- 路径校验阻止访问工作区之外的任意文件。
- HTML 原型预览与 PDS 主界面隔离。

### DEV-03：Codex App Server 对话

需求：
- Node 服务启动并管理 Codex App Server。
- 创建和恢复 Thread。
- 支持连续对话、流式消息、运行状态、中断和审批事件。

验收：
- 不打开 ChatGPT，能在 PDS 中与真实 Codex 对话。
- 对话事件能持续显示。
- 页面刷新不导致服务端 Agent 会话丢失。
- 服务重启后可以恢复已有 Thread（以官方协议实际支持能力为准）。

DEV-03 实施约定：

- 服务端模块：`apps/server/src/agent.ts`，由 Hono 主服务挂载到 `/api/agent`。
- 启动命令：`CODEX_BIN`（默认 `codex`）+ `app-server --listen stdio://`；认证沿用用户本机 Codex CLI 登录状态。
- RPC：每条连接执行一次 `initialize`，收到响应后发送 `initialized`；客户端请求 ID 使用独立前缀，避免与服务端发起的审批请求 ID 冲突。
- Thread：当前保存最近使用的 Thread ID，重连时使用 `thread/resume`；新对话使用 `thread/start`。
- Turn：消息使用 `turn/start`，中断使用 `turn/interrupt`；Agent 消息增量通过 SSE 转发。
- 审批：命令执行和文件变更请求以内嵌卡片呈现，用户选择后将决定回复给 App Server。PDS 不自行批准或绕过 Codex 权限策略。
- 沙箱：Thread 使用工作区根目录作为 `cwd`，配置 `workspace-write` 与 `on-request`；DEV-04 再将 cwd 收敛到当前 Project。
- 会话元数据：保存在 `PDS_DATA_DIR`（默认用户主目录下的 `.pds/agent-state.json`），不存储消息正文或 Codex 凭据。历史从 App Server Thread 读取。
- 本阶段暂不注入 Project / Requirement / MDSS 上下文，不触发产物生成。

当前实现状态：代码已提交，**尚未在用户本机使用真实 Codex CLI 完成联调**。本机验收时需安装并登录 Codex CLI，启动 PDS 后在 AI 助手中连接 Codex，完成连续对话、中断、审批和重启恢复验证。未完成本机验证前，不标记 DEV-03 验收通过。

### DEV-04：端到端需求产物闭环

需求：
- 将当前 Project、Requirement、本地资料和 MDSS 上下文交给 Agent。
- Agent 创建或修改需求文档与 HTML 原型。
- PDS 发现文件变化并刷新对应预览。

验收：
- Agent 生成真实的本地 PRD Markdown 文件。
- Agent 生成真实的本地 HTML 原型文件。
- PDS 能展示两类产物。
- 用户通过后续对话要求修改，文件和预览均更新。
- 重启后文件仍然存在，Thread 可恢复。

任务顺序可根据仓库探索结果调整；若某任务依赖或上下文不完整，应先探索并记录结论，再进入实现。

## 9. 测试要求

第一阶段至少覆盖：

- Node 服务启动、退出和异常恢复。
- 工作区路径边界与非法路径拒绝。
- 文件列表、读取和外部变更刷新。
- Markdown 渲染与 HTML 预览隔离。
- Codex 子进程启动失败、断开和重启。
- Thread 创建、连续 Turn、事件转发和恢复。
- Agent 文件修改后预览更新。
- 未授权的文件或命令操作不会被静默放行。

真实 Codex 集成测试需要本机已安装并完成官方支持的 Codex 登录。没有实际运行过的能力不得标记为已验证。

## 10. 暂不纳入

- Tauri 桌面封装与安装包。
- 多 Agent、云端 Agent 和多人协作。
- 数据库驱动的文档正文存储。
- 复杂版本分支、差异合并和历史回滚 UI。
- Design System 编辑器。
- 原型元素级选中编辑和独立交互说明。
- 生产代码生成。
- 与第一阶段闭环无关的复杂基础设施。
