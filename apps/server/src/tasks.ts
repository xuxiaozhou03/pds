import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export type AgentTaskStatus = "pending" | "running" | "waiting_user" | "completed" | "failed" | "interrupted";
export type AgentTaskId =
  | "requirement.generate_prd"
  | "requirement.generate_prototype"
  | "requirement.modify_prd"
  | "requirement.modify_prototype"
  | "requirement.review";

export type AgentTaskDefinition = {
  id: AgentTaskId;
  label: string;
  allowedPhases: Array<"design" | "review">;
  access: "write" | "read";
  instruction: string;
};

export type AgentTask = {
  id: string;
  taskId: AgentTaskId;
  label: string;
  threadId: string;
  projectPath: string;
  requirementPath: string;
  status: AgentTaskStatus;
  input: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
};

const dataDir = path.resolve(process.env.PDS_DATA_DIR ?? path.join(os.homedir(), ".pds"));
const storeFile = path.join(dataDir, "agent-tasks.json");

export const agentTaskDefinitions: Record<AgentTaskId, AgentTaskDefinition> = {
  "requirement.generate_prd": {
    id: "requirement.generate_prd", label: "生成 PRD", allowedPhases: ["design", "review"], access: "write",
    instruction: "当前领域任务是生成 PRD。基于已确认的 Requirement、Project 和 MDSS 上下文创建或完善当前 Requirement 目录中的 PRD.md。不要修改原型，除非用户明确同时要求。",
  },
  "requirement.generate_prototype": {
    id: "requirement.generate_prototype", label: "生成原型", allowedPhases: ["design", "review"], access: "write",
    instruction: "当前领域任务是生成原型。基于已确认的 Requirement、PRD（若存在）、Project 和 MDSS 上下文创建或完善 prototype/index.html 及必要的 prototype 资源。不要修改 PRD，除非用户明确同时要求。",
  },
  "requirement.modify_prd": {
    id: "requirement.modify_prd", label: "修改 PRD", allowedPhases: ["design", "review"], access: "write",
    instruction: "当前领域任务是修改 PRD。只根据用户本轮要求修改当前 Requirement 的 PRD.md；保持其他产物不变，除非用户明确要求联动修改。",
  },
  "requirement.modify_prototype": {
    id: "requirement.modify_prototype", label: "修改原型", allowedPhases: ["design", "review"], access: "write",
    instruction: "当前领域任务是修改原型。只根据用户本轮要求修改当前 Requirement 的 prototype/ 文件；保持 PRD 和其他产物不变，除非用户明确要求联动修改。",
  },
  "requirement.review": {
    id: "requirement.review", label: "评审需求", allowedPhases: ["design", "review"], access: "read",
    instruction: "当前领域任务是评审当前 Requirement。检查 requirement.md、PRD 和原型（若存在），输出问题、风险、缺失和建议，按严重程度组织。此任务是只读评审，不得修改任何文件。",
  },
};

type Store = { tasks: AgentTask[] };
function emptyStore(): Store { return { tasks: [] }; }
async function readStore(): Promise<Store> {
  try {
    const parsed = JSON.parse(await fs.readFile(storeFile, "utf8")) as Partial<Store>;
    return { tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
}
async function writeStore(store: Store) {
  await fs.mkdir(dataDir, { recursive: true });
  const temporary = storeFile + ".tmp";
  await fs.writeFile(temporary, JSON.stringify(store, null, 2), "utf8");
  await fs.rename(temporary, storeFile);
}

// Only strong, explicit action phrases create a domain task. Exploratory language,
// questions and ordinary discussion remain normal chat and are not classified here.
export function resolveDomainTask(message: string): AgentTaskDefinition | null {
  const text = message.replace(/\s+/g, "");
  const hasPrd = /PRD|需求文档|产品需求文档/i.test(text);
  const hasPrototype = /原型|页面稿|页面设计/.test(text);
  const hasReview = /评审|审查|检查|走查/.test(text);
  const hasModify = /修改|调整|更新|优化|完善|补充|修订/.test(text);
  const hasGenerate = /生成|创建|编写|产出|制作|输出/.test(text);
  const isAskingHow = /怎么|如何|流程|步骤|方式|是什么|介绍|解释|了解/.test(text);

  if (isAskingHow || (hasPrd && hasPrototype)) return null;
  if (hasReview && /(需求|PRD|原型|设计|当前)/i.test(text)) return agentTaskDefinitions["requirement.review"];
  if (hasModify && hasPrd) return agentTaskDefinitions["requirement.modify_prd"];
  if (hasModify && hasPrototype) return agentTaskDefinitions["requirement.modify_prototype"];
  if (hasGenerate && hasPrd) return agentTaskDefinitions["requirement.generate_prd"];
  if (hasGenerate && hasPrototype) return agentTaskDefinitions["requirement.generate_prototype"];
  return null;
}

export async function createAgentTask(input: Omit<AgentTask, "id" | "status" | "createdAt" | "updatedAt">) {
  const store = await readStore();
  const now = new Date().toISOString();
  const task: AgentTask = {
    ...input,
    id: "task-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
    status: "running",
    createdAt: now,
    updatedAt: now,
  };
  store.tasks.unshift(task);
  store.tasks = store.tasks.slice(0, 500);
  await writeStore(store);
  return task;
}

export async function updateAgentTask(taskId: string, status: AgentTaskStatus, error?: string) {
  const store = await readStore();
  const task = store.tasks.find((item) => item.id === taskId);
  if (!task) return null;
  task.status = status;
  task.updatedAt = new Date().toISOString();
  if (error) task.error = error;
  else delete task.error;
  await writeStore(store);
  return task;
}

export async function listAgentTasks(threadId?: string) {
  const store = await readStore();
  return threadId ? store.tasks.filter((task) => task.threadId === threadId) : store.tasks;
}
