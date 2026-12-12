import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";

export type RequirementPhase = "exploration" | "confirmation" | "design" | "review" | "completed";
export type RequirementSummary = {
  title: string;
  goal: string;
  targetUsers: string[];
  problem: string;
  scenarios: string[];
  features: string[];
  rules: string[];
  exclusions: string[];
  openQuestions: string[];
};
type Draft = { threadId: string; projectPath: string; phase: "exploration" | "confirmation"; summary?: RequirementSummary; updatedAt: string };
type Workflow = { requirementPath: string; projectPath: string; phase: "design" | "review" | "completed"; createdAt: string; confirmedAt: string; updatedAt: string };
type Store = { drafts: Record<string, Draft>; requirements: Record<string, Workflow> };
type ReadOnlyAccess = { type: "restricted"; includePlatformDefaults: true; readableRoots: string[] };
type SandboxPolicy =
  | { type: "readOnly"; access: ReadOnlyAccess }
  | { type: "workspaceWrite"; writableRoots: string[]; readOnlyAccess: ReadOnlyAccess };

const dataDir = path.resolve(process.env.PDS_DATA_DIR ?? path.join(os.homedir(), ".pds"));
const storeFile = path.join(dataDir, "requirement-workflows.json");
const projectPattern = /^projects\/[a-z0-9][a-z0-9-]{0,47}$/;
const requirementPattern = /^projects\/[a-z0-9][a-z0-9-]{0,47}\/requirements\/[a-z0-9][a-z0-9-]{0,63}$/;

