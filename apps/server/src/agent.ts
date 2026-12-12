import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { Hono } from "hono";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { getRequirementSandbox, getRequirementWorkflow } from "./workflow";
import { createAgentTask, listAgentTasks, resolveDomainTask, updateAgentTask, type AgentTaskDefinition } from "./tasks";

type RpcMessage = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { message?: string; code?: number };
};
type PendingRequest = { resolve: (value: any) => void; reject: (error: Error) => void };
type AgentEvent = { type: string; data: unknown; at: string };

type RuntimeInfo = {
  model: { id: string | null; name: string | null };
  provider: {
    id: string | null;
    name: string;
    kind: "official" | "gateway" | "custom" | "local" | "cloud" | "unknown";
    host: string | null;
  };
  authentication: {
    type: string | null;
    label: string;
    planType: string | null;
    requiresOpenaiAuth: boolean | null;
  };
  checkedAt: string;
  warnings: string[];
};


const router = new Hono();
const dataDir = path.resolve(process.env.PDS_DATA_DIR ?? path.join(os.homedir(), ".pds"));
const stateFile = path.join(dataDir, "agent-state.json");
const workspaceRoot = path.resolve(process.env.PDS_WORKSPACE ?? path.join(process.cwd(), ".pds-workspace"));
const subscribers = new Set<(event: AgentEvent) => void>();
const pending = new Map<string | number, PendingRequest>();
const approvals = new Map<string | number, { method: string; params: Record<string, unknown> }>();
let child: ChildProcessWithoutNullStreams | null = null;
let initialized = false;
let connecting: Promise<void> | null = null;
let requestId = 0;
let activeTurnId: string | null = null;
let activeTaskId: string | null = null;
let lastError: string | null = null;
let outputBuffer = "";
let savedThreadId: string | null = null;
let savedThreadName = "新对话";
let savedThreads: { threadId: string; name: string; updatedAt: string; projectPath?: string | null; requirementPath?: string | null }[] = [];
let runtimeInfo: RuntimeInfo | null = null;

function isSafeContextPath(value: unknown, projectPath?: string): value is string {
  if (typeof value !== "string" || value.startsWith("/") || value.includes("..") || value.includes("\\")) return false;
  const parts = value.split("/");
  if (parts.some((part) => !part || part.startsWith("."))) return false;
  if (parts[0] !== "projects" || parts.length < 2) return false;
  return !projectPath || value.startsWith(projectPath + "/requirements/");
}

async function readContextFile(relativePath: string, limit = 12000): Promise<string | null> {
  const parts = relativePath.split("/");
  let current = workspaceRoot;
  try {
    for (const part of parts) {
      current = path.join(current, part);
      if ((await fs.lstat(current)).isSymbolicLink()) return null;
    }
    const stat = await fs.stat(current);
    if (!stat.isFile() || stat.size > limit) return null;
    return await fs.readFile(current, "utf8");
  } catch { return null; }
}

