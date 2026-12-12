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

### 6.1 固定技术决策

**PDS 统一通过本机 Codex App Server 使用 Codex Agent，不自行实现 Agent Runtime，也不直接调用模型 API。**

```text
PDS React UI
    |
    | HTTP API + SSE
    v
PDS Node Server
    |
    | JSON-RPC over stdio
    v
Codex App Server
    |
    | Codex 自己管理模型请求、工具循环和执行
    v
用户在 Codex 中配置的模型服务
```

职责边界：

- **PDS**：工作台、Project / Requirement / MDSS 上下文、会话 UI、文件展示、PDS 业务流程。
- **PDS Node Server**：启动和管理 Codex App Server，转发会话事件，承接 PDS 与 App Server 之间的协议。
- **Codex**：Agent 执行循环、模型请求、工具调用、命令执行、文件操作、审批、Thread 和 Turn 生命周期。
- **模型服务**：由用户自己的 Codex 配置决定。可以是官方服务，也可以是 Codex 支持的第三方 Provider 或企业模型网关。

PDS 不区分用户最终使用官方模型还是第三方模型。只要用户本机的 Codex 已配置好且能正常完成 Agent 任务，PDS 就通过同一个 App Server 接口使用它。

### 6.2 模型与 Provider 配置归属

模型供应商配置归 **Codex** 管理，不属于 PDS 的业务配置。

- Codex CLI、Codex IDE 与 App Server 使用 Codex 自身的配置体系；通常用户级配置位于 `~/.codex/config.toml`。
- Codex 支持默认模型和自定义 Provider 配置。第三方 Provider 是否可用，取决于 Codex 当前版本支持的协议、认证方式以及服务端兼容程度。
- PDS 启动 App Server 时默认沿用当前用户的 Codex 配置和认证环境，不复制、解析或接管 Codex 凭据。
- 用户如果已经在 **Codex** 中配置了第三方 Provider，PDS 不需要再次配置模型地址或 API Key。
- 用户仅在 ChatGPT 桌面客户端或其他聊天客户端中配置了第三方模型，并不意味着 Codex 能自动读取该客户端的配置。需要在 Codex 自身配置一次；PDS 不尝试读取其他客户端的私有配置或凭据。
- 第三方服务标称“OpenAI 兼容”不代表一定兼容 Codex。必须满足 Codex 当前版本要求的 API 协议、流式响应、工具调用和认证约定，并通过实际 Agent 任务验证。

**PDS 第一阶段不开发模型供应商管理功能**，具体包括：

- 不增加模型 Provider / Base URL / API Key 配置页面。
- 不保存或转发模型 API Key。
- 不自行维护模型列表、模型路由或模型调用逻辑。
- 不实现自己的工具调用循环、文件操作 Agent 或审批引擎。
- 不因模型供应商不同而分叉 Agent 代码路径。

模型选择遵循 Codex 的默认模型和配置。除非后续产品需求明确要求在 PDS 内切换模型，第一阶段不增加独立模型选择器。

### 6.3 为什么选择 App Server，而不是自己实现或优先使用 SDK

PDS 的核心交互是持续会话工作台，需要创建/恢复 Thread、连续 Turn、实时事件、中断和审批。因此第一阶段选择 **Codex App Server**：

- 它提供面向自定义客户端的 JSON-RPC 接口。
- PDS 可以控制 Thread / Turn 生命周期并订阅流式事件。
- PDS 可以呈现 Codex 发起的审批请求。
- Codex 继续负责模型请求、Agent 执行循环和本地工具能力。

Codex SDK 适合更直接的脚本化或自动化任务封装；它不是要求 PDS 自己重新实现 Agent 的理由。除非后续发现 App Server 无法满足明确需求，否则不同时维护 SDK 和 App Server 两套接入。

### 6.4 Node 服务集成职责

Node 服务负责：

1. 启动并监控 `codex app-server --listen stdio://` 子进程。
2. 按官方协议完成初始化。
3. 创建、恢复和管理 Thread。
4. 发起 Turn，接收并转发流式事件。
5. 将 Codex 的审批请求映射到 PDS UI，并按对应请求协议回复。
6. 支持中断执行和应用重启后的会话恢复。
7. 将工作目录和执行权限限制在用户授权范围内。