function emptyStore(): Store { return { drafts: {}, requirements: {} }; }
async function readStore(): Promise<Store> {
  try {
    const value = JSON.parse(await fs.readFile(storeFile, "utf8")) as Partial<Store>;
    return { drafts: value.drafts ?? {}, requirements: value.requirements ?? {} };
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
function validateProjectPath(value: string) {
  if (!projectPattern.test(value)) throw new Error("无效的 Project 路径");
}
function validateRequirementPath(value: string) {
  if (!requirementPattern.test(value)) throw new Error("无效的 Requirement 路径");
}
function cleanString(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function cleanList(value: unknown, maxItems = 20): string[] {
  return Array.isArray(value) ? value.slice(0, maxItems).map((item) => cleanString(item, 500)).filter(Boolean) : [];
}
export function normalizeRequirementSummary(value: unknown): RequirementSummary {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const summary: RequirementSummary = {
    title: cleanString(raw.title, 100),
    goal: cleanString(raw.goal, 2000),
    targetUsers: cleanList(raw.targetUsers),
    problem: cleanString(raw.problem, 2000),
    scenarios: cleanList(raw.scenarios),
    features: cleanList(raw.features),
    rules: cleanList(raw.rules),
    exclusions: cleanList(raw.exclusions),
    openQuestions: cleanList(raw.openQuestions),
  };
  if (!summary.title || !summary.goal || !summary.problem) throw new Error("需求概要至少需要包含标题、目标和要解决的问题");
  return summary;
}
export async function beginRequirementExploration(threadId: string, projectPath: string) {
  validateProjectPath(projectPath);
  const store = await readStore();
  const current = store.drafts[threadId];
  if (!current || current.projectPath !== projectPath) {
    store.drafts[threadId] = { threadId, projectPath, phase: "exploration", updatedAt: new Date().toISOString() };
  } else if (current.phase !== "exploration") {
    current.phase = "exploration";
    delete current.summary;
    current.updatedAt = new Date().toISOString();
  }
  await writeStore(store);
  return store.drafts[threadId];
}
export async function saveRequirementProposal(threadId: string, projectPath: string, value: unknown) {
  validateProjectPath(projectPath);
  const summary = normalizeRequirementSummary(value);
  const store = await readStore();
  const draft = store.drafts[threadId];
  if (!draft || draft.projectPath !== projectPath) throw new Error("找不到当前会话的需求探索记录");
  draft.phase = "confirmation";
  draft.summary = summary;
  draft.updatedAt = new Date().toISOString();
  await writeStore(store);
  return draft;
}
export async function getRequirementDraft(threadId: string) {
  const store = await readStore();
  return store.drafts[threadId] ?? null;
}
function slugify(value: string) {
  return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 56) || "requirement-" + Date.now().toString(36);
}
function markdownForSummary(summary: RequirementSummary) {
  const section = (title: string, values: string[]) => values.length ? "## " + title + "\n\n" + values.map((value) => "- " + value).join("\n") + "\n\n" : "";
  return [
    "# " + summary.title, "", "## 目标", "", summary.goal, "",
    "## 要解决的问题", "", summary.problem, "",
    section("目标用户", summary.targetUsers),
    section("核心场景", summary.scenarios),
    section("功能范围", summary.features),
    section("关键规则", summary.rules),
    section("明确不做", summary.exclusions),
    section("待确认事项", summary.openQuestions),
    "## 工作流状态", "", "需求已由用户确认，进入设计阶段。", "",
  ].join("\n");
}
export async function confirmRequirementDraft(threadId: string, workspaceRoot: string) {
  const store = await readStore();
  const draft = store.drafts[threadId];
  if (!draft || draft.phase !== "confirmation" || !draft.summary) throw new Error("当前没有等待确认的需求概要");
  validateProjectPath(draft.projectPath);
  const projectsRoot = path.resolve(workspaceRoot, "projects");
  const projectRoot = path.resolve(workspaceRoot, draft.projectPath);
  const relativeProject = path.relative(projectsRoot, projectRoot);
  if (!relativeProject || relativeProject.startsWith("..") || path.isAbsolute(relativeProject)) throw new Error("Project 路径越界");
  const projectsStat = await fs.lstat(projectsRoot);
  if (!projectsStat.isDirectory() || projectsStat.isSymbolicLink()) throw new Error("Projects 目录不安全");
  const projectStat = await fs.lstat(projectRoot);
  if (!projectStat.isDirectory() || projectStat.isSymbolicLink()) throw new Error("Project 目录不存在或不安全");
  const requirementsRoot = path.join(projectRoot, "requirements");
  try {
    const requirementsStat = await fs.lstat(requirementsRoot);
    if (!requirementsStat.isDirectory() || requirementsStat.isSymbolicLink()) throw new Error("Requirements 目录不安全");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await fs.mkdir(requirementsRoot);
  }
  const base = slugify(draft.summary.title);
  let slug = base;
  for (let index = 2; ; index++) {
    try { await fs.lstat(path.join(requirementsRoot, slug)); slug = base + "-" + index; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") break; throw error; }
  }
  const requirementPath = draft.projectPath + "/requirements/" + slug;
  const requirementRoot = path.join(workspaceRoot, requirementPath);
  await fs.mkdir(requirementRoot);
  const now = new Date().toISOString();
  await fs.writeFile(path.join(requirementRoot, "requirement.md"), markdownForSummary(draft.summary), "utf8");
  store.requirements[requirementPath] = {
    requirementPath, projectPath: draft.projectPath, phase: "design",
    createdAt: now, confirmedAt: now, updatedAt: now,
  };
  delete store.drafts[threadId];
  await writeStore(store);
  return { requirementPath, projectPath: draft.projectPath, summary: draft.summary, phase: "design" as const };
}
export async function getRequirementWorkflow(requirementPath: string, workspaceRoot: string) {
  validateRequirementPath(requirementPath);
  const segments = requirementPath.split("/");
  const projectsRoot = path.resolve(workspaceRoot, "projects");
  const projectRoot = path.resolve(workspaceRoot, segments.slice(0, 2).join("/"));
  const requirementsRoot = path.join(projectRoot, "requirements");
  const absolute = path.resolve(workspaceRoot, requirementPath);
  const projectsStat = await fs.lstat(projectsRoot);
  const projectStat = await fs.lstat(projectRoot);
  const requirementsStat = await fs.lstat(requirementsRoot);
  const stat = await fs.lstat(absolute);
  if ([projectsStat, projectStat, requirementsStat, stat].some((item) => !item.isDirectory() || item.isSymbolicLink())) {
    throw new Error("Requirement 路径不存在或不安全");
  }
  const store = await readStore();
  let workflow = store.requirements[requirementPath];
  if (!workflow) {
    const now = new Date().toISOString();
    workflow = {
      requirementPath,
      projectPath: requirementPath.split("/").slice(0, 2).join("/"),
      phase: "design",
      createdAt: now,
      confirmedAt: now,
      updatedAt: now,
    };
    store.requirements[requirementPath] = workflow;
    await writeStore(store);
  }
  return workflow;
}
export async function transitionRequirement(requirementPath: string, phase: unknown, workspaceRoot: string) {
  const workflow = await getRequirementWorkflow(requirementPath, workspaceRoot);
  const allowed: Record<string, RequirementPhase[]> = {
    design: ["review"],
    review: ["design", "completed"],
    completed: ["design"],
  };
  if (typeof phase !== "string" || !allowed[workflow.phase]?.includes(phase as RequirementPhase)) {
    throw new Error("不允许的需求状态转换：" + workflow.phase + " → " + String(phase));
  }
  workflow.phase = phase as Workflow["phase"];
  workflow.updatedAt = new Date().toISOString();
  const store = await readStore();
  store.requirements[requirementPath] = workflow;
  await writeStore(store);
  return workflow;
}
export async function getRequirementSandbox(requirementPath: string | undefined, workspaceRoot: string): Promise<SandboxPolicy> {
  const readOnlyAccess: ReadOnlyAccess = { type: "restricted", includePlatformDefaults: true, readableRoots: [workspaceRoot] };
  if (!requirementPath) return { type: "readOnly", access: readOnlyAccess };
  try {
    const workflow = await getRequirementWorkflow(requirementPath, workspaceRoot);
    if (workflow.phase === "design" || workflow.phase === "review") {
      return { type: "workspaceWrite", writableRoots: [path.resolve(workspaceRoot, requirementPath)], readOnlyAccess };
    }
  } catch { /* invalid or missing requirement stays read-only */ }
  return { type: "readOnly", access: readOnlyAccess };
}