async function collectProjectFiles(projectPath: string): Promise<string[]> {
  const root = path.join(workspaceRoot, projectPath);
  const result: string[] = [];
  async function visit(directory: string, relative: string, depth: number): Promise<void> {
    if (depth > 3 || result.length >= 6) return;
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (result.length >= 6) break;
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "requirements" || entry.isSymbolicLink()) continue;
      const childRelative = path.posix.join(relative, entry.name);
      const childAbsolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(childAbsolute, childRelative, depth + 1);
      else if (entry.isFile() && [".md", ".markdown", ".txt", ".json"].includes(path.extname(entry.name).toLowerCase()) && entry.name.toLowerCase() !== "project.md") {
        const content = await readContextFile(childRelative, 8000);
        if (content) result.push("### " + childRelative + "\n" + content);
      }
    }
  }
  await visit(root, projectPath, 0);
  return result;
}
async function collectMdssFiles(): Promise<string[]> {
  const root = path.join(workspaceRoot, "design-systems", "mdss");
  const result: string[] = [];
  async function visit(directory: string, relative: string, depth: number): Promise<void> {
    if (depth > 4 || result.length >= 8) return;
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (result.length >= 8) break;
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const childRelative = path.posix.join(relative, entry.name);
      const childAbsolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(childAbsolute, childRelative, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        const content = await readContextFile(childRelative, 8000);
        if (content) result.push("### " + childRelative + "\n" + content);
      }
    }
  }
  await visit(root, "design-systems/mdss", 0);
  return result;
}
async function buildAgentMessage(text: string, projectPath?: string, requirementPath?: string, task?: AgentTaskDefinition): Promise<string> {
  const validProject = isSafeContextPath(projectPath) && projectPath.split("/").length === 2 ? projectPath : undefined;
  const validRequirement = validProject && isSafeContextPath(requirementPath, validProject) && requirementPath.split("/").length === 4 ? requirementPath : undefined;
  const files: string[] = [];
  if (validProject) {
    const content = await readContextFile(validProject + "/project.md");
    if (content) files.push("### " + validProject + "/project.md\n" + content);
    files.push(...await collectProjectFiles(validProject));
  }
  if (validRequirement) {
    for (const name of ["requirement.md", "PRD.md", "prototype/index.html", "prototype/styles.css", "prototype/script.js"]) {
      const content = await readContextFile(validRequirement + "/" + name, 18000);
      if (content) files.push("### " + validRequirement + "/" + name + "\n" + content);
    }
  }
  files.push(...await collectMdssFiles());
  const instructions = [
    "你正在 PDS（Product Design Studio）中协助产品经理。工作区根目录为：" + workspaceRoot,
    "当前 Project：" + (validProject || "未选择") + "；当前 Requirement：" + (validRequirement || "未选择"),
    "工作方式必须遵循产品经理协作流程，不能把用户第一句话直接当成完整需求并立即写文件。",
    "当用户提出一个新的产品想法或新 Requirement 时，第一阶段先做需求探索：复述你理解的目标，识别关键未知信息，提出少量、具体、容易回答的问题；根据用户回答继续追问。不要一次性抛出冗长问卷，也不要擅自补齐会影响产品方向的业务规则。",
    "在新 Requirement 尚未确认前，只能在对话中讨论、分析和整理，不得创建或修改 requirement.md、PRD.md、prototype/ 等需求产物。信息足够后，先给出简明的需求概要，至少包含目标用户、要解决的问题、核心场景/流程、功能范围、关键规则、明确不做的内容和仍待确认事项，并明确询问用户是否按此方向生成。只有用户明确表示确认、认可、按此执行等，才开始写文件。",
    "用户回答问题不等于确认完整需求；用户说继续探索也不等于授权生成。若用户指出概要有误，先修订概要再确认。不要用含糊的‘好的’自行推断未明确的关键业务规则。",
    "对于已有 Requirement，用户明确要求的局部修改可以直接执行；但如果修改会改变目标用户、核心流程、范围或关键业务规则，先说明影响并征求确认。纯文字润色、补充明确细节和原型小调整无需重复确认。",
    "用户只是询问、头脑风暴、比较方案或要求解释时，不要创建项目或需求文件。手动新建 Project 由 PDS 界面完成；除非用户明确要求 Agent 创建 Project，否则不要仅凭一句产品想法擅自创建项目。",
    "本地工作区文件是唯一真实数据源。创建或修改产物时必须写入真实文件，不要只在回复中展示代码。",
    "PDS 已原生支持 Markdown 文档渲染和 HTML 原型隔离预览。你只负责分析需求并创建或修改工作区文件；完成写入后由 PDS 自动刷新和展示。",
    "严禁为了查看或验证原型而启动本地 Web 服务、开发服务器、预览服务器或后台进程；严禁运行 npm/pnpm/yarn/bun 的 dev、start、build、test、preview 等命令，严禁安装依赖或搭建临时展示环境。不要打开浏览器或尝试自行渲染页面。静态 HTML/CSS/JS 文件由 PDS 直接预览。",
    "除非用户明确要求修改 PDS 自身代码并明确要求验证，否则不要执行构建、测试或启动项目。不要为了完成普通产品需求而修改 package.json、增加依赖或创建运行脚本。",
    "唯一目录规则：每个 Project 必须位于 projects/<project-id>/，Project 主文件为 projects/<project-id>/project.md；该目录必须包含 requirements/ 子目录。每个 Requirement 必须且只能位于 projects/<project-id>/requirements/<requirement-id>/ 下，基础文件为 requirement.md；PRD.md 和 prototype/index.html 按需求需要创建。禁止在工作区根目录创建 requirements/，禁止创建与 Project 平级的 Requirement。",
    "创建新 Project 时，必须一次性创建 projects/<英文slug>/、projects/<英文slug>/project.md 和 projects/<英文slug>/requirements/。如果用户同时描述了具体产品需求，再在该 Project 的 requirements/<英文slug>/ 下创建 Requirement；如果用户只要求创建项目，不要虚构需求。",
    "创建新 Requirement 时，必须先确认当前 Project 路径；只允许写入当前 Project 的 requirements/<英文slug>/。没有选中 Project 且工作区存在多个 Project 时，先询问用户归属，不得猜测。没有任何 Project 时，只有用户明确要求创建项目或需求所属项目可从输入中唯一确定，才先创建 Project。",
    "已有 Project / Requirement 上下文时优先在当前目录维护，不要擅自新建另一个 Project 或需求。当前 Requirement 已存在时，修改其 requirement.md、PRD.md 或 prototype/；不要另建目录绕开现有产物。PRD 与原型可以独立创建和修改。",
    "路径必须使用工作区相对路径，并严格遵循 projects/<project-id>/requirements/<requirement-id>/；写入前检查目标是否已存在，禁止覆盖无关文件。禁止把需求写到 projects/ 之外或工作区根目录 requirements/。",
    "原型资源使用 prototype/ 内相对路径，保证本地预览可加载。",
    "只遵循本轮实际提供的 MDSS 规则；如果没有提供 MDSS 内容，不要虚构设计令牌或组件。",
    "完成后列出实际写入的工作区相对路径和变更摘要。"
  ].join("\n");
  let workflowGuidance = "";
  if (!validProject) {
    workflowGuidance = "\n\n当前没有选中的 Project。请先询问用户选择或创建 Project；不要生成需求提案标记，也不要创建或修改任何文件。";
  } else if (!validRequirement) {
    workflowGuidance = [
      "",
      "当前已选择 Project，但没有选择 Requirement。先判断用户本轮是在普通讨论，还是明确提出一个新的产品需求/功能设计工作。",
      "如果用户只是在询问、解释、比较方案或头脑风暴，正常回答即可；不要创建需求草稿，不要输出任何 PDS 工作流标记。",
      "如果用户确实提出新需求，进入需求探索：先复述理解、识别未知信息并提出少量具体问题。首次进入探索时，在回复末尾附加 pds-requirement-exploration 代码块，内容为 active，用于让 PDS 记录探索阶段。",
      "需求探索阶段由 PDS 使用 read-only 沙箱执行，任何文件写入都会被系统级沙箱阻止。信息足够后，先展示需求概要，再附加且只附加一个 pds-requirement-proposal JSON 代码块，字段必须为 title、goal、targetUsers、problem、scenarios、features、rules、exclusions、openQuestions；列表字段必须是字符串数组。",
      "只有用户在 PDS 界面点击「确认需求并创建」后，PDS 才会创建 Requirement 目录和 requirement.md。用户在对话中说‘确认’不构成写入授权；继续通过对话澄清时，应更新概要。"
    ].join("\n");
  } else {
    const workflow = await getRequirementWorkflow(validRequirement, workspaceRoot).catch(() => null);
    workflowGuidance = workflow
      ? "\n\n当前 PDS Requirement 工作流阶段：" + workflow.phase + "。仅当阶段为 design 或 review 时允许写入；completed 阶段只读，重新打开后才能继续修改。阶段状态由 PDS 服务端控制。"
      : "\n\n当前 Requirement 工作流状态无法读取，本轮按只读方式处理。";
  }
  const contextText = files.join("\n\n").slice(0, 48_000);
  return instructions + workflowGuidance + (task ? "\n\n## PDS 领域任务\n任务 ID：" + task.id + "\n任务名称：" + task.label + "\n" + task.instruction : validRequirement ? "\n\n本轮未识别为明确的领域执行任务，因此按普通讨论处理，PDS 已将本轮设为只读。若用户希望修改产物，请先澄清要生成或修改 PRD、原型中的哪一项，不得尝试写入文件。" : "") + (contextText ? "\n\n## 当前项目与 MDSS 文件内容\n" + contextText : "\n\n当前没有可读取的项目或 MDSS 文件内容。") + "\n\n## 用户本轮消息\n" + text;
}