通信使用 JSON-RPC over stdio；前端与 Node 服务之间使用 HTTP API 和 SSE。

安全与权限要求：

- 使用 Codex 自身支持的认证和 Provider 配置流程。
- 不复制、解析、上传或代管用户的 Codex 凭据及模型密钥。
- 保留 Codex 的沙箱与审批机制，不自行绕过权限策略。
- 不默认向 Agent 授予整个磁盘的访问权限。
- 对不同类型的服务端审批请求，必须按各自官方参数结构处理；不得将权限审批、命令审批和文件变更审批混用同一种响应结构。
- 进程异常退出时向前端报告明确状态，允许用户恢复或重新发起会话。

官方参考：

- Codex App Server：<https://developers.openai.com/codex/app-server>
- Codex 配置文件：<https://developers.openai.com/codex/config>
- Codex SDK：<https://developers.openai.com/codex/sdk/>
- Codex 自定义 Provider 配置：<https://developers.openai.com/codex/config-advanced>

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
- 初始化 projects/、design-systems/mdss/；创建 Project 时建立 project.md 与 requirements/。
- Requirement 必须归属唯一 Project，统一放在 projects/<project-id>/requirements/<requirement-id>/。
- 对旧版工作区根目录 requirements/ 执行安全迁移：仅当恰好存在一个 Project 时自动迁入；多个 Project 时不猜测归属，保留并展示为未归属需求。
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
- 启动命令：`CODEX_BIN`（默认 `codex`）+ `app-server --listen stdio://`；沿用当前用户的 Codex 配置和认证。官方账号登录与第三方 Provider 的配置均由 Codex 自身负责，PDS 不要求必须使用官方模型。
- RPC：每条连接执行一次 `initialize`，收到响应后发送 `initialized`；客户端请求 ID 使用独立前缀，避免与服务端发起的审批请求 ID 冲突。
- Thread：当前保存最近使用的 Thread ID，重连时使用 `thread/resume`；新对话使用 `thread/start`。
- Turn：消息使用 `turn/start`，中断使用 `turn/interrupt`；Agent 消息增量通过 SSE 转发。
- 审批：命令执行和文件变更请求以内嵌卡片呈现，用户选择后将决定回复给 App Server。PDS 不自行批准或绕过 Codex 权限策略。
- 沙箱：Thread 使用工作区根目录作为 `cwd`，配置 `workspace-write` 与 `on-request`；DEV-04 再将 cwd 收敛到当前 Project。
- 会话元数据：保存在 `PDS_DATA_DIR`（默认用户主目录下的 `.pds/agent-state.json`），不存储消息正文或 Codex 凭据。历史从 App Server Thread 读取。