function emit(type: string, data: unknown) {
  const event = { type, data, at: new Date().toISOString() };
  for (const subscriber of subscribers) subscriber(event);
}

async function loadState() {
  try {
    const state = JSON.parse(await fs.readFile(stateFile, "utf8")) as { threadId?: string; threadName?: string; threads?: { threadId: string; name: string; updatedAt: string }[] };
    savedThreadId = state.threadId ?? null;
    savedThreadName = state.threadName ?? "新对话";
    savedThreads = Array.isArray(state.threads) ? state.threads : [];
    if (savedThreadId && !savedThreads.some((thread) => thread.threadId === savedThreadId)) {
      savedThreads.unshift({ threadId: savedThreadId, name: savedThreadName, updatedAt: new Date().toISOString() });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("Unable to read PDS Agent state:", error);
    }
  }
}

async function saveState() {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(stateFile, JSON.stringify({ threadId: savedThreadId, threadName: savedThreadName, threads: savedThreads }, null, 2), "utf8");
}

function send(message: Record<string, unknown>) {
  if (!child || child.killed || !child.stdin.writable) throw new Error("Codex App Server is not connected");
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function rpc(method: string, params: Record<string, unknown> = {}) {
  const id = "pds-" + ++requestId;
  return new Promise<any>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      send({ id, method, params });
    } catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function resolveServerRequest(message: RpcMessage) {
  if (message.id === undefined || !message.method) return false;
  const params = message.params ?? {};
  const method = message.method;
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "item/fileChange/requestApproval" ||
    method === "item/permissions/requestApproval"
  ) {
    approvals.set(message.id, { method, params });
    emit("approval/requested", { requestId: message.id, method, ...params });
    return true;
  }
  emit("agent/server-request", { requestId: message.id, method, params });
  return true;
}

function handleMessage(message: RpcMessage) {
  if (message.id !== undefined && pending.has(message.id)) {
    const request = pending.get(message.id)!;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message ?? "Codex request failed"));
    else request.resolve(message.result);
    return;
  }
  if (message.method && message.id !== undefined) {
    resolveServerRequest(message);
    return;
  }
  if (message.method) {
    const params = message.params ?? {};
    if (message.method === "turn/started") {
      activeTurnId = String((params.turn as { id?: string } | undefined)?.id ?? "") || activeTurnId;
      emit("turn/started", params);
    } else if (message.method === "turn/completed") {
      activeTurnId = null;
      if (activeTaskId) {
        const turn = record(params.turn);
        const status = turn.status === "interrupted" ? "interrupted" : turn.status === "failed" ? "failed" : "completed";
        const taskId = activeTaskId;
        activeTaskId = null;
        void updateAgentTask(taskId, status).then((task) => { if (task) emit("task/updated", task); }).catch((error) => emit("task/error", { taskId, message: String(error) }));
      }
      emit("turn/completed", params);
    } else if (message.method === "error") {
      const error = params.error as { message?: string } | undefined;
      if (activeTaskId) {
        const taskId = activeTaskId;
        activeTaskId = null;
        void updateAgentTask(taskId, "failed", error?.message ?? "Codex reported an error").then((task) => { if (task) emit("task/updated", task); }).catch(() => undefined);
      }
      emit("agent/error", { message: error?.message ?? "Codex reported an error", ...params });
    } else {
      emit(message.method, params);
    }
  }
}

function stopProcess(reason: string) {
  initialized = false;
  child = null;
  activeTurnId = null;
  if (activeTaskId) {
    const taskId = activeTaskId;
    activeTaskId = null;
    void updateAgentTask(taskId, "failed", reason).then((task) => { if (task) emit("task/updated", task); }).catch(() => undefined);
  }
  approvals.clear();
  lastError = reason;
  for (const [id, request] of pending) {
    request.reject(new Error(reason));
    pending.delete(id);
  }
  emit("connection/closed", { error: reason });
}


function record(value: unknown): Record<string, any> {
  return value && typeof value === "object" ? value as Record<string, any> : {};
}

function safeHost(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return new URL(value).host || null;
  } catch {
    return null;
  }
}

function authLabel(type: string | null, requiresOpenaiAuth: boolean | null): string {
  if (type === "chatgpt") return "ChatGPT 账号认证";
  if (type === "apiKey" || type === "apikey") return "API Key 认证";
  if (type === "amazonBedrock") return "Amazon Bedrock / AWS 认证";
  if (type === "chatgptAuthTokens") return "外部 ChatGPT Token";
  if (type === "agentIdentity") return "Agent 身份认证";
  if (type === "personalAccessToken") return "Personal Access Token";
  if (type === "bedrockApiKey") return "Bedrock API Key";
  if (requiresOpenaiAuth === false) return "当前 Provider 不要求 OpenAI 账号认证";
  if (requiresOpenaiAuth === true) return "需要 OpenAI 账号认证";
  return "认证方式未知";
}