- 运行环境信息：连接后通过 App Server 的 \`account/read\`、\`config/read\`、\`model/list\` 查询认证状态、当前 Provider 配置和默认模型；通过 \`GET /api/agent/info\` 手动刷新，连接状态接口也返回最近一次结果。
- 信息展示必须区分 **Codex 认证账户** 与 **模型服务 Provider**。ChatGPT 账号认证不代表当前模型一定走 OpenAI 官方服务；若 Provider 指向第三方网关，应展示 Provider 名称及服务域名。
- 只向前端返回模型 ID/显示名、Provider ID/名称、服务域名、认证类型和可用的套餐类型；不得返回 API Key、Token、完整认证对象或配置文件原文。无法确认时明确显示未知，不根据账号类型猜测模型服务来源。
- 本阶段暂不注入 Project / Requirement / MDSS 上下文，不触发产物生成。
- PDS 不提供模型 Provider 配置页面；新建 Thread 默认使用 Codex 当前配置的默认模型。用户更换 Codex 默认模型或 Provider 后，新建的 Thread 应遵循 Codex 的配置行为。
- 当前 PDS 不读取 ChatGPT 桌面客户端或其他聊天客户端的配置。第三方模型若只配置在其他客户端中，用户需要先将同一服务配置到 Codex；配置成功后 PDS 无需额外适配。

当前实现状态：代码已提交，**尚未在用户本机完成真实 Codex CLI / App Server 联调**。验收时不应把“安装 CLI”误解为“必须购买或登录官方模型套餐”：用户可使用自己已配置且 Codex 兼容的 Provider。至少验证连接、连续对话、文件读取/修改、审批和重启恢复。第三方 Provider 还需单独验证真实工具调用任务；仅能返回普通文本不代表 Agent 能力可用。未完成本机验证前，不标记 DEV-03 验收通过。

已知实现缺口（DEV-03 后续修复项）：

- 当前服务端将 `item/permissions/requestApproval` 与命令执行、文件变更审批合并处理，但该请求的响应结构不同，不能使用现有通用 `{ decision }` 响应。
- 在实现专用的权限审批协议和 UI 前，不得宣称该类权限审批已支持；应避免将其误显示为可正常处理的命令/文件审批。
- DEV-03 验收至少覆盖当前实现支持的命令执行和文件变更审批；权限审批作为明确的待修复项单独跟踪。

### DEV-04：端到端需求产物闭环

需求：
- 每轮消息将当前选择的 Project、Requirement、本地资料和 MDSS Markdown 规范注入 Agent 上下文；上下文来自本地文件，不复制为第二份数据。
- Project 由用户通过 PDS 工作台手动创建；选中 Project 后，Agent 负责探索新 Requirement，用户确认后由 PDS 服务端创建 Requirement 目录和基础文件。
- PDS 创建 Project 时必须同时创建 project.md 与 requirements/；创建 Requirement 必须严格位于当前 Project 的 requirements/ 下。
- 禁止在工作区根目录创建 requirements/，禁止创建脱离 Project 的 Requirement；无法唯一确定所属 Project 时先询问，不得猜测。
- 已有根目录 requirements/ 的旧数据由服务端初始化逻辑迁移；仅有一个 Project 时自动迁移，多 Project 时保留为未归属数据并在文件树显示。
- 用户确认需求后，PDS 创建初始 `requirement.md`；Agent 在工作流允许的阶段内创建或修改 `PRD.md`、`prototype/index.html` 等设计产物。
- Markdown 与 HTML 原型由 PDS 自身读取、渲染和预览；Agent 只维护文件，不启动本地服务、不运行预览/构建/测试命令、不安装依赖或搭建临时展示环境。
- Agent 完成 Turn 后，PDS 重新读取文件树和当前预览；本阶段先使用 Turn 完成事件触发刷新，不引入独立文件监听服务。
- Agent 继续使用 Codex App Server、现有 Thread 和审批机制；PDS 不实现 Agent Runtime。

实施约定：
- 前端从当前选中文件路径推导 Project（`projects/<project-id>`）和 Requirement（`projects/<project-id>/requirements/<requirement-id>`），每轮发送给服务端。
- 服务端只接受符合工作区目录约定的相对路径，Project 路径为 `projects/<project-id>`，Requirement 路径为 `projects/<project-id>/requirements/<requirement-id>`；拒绝工作区根目录 `requirements/`、隐藏路径、路径穿越和符号链接。读取 `project.md`、`requirement.md`、`PRD.md` 和当前原型文件。
- MDSS 从 `design-systems/mdss` 中挑选有限数量的 Markdown 规则文件注入上下文，并限制单文件大小与数量；目录为空时明确告知 Agent 不要臆造设计规范。
- 没有选中 Project 时，Agent 先要求用户选择或手动创建 Project；选中 Project 但未选中 Requirement 时，Agent 区分普通讨论与新需求意图，只有明确提出新需求时才进入探索；选中已有 Requirement 时，按工作流权限在当前目录内修改。
- Codex 的工作目录限制在 PDS 工作区；DEV-05 在每轮 turn/start 根据 Requirement 状态进一步设置只读或当前 Requirement 目录写入沙箱，所有文件操作继续遵循 Codex 审批策略。

验收：
- 用户通过工作台手动创建 Project；选中 Project 后，Agent 探索新需求，用户确认后由 PDS 创建符合目录约定的 Requirement 和真实文件。
- 新建 Project 一定包含 project.md 与 requirements/；新建 Requirement 一定位于该 Project 的 requirements/ 下，不产生根目录 requirements/。
- 单 Project 旧工作区根目录 requirements/ 会安全迁移且文件内容不丢失；多 Project 时不会擅自分配，旧需求仍可见。
- 选择已有 Requirement 后，Agent 能读取其上下文并修改指定 PRD 或原型。
- Agent 完成 Turn 后，文件树自动更新；新增 PRD / 原型可直接预览。
- 后续对话可基于同一上下文继续修改文件。
- 重启后文件仍然存在，Thread 可恢复。

任务顺序可根据仓库探索结果调整；若某任务依赖或上下文不完整，应先探索并记录结论，再进入实现。

## 已完成前置工作：工作台交互与需求澄清

需求：
- 左侧提供手动新建 Project 入口。创建时填写项目名称和可选简介，由 Node 服务创建统一目录结构、project.md 与 requirements/。
- Project / Requirement 上下文变化时使用独立 Codex Thread，避免不同工作上下文沿用同一段对话历史。
- 每条会话记录关联创建时的 Project / Requirement 路径；历史列表可查看、恢复会话，并恢复对应工作上下文。
- Agent 对明确的新产品想法和新 Requirement 采用“探索提问 → 需求概要 → PDS 界面确认 → 写入产物”的流程。普通讨论不创建需求草稿；确认前不得创建或修改需求文件。
- 已有 Requirement 的明确局部修改可直接执行；涉及目标、范围、核心流程或业务规则变化时先确认。
- 对话区只保留连接状态、会话、消息、审批和输入等核心内容。模型服务详情和重复的上下文信息不占据聊天区域。
- 工作台使用视口高度布局；消息列表独立滚动，输入区固定，输入框限制最大高度且不可拖拽撑开页面。

验收：
- 可以通过左侧入口手动创建 Project，创建后自动选中，目录结构符合统一约定。
- 切换 Project 或 Requirement 后，新消息不会继承之前上下文的对话历史。
- 刷新或重启后可查看已保存的历史会话，恢复后显示原消息并恢复原 Project / Requirement 上下文。
- 新需求探索阶段，Agent 会先追问；未确认需求概要前，不创建或修改需求产物。
- 确认后 Agent 才创建需求文件；已有需求的明确局部修改不被不必要地阻塞。
- 长对话只在右侧消息区域滚动，页面整体和输入框高度保持稳定。

实施约定：
- 会话历史优先通过 Codex App Server `thread/list` 从本地 Codex 历史发现（限定 PDS 工作区 cwd，并包含 App Server / CLI / IDE 会话）；本地索引补充保存 Thread ID、显示名称、更新时间和 Project / Requirement 相对路径。聊天正文仍由 Codex App Server Thread 管理。
- 旧版只保存最近 Thread ID 的状态文件继续兼容，首次读取时补入历史列表。
- 历史会话切换时必须同时恢复其关联上下文；不能在当前 Project 上下文中直接打开其他项目的 Thread。
- 新需求探索由 Agent 对话完成，但确认和写入权限由新的 DEV-05 工作流状态与 Codex turn-level sandbox 控制；Prompt 只负责引导对话，不作为安全门禁。

## DEV-05：Requirement 工作流基础

目标：将 Requirement 从“目录 + 对话上下文”升级为由 PDS 管理状态和关键决策的业务对象。普通讨论仍然是普通对话；只有形成需求概要后才进入确认节点。

### 领域状态

- 新需求草稿按 Codex Thread 关联，阶段为 `exploration` 或 `confirmation`。
- 用户在 PDS 界面明确点击确认后，PDS 创建 Requirement 目录和 `requirement.md`，正式 Requirement 进入 `design`。
- 已创建 Requirement 的阶段为 `design`、`review`、`completed`。
- 允许的状态转换：`design → review`、`review → design`、`review → completed`、`completed → design`。
- 未确认草稿的需求概要以结构化形式临时保存在工作流元数据中；确认后写入 `requirement.md`，正式 Requirement 的内容仍以本地文件为唯一数据源。工作流状态文件只保存阶段和时间等元数据，位于 `PDS_DATA_DIR/requirement-workflows.json`，默认 `~/.pds/requirement-workflows.json`。

### 执行与权限

- 当前没有选中 Project 时，Agent 只能讨论并要求用户选择 Project。
- 当前选中 Project、未选中 Requirement 时，Agent 先区分普通讨论与新需求意图；普通讨论不创建草稿。Agent 明确进入新需求探索后，通过 `pds-requirement-exploration` 标记让 PDS 按 Thread 建立探索草稿；形成概要后再通过 `pds-requirement-proposal` JSON 代码块提交结构化概要。
- PDS 保存概要并展示确认卡片。用户点击「确认需求并创建」后，服务端才创建 `projects/<project-id>/requirements/<requirement-id>/requirement.md`，并把 Requirement 状态置为 `design`。
- 需求探索和确认阶段的每个 `turn/start` 使用 Codex App Server 的 `sandboxPolicy.type = readOnly`，系统级阻止文件写入；读取权限沿用 Codex 默认只读策略，当前不额外限制可读取目录。
- 选中已确认 Requirement 后，PDS 根据工作流状态设置 turn-level sandbox：`design` / `review` 使用 `workspaceWrite`，`writableRoots` 仅包含当前 Requirement 目录且关闭网络；`completed` 使用 `readOnly`，重新打开后恢复写入。读取权限仍遵循 Codex 默认策略。
- 历史 Requirement 若没有工作流元数据，首次读取时按兼容规则初始化为 `design`，避免破坏已有工作区。
- 系统验收与产品验收分离：PDS 管理状态、路径和文件创建；用户负责确认需求与最终产品质量。

### API

- `POST /api/requirements/exploration`：在 Agent 明确识别新需求意图后，开始或重新开始当前 Thread 的需求探索。
- `POST /api/requirements/proposals`：保存当前 Thread 的结构化需求概要。
- `GET /api/requirements/proposals/:threadId`：恢复未确认的需求概要。
- `POST /api/requirements/confirm`：确认概要并创建 Requirement。
- `GET /api/requirements/workflow?path=<requirement-path>`：读取 Requirement 工作流状态。
- `POST /api/requirements/workflow/transition`：执行允许的状态转换。

### 验收

- 未选择 Project 时，Agent 不会创建需求提案或写入文件。
- 选中 Project 后，普通问题、解释和头脑风暴不会创建需求草稿；明确提出新需求后才进入探索。探索对话不会创建或修改需求文件；Agent 形成概要后，PDS 展示结构化确认卡片。
- 用户未点击确认前，服务端以 read-only sandbox 执行 Agent turn，不能写入工作区。
- 用户确认后，PDS 创建唯一归属当前 Project 的 Requirement 目录和 `requirement.md`，并进入 `design`。
- 切换到已确认 Requirement 后，Agent 只能写入当前 Requirement 目录；其他 Project、MDSS 和其他 Requirement 不在可写范围内。
- 刷新或重启后，草稿、确认结果和 Requirement 阶段仍可恢复。
- 旧 Requirement 首次读取时兼容初始化为 `design`，已有文件内容不变。
- 用户可将 Requirement 提交评审、退回设计或标记完成；已完成需求需重新打开才能继续修改。
- 使用真实 Codex App Server 验证 read-only / workspaceWrite 的 turn-level 沙箱行为；静态检查不能代替真实权限验证。

### 当前边界

- 需求概要通过 Agent 约定的结构化代码块回传；用户需要修改概要时继续在对话中提出修改，不提供独立表单编辑器。
- 复杂需求变更影响分析、产物完整性校验和多任务调度不在 DEV-05 范围，分别由后续任务处理。
- Codex 的沙箱写入范围是当前 Requirement 目录；读取权限仍遵循 Codex 默认只读策略，当前不限制在 PDS 工作区内。PDS 尚未实现细粒度文件级审批。

## DEV-06：领域任务执行

### 目标与规则

- 定义稳定的领域任务 ID：`requirement.generate_prd`、`requirement.generate_prototype`、`requirement.modify_prd`、`requirement.modify_prototype`、`requirement.review`。新需求探索继续复用 DEV-05，不重复创建另一套探索流程。
- 每个任务声明允许的 Requirement 阶段、执行权限和专用指令；Project、Requirement、MDSS 上下文仍由 PDS 组装。
- 用户明确提出领域操作后自动执行，不增加任务确认卡；只有目标、产物或影响范围不明确时才通过对话澄清。
- 任务状态独立于 Requirement 阶段，支持 pending、running、waiting_user、completed、failed、interrupted。
- 普通讨论不创建 AgentTask，且当前轮使用 read-only sandbox；只有通过 PDS 任务识别和状态校验的写任务，才允许使用当前 Requirement 的 workspaceWrite sandbox。
- 评审任务只读；生成和修改任务只允许写当前 Requirement 目录；completed 阶段拒绝所有领域写任务。
- 任务元数据保存在 `PDS_DATA_DIR/agent-tasks.json`，不复制需求文档正文；通过 `GET /api/agent/tasks?threadId=<thread-id>` 查询。
- 任务状态通过 Agent SSE 的 `task/updated` 事件推送，工作台显示当前任务及状态。
- 不实现自建 Agent Runtime，不引入多 Agent 或复杂工作流引擎。

### 当前实现边界

- 当前第一版使用保守的明确动作短语识别领域任务；问询、解释、普通讨论和无法唯一识别的组合请求不自动派发领域任务。
- 当前识别规则覆盖生成/修改 PRD、生成/修改原型和评审当前需求。更自然的语义分类、复合任务拆分及识别置信度策略需要后续验证，不应把当前规则识别描述为通用 AI 意图分类器。
- 未识别为领域任务的 Requirement 对话保持只读；用户需要明确指定生成或修改的产物后再执行。
- 任务执行仍由现有 Codex App Server Thread/Turn 完成，PDS 负责任务记录、阶段校验、权限选择和上下文注入。

## DEV-07：领域规则与 Agent 能力（计划）

- 将不可违反的业务约束从 Prompt 中提取为 PDS Domain Rules，并在服务端执行关键校验。
- 按领域任务组合 Prompt 模板、Project / Requirement / Design System 上下文和可复用 Skills。
- 为 PRD、原型和设计体系引用建立基础产物校验器；区分机器可验证的结构规则与必须由用户判断的产品质量。
- Agent Runtime 保持可替换；Codex App Server 是当前适配器，不成为 PDS 领域模型的一部分。
- 第一阶段不开发 Skill 商店、Prompt 编辑器或通用规则编排器。

## 9. 测试要求

第一阶段至少覆盖：

- Node 服务启动、退出和异常恢复。
- 工作区路径边界与非法路径拒绝。
- 文件列表、读取和外部变更刷新。
- Markdown 渲染与 HTML 预览隔离。
- Codex 子进程启动失败、断开和重启。
- Thread 创建、连续 Turn、事件转发和恢复。
- Codex 认证账户、模型 Provider 和默认模型信息读取；服务信息不包含 API Key、Token 或配置文件原文。
- Agent 文件修改后预览更新。
- Requirement 草稿确认、状态转换和沙箱写入范围通过 `npm test` 覆盖。
- 未授权的文件或命令操作不会被静默放行。

真实 Codex 集成测试需要本机已安装 Codex CLI，并完成 Codex 当前配置所需的认证和 Provider 配置（可为官方服务或兼容的第三方服务）。没有实际运行过的能力不得标记为已验证。

## 10. 暂不纳入

- Tauri 桌面封装与安装包。
- 多 Agent、云端 Agent 和多人协作。
- 数据库驱动的文档正文存储。
- 复杂版本分支、差异合并和历史回滚 UI。
- Design System 编辑器。
- 原型元素级选中编辑和独立交互说明。
- 生产代码生成。
- 与第一阶段闭环无关的复杂基础设施。