async function refreshRuntimeInfo(): Promise<RuntimeInfo> {
  const [accountResult, configResult, modelsResult] = await Promise.allSettled([
    rpc("account/read", { refreshToken: false }),
    rpc("config/read", { includeLayers: false }),
    rpc("model/list", { limit: 100, includeHidden: false }),
  ]);

  const warnings: string[] = [];
  const accountResponse = accountResult.status === "fulfilled" ? record(accountResult.value) : {};
  const configResponse = configResult.status === "fulfilled" ? record(configResult.value) : {};
  const modelResponse = modelsResult.status === "fulfilled" ? record(modelsResult.value) : {};
  if (accountResult.status === "rejected") warnings.push("无法读取 Codex 认证状态");
  if (configResult.status === "rejected") warnings.push("无法读取 Codex Provider 配置");
  if (modelsResult.status === "rejected") warnings.push("无法读取当前模型列表");

  const account = record(accountResponse.account);
  const config = record(configResponse.config ?? configResponse);
  const providerId = typeof config.model_provider === "string" ? config.model_provider : null;
  const providerConfigs = record(config.model_providers);
  const providerConfig = providerId ? record(providerConfigs[providerId]) : {};
  const configuredBaseUrl = typeof providerConfig.base_url === "string"
    ? providerConfig.base_url
    : (!providerId || providerId === "openai") && typeof config.openai_base_url === "string"
      ? config.openai_base_url : null;
  const host = safeHost(configuredBaseUrl);
  const requiresOpenaiAuth = typeof accountResponse.requiresOpenaiAuth === "boolean"
    ? accountResponse.requiresOpenaiAuth
    : null;
  const accountType = typeof account.type === "string" ? account.type : null;
  const providerNameFromConfig = typeof providerConfig.name === "string" ? providerConfig.name : null;
  const modelEntries = Array.isArray(modelResponse.data) ? modelResponse.data : [];
  const defaultModel = modelEntries.find((entry: unknown) => record(entry).isDefault === true) ?? modelEntries[0];
  const modelId = typeof config.model === "string"
    ? config.model
    : typeof record(defaultModel).model === "string" ? record(defaultModel).model
      : typeof record(defaultModel).id === "string" ? record(defaultModel).id : null;
  const modelName = typeof record(defaultModel).displayName === "string" && modelId === record(defaultModel).model
    ? record(defaultModel).displayName
    : modelId;

  let providerKind: RuntimeInfo["provider"]["kind"] = "unknown";
  let providerName = providerNameFromConfig ?? providerId ?? "未识别的默认 Provider";
  if (providerId === "ollama" || providerId === "lmstudio") {
    providerKind = "local";
    providerName = providerNameFromConfig ?? (providerId === "ollama" ? "Ollama" : "LM Studio");
  } else if (providerId === "amazon-bedrock" || providerId === "amazon-bedrock-runtime" || providerId === "gcp") {
    providerKind = "cloud";
    providerName = providerNameFromConfig ?? (providerId === "gcp" ? "Google Vertex AI" : "Amazon Bedrock");
  } else if (providerId && providerId !== "openai") {
    providerKind = "custom";
  } else if (host) {
    const isOpenAiHost = host === "api.openai.com" || host.endsWith(".openai.com");
    providerKind = isOpenAiHost ? "official" : "gateway";
    providerName = providerNameFromConfig ?? (isOpenAiHost ? "OpenAI 官方服务" : "自定义模型网关");
  } else if (requiresOpenaiAuth === true || (requiresOpenaiAuth !== false && (accountType === "chatgpt" || accountType === "apiKey"))) {
    providerKind = "official";
    providerName = "OpenAI 官方服务";
  } else if (accountType === "amazonBedrock") {
    providerKind = "cloud";
    providerName = "Amazon Bedrock";
  } else if (requiresOpenaiAuth === false) {
    providerKind = "unknown";
    providerName = "非 OpenAI Provider（具体来源未识别）";
  }

  const info: RuntimeInfo = {
    model: { id: modelId, name: modelName },
    provider: {
      id: providerId,
      name: providerName,
      kind: providerKind,
      host,
    },
    authentication: {
      type: accountType,
      label: authLabel(accountType, requiresOpenaiAuth),
      planType: typeof account.planType === "string" ? account.planType : null,
      requiresOpenaiAuth,
    },
    checkedAt: new Date().toISOString(),
    warnings,
  };
  runtimeInfo = info;
  emit("runtime/info", info);
  return info;
}

async function connect() {
  if (initialized && child && !child.killed) return;
  if (connecting) return connecting;
  connecting = (async () => {
    await loadState();
    const childProcess = spawn(process.env.CODEX_BIN ?? "codex", ["app-server", "--listen", "stdio://"], {
      cwd: workspaceRoot,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    child = childProcess;
    lastError = null;
    outputBuffer = "";
    const lines = createInterface({ input: childProcess.stdout });
    lines.on("line", (line) => {
      try {
        handleMessage(JSON.parse(line) as RpcMessage);
      } catch {
        emit("agent/log", { level: "warn", message: "Received an invalid App Server message" });
      }
    });
    childProcess.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      outputBuffer = (outputBuffer + text).slice(-4000);
      emit("agent/log", { level: "info", message: text.trim() });
    });
    childProcess.on("error", (error) => stopProcess(error.message));
    childProcess.on("exit", (code, signal) => {
      lines.close();
      stopProcess(`Codex App Server exited (code=${code ?? "null"}, signal=${signal ?? "none"})${outputBuffer ? `: ${outputBuffer.trim().slice(-1000)}` : ""}`);
    });
    try {
      await rpc("initialize", {
        clientInfo: { name: "pds", title: "PDS", version: "0.1.0" },
      });
      send({ method: "initialized", params: {} });
      initialized = true;
      await refreshRuntimeInfo();
      if (savedThreadId) {
        try {
          await rpc("thread/resume", { threadId: savedThreadId, excludeTurns: true });
          emit("thread/resumed", { threadId: savedThreadId, name: savedThreadName });
        } catch (error) {
          emit("thread/resume-failed", { threadId: savedThreadId, message: error instanceof Error ? error.message : String(error) });
        }
      }
      emit("connection/ready", { threadId: savedThreadId, threadName: savedThreadName });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      lastError = message;
      childProcess.kill();
      throw new Error(message.includes("ENOENT") ? "找不到 codex 命令。请先安装 Codex CLI 并完成官方登录。" : message);
    }
  })().finally(() => { connecting = null; });
  return connecting;
}

async function createThread(context: { projectPath?: string | null; requirementPath?: string | null } = {}) {
  await connect();
  const result = await rpc("thread/start", {
    cwd: workspaceRoot,
    approvalPolicy: "on-request",
    sandbox: "workspace-write",
    serviceName: "pds",
  });
  savedThreadId = result.thread.id as string;
  savedThreadName = (result.thread.name as string | undefined) ?? "新对话";
  activeTurnId = null;
  savedThreads = [{ threadId: savedThreadId, name: savedThreadName, updatedAt: new Date().toISOString(), projectPath: context.projectPath ?? null, requirementPath: context.requirementPath ?? null }, ...savedThreads.filter((thread) => thread.threadId !== savedThreadId)].slice(0, 100);
  await saveState();
  emit("thread/started", { threadId: savedThreadId, name: savedThreadName });
  return { threadId: savedThreadId, name: savedThreadName };
}

async function ensureThread() {
  await connect();
  if (!savedThreadId) return createThread();
  return { threadId: savedThreadId, name: savedThreadName };
}

router.get("/status", async (c) => {
  await loadState();
  return c.json({
    connected: initialized && Boolean(child && !child.killed),
    connecting: Boolean(connecting),
    threadId: savedThreadId,
    threadName: savedThreadName,
    projectPath: savedThreads.find((thread) => thread.threadId === savedThreadId)?.projectPath ?? null,
    requirementPath: savedThreads.find((thread) => thread.threadId === savedThreadId)?.requirementPath ?? null,
    activeTurnId,
    error: lastError,
    codexCommand: process.env.CODEX_BIN ?? "codex",
    runtimeInfo,
  });
});

router.post("/connect", async (c) => {
  try {
    await connect();
    return c.json({ connected: true, threadId: savedThreadId, threadName: savedThreadName, runtimeInfo });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});


router.get("/info", async (c) => {
  try {
    await connect();
    return c.json({ runtimeInfo: await refreshRuntimeInfo() });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.post("/threads", async (c) => {
  try {
    const body = await c.req.json<{ projectPath?: string | null; requirementPath?: string | null }>().catch(() => ({}));
    return c.json(await createThread(body));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.get("/threads", async (c) => {
  try {
    await loadState();
    try {
      await connect();
      const result = await rpc("thread/list", { limit: 100, sortKey: "updated_at", sortDirection: "desc", cwd: workspaceRoot, sourceKinds: ["appServer", "cli", "vscode"] });
      const discovered = Array.isArray(result.data) ? result.data : [];
      const listed = discovered.map((thread: Record<string, any>) => {
        const threadId = String(thread.id ?? "");
        const known = savedThreads.find((item) => item.threadId === threadId);
        const timestamp = typeof thread.updatedAt === "number" ? thread.updatedAt : typeof thread.createdAt === "number" ? thread.createdAt : 0;
        return {
          threadId,
          name: String(thread.name || known?.name || thread.preview || "新对话"),
          updatedAt: timestamp ? new Date(timestamp * 1000).toISOString() : known?.updatedAt ?? new Date().toISOString(),
          projectPath: known?.projectPath ?? null,
          requirementPath: known?.requirementPath ?? null,
        };
      }).filter((thread: { threadId: string }) => Boolean(thread.threadId));
      const discoveredIds = new Set(listed.map((thread: { threadId: string }) => thread.threadId));
      savedThreads = [...listed, ...savedThreads.filter((thread) => !discoveredIds.has(thread.threadId))].slice(0, 100);
      await saveState();
    } catch (error) {
      emit("agent/log", { level: "warn", message: "Unable to list Codex threads; using saved PDS session index: " + (error instanceof Error ? error.message : String(error)) });
    }
    return c.json({ threads: savedThreads });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.post("/threads/:threadId/resume", async (c) => {
  try {
    await connect();
    const threadId = c.req.param("threadId");
    const known = savedThreads.find((thread) => thread.threadId === threadId);
    if (!known) return c.json({ error: "找不到这条历史会话" }, 404);
    const result = await rpc("thread/resume", { threadId, excludeTurns: true });
    savedThreadId = result.thread.id;
    savedThreadName = result.thread.name ?? known.name ?? "历史对话";
    activeTurnId = null;
    known.updatedAt = new Date().toISOString();
    await saveState();
    emit("thread/resumed", { threadId: savedThreadId, name: savedThreadName });
    return c.json({ threadId: savedThreadId, name: savedThreadName, projectPath: known.projectPath ?? null, requirementPath: known.requirementPath ?? null });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.post("/threads/resume", async (c) => {
  try {
    await connect();
    if (!savedThreadId) return c.json({ error: "没有可恢复的会话" }, 404);
    const result = await rpc("thread/resume", { threadId: savedThreadId, excludeTurns: true });
    return c.json({ threadId: result.thread.id, name: result.thread.name ?? savedThreadName });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.post("/messages", async (c) => {
  let createdTaskId: string | null = null;
  try {
    const body = await c.req.json<{ text?: string; projectPath?: string; requirementPath?: string }>();
    const text = body.text?.trim();
    if (!text) return c.json({ error: "消息不能为空" }, 400);
    if (text.length > 20_000) return c.json({ error: "消息不能超过 20000 个字符" }, 400);
    const validProject = typeof body.projectPath === "string" && isSafeContextPath(body.projectPath) && body.projectPath.split("/").length === 2;
    const validRequirement = typeof body.requirementPath === "string" && validProject && isSafeContextPath(body.requirementPath, body.projectPath) && body.requirementPath.split("/").length === 4;
    if (body.requirementPath && !validRequirement) return c.json({ error: "Requirement 必须属于当前 Project" }, 400);
    const thread = await ensureThread();
    if (savedThreadName === "新对话") savedThreadName = text.replace(/\s+/g, " ").slice(0, 32) || "新对话";
    const knownThread = savedThreads.find((item) => item.threadId === thread.threadId);
    if (knownThread) { knownThread.name = savedThreadName; knownThread.updatedAt = new Date().toISOString(); savedThreads = [knownThread, ...savedThreads.filter((item) => item.threadId !== knownThread.threadId)]; }
    await saveState();
    const taskDefinition = resolveDomainTask(text);
    let requirementPhase: string | null = null;
    if (taskDefinition) {
      if (!validProject || !validRequirement) return c.json({ error: "这项操作需要先选择一个已确认的 Requirement。" }, 409);
      const workflow = await getRequirementWorkflow(validRequirement, workspaceRoot);
      requirementPhase = workflow.phase;
      if (workflow.phase === "completed" || !taskDefinition.allowedPhases.includes(workflow.phase)) {
        return c.json({ error: "当前 Requirement 处于「" + workflow.phase + "」阶段，不能执行「" + taskDefinition.label + "」。" }, 409);
      }
    }
    const agentMessage = await buildAgentMessage(text, body.projectPath, body.requirementPath, taskDefinition ?? undefined);
    const baseSandbox = await getRequirementSandbox(body.requirementPath, workspaceRoot);
    const sandboxPolicy = taskDefinition?.access === "write"
      ? baseSandbox
      : { type: "readOnly" as const, networkAccess: false as const };
    if (taskDefinition && validProject && validRequirement) {
      const task = await createAgentTask({
        taskId: taskDefinition.id,
        label: taskDefinition.label,
        threadId: thread.threadId,
        projectPath: validProject,
        requirementPath: validRequirement,
        input: text,
      });
      createdTaskId = task.id;
      activeTaskId = task.id;
      emit("task/updated", task);
    }
    const result = await rpc("turn/start", {
      threadId: thread.threadId,
      input: [{ type: "text", text: agentMessage }],
      sandboxPolicy,
    });
    activeTurnId = result.turn?.id ?? activeTurnId;
    emit("message/accepted", { threadId: thread.threadId, turnId: activeTurnId, taskId: createdTaskId, taskPhase: requirementPhase });
    return c.json({ accepted: true, threadId: thread.threadId, turnId: activeTurnId, taskId: createdTaskId, task: taskDefinition?.id ?? null });
  } catch (error) {
    if (createdTaskId) {
      const task = await updateAgentTask(createdTaskId, "failed", error instanceof Error ? error.message : String(error)).catch(() => null);
      activeTaskId = null;
      if (task) emit("task/updated", task);
    }
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.get("/tasks", async (c) => {
  try {
    const threadId = c.req.query("threadId");
    return c.json({ tasks: await listAgentTasks(threadId) });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});

router.post("/interrupt", async (c) => {
  try {
    if (!savedThreadId || !activeTurnId) return c.json({ error: "当前没有正在运行的任务" }, 409);
    await rpc("turn/interrupt", { threadId: savedThreadId, turnId: activeTurnId });
    return c.json({ interrupted: true });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.post("/approvals/:requestId", async (c) => {
  const key = /^\d+$/.test(c.req.param("requestId")) ? Number(c.req.param("requestId")) : c.req.param("requestId");
  const approval = approvals.get(key);
  if (!approval) return c.json({ error: "审批请求已失效" }, 404);
  try {
    const body = await c.req.json<{ decision?: string }>();
    const allowed = ["accept", "acceptForSession", "decline", "cancel"];
    if (!body.decision || !allowed.includes(body.decision)) return c.json({ error: "无效的审批决定" }, 400);
    send({ id: key, result: { decision: body.decision } });
    approvals.delete(key);
    emit("approval/resolved", { requestId: key, decision: body.decision });
    return c.json({ resolved: true });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.get("/history", async (c) => {
  try {
    await connect();
    const requestedThreadId = c.req.query("threadId") || savedThreadId;
    if (!requestedThreadId || !savedThreads.some((thread) => thread.threadId === requestedThreadId)) return c.json({ threadId: requestedThreadId ?? null, turns: [] });
    const result = await rpc("thread/turns/list", {
      threadId: requestedThreadId,
      limit: 30,
      sortDirection: "desc",
      itemsView: "full",
    });
    return c.json({ threadId: requestedThreadId, turns: [...(result.data ?? [])].reverse() });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 503);
  }
});

router.get("/events", (c) => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const write = (event: AgentEvent) => {
        try {
          controller.enqueue(encoder.encode(`event: agent\ndata: ${JSON.stringify(event)}\n\n`));
        } catch {
          subscribers.delete(write);
        }
      };
      subscribers.add(write);
      write({ type: "stream/ready", data: {}, at: new Date().toISOString() });
      c.req.raw.signal.addEventListener("abort", () => {
        subscribers.delete(write);
        try { controller.close(); } catch { /* already closed */ }
      }, { once: true });
    },
    cancel() { /* subscriber is removed by request abort */ },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});

export default router;
