import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "pds-workflow-test-"));
const workspaceRoot = path.join(root, "workspace");
process.env.PDS_DATA_DIR = path.join(root, "data");
await mkdir(path.join(workspaceRoot, "projects", "demo", "requirements"), { recursive: true });
const workflow = await import("./workflow");
let confirmedRequirementPath = "";

test("requirement exploration requires explicit confirmation before creation", async () => {
  const threadId = "thread-test-1";
  assert.equal(await workflow.getRequirementDraft("ordinary-discussion"), null);
  await workflow.beginRequirementExploration(threadId, "projects/demo");
  assert.equal((await workflow.getRequirementDraft(threadId))?.phase, "exploration");
  await assert.rejects(() => workflow.confirmRequirementDraft(threadId, workspaceRoot));

  const summary = {
    title: "用户管理",
    goal: "管理后台用户",
    targetUsers: ["系统管理员"],
    problem: "缺少统一的用户管理入口",
    scenarios: ["查询用户"],
    features: ["创建用户", "禁用用户"],
    rules: ["禁用用户不能登录"],
    exclusions: [],
    openQuestions: [],
  };
  await workflow.saveRequirementProposal(threadId, "projects/demo", summary);
  assert.equal((await workflow.getRequirementDraft(threadId))?.phase, "confirmation");
  await workflow.beginRequirementExploration(threadId, "projects/demo");
  assert.equal((await workflow.getRequirementDraft(threadId))?.phase, "exploration");
  assert.equal((await workflow.getRequirementDraft(threadId))?.summary, undefined);
  await workflow.saveRequirementProposal(threadId, "projects/demo", summary);

  const result = await workflow.confirmRequirementDraft(threadId, workspaceRoot);
  assert.equal(result.phase, "design");
  assert.match(result.requirementPath, /^projects\/demo\/requirements\/requirement-[a-z0-9]+$/);
  confirmedRequirementPath = result.requirementPath;
  const requirementText = await readFile(path.join(workspaceRoot, result.requirementPath, "requirement.md"), "utf8");
  assert.match(requirementText, /# 用户管理/);
  assert.equal(await workflow.getRequirementDraft(threadId), null);
});

test("workflow transitions control the active Requirement write scope", async () => {
  const requirementPath = confirmedRequirementPath;
  const initial = await workflow.getRequirementWorkflow(requirementPath, workspaceRoot);
  assert.equal(initial.phase, "design");

  const readOnly = await workflow.getRequirementSandbox(undefined, workspaceRoot);
  assert.equal(readOnly.type, "readOnly");
  if (readOnly.type !== "readOnly") throw new Error("Expected a read-only sandbox");
  assert.equal(readOnly.networkAccess, false);
  const writable = await workflow.getRequirementSandbox(requirementPath, workspaceRoot);
  assert.equal(writable.type, "workspaceWrite");
  if (writable.type !== "workspaceWrite") throw new Error("Expected a writable Requirement sandbox");
  assert.deepEqual(writable.writableRoots, [path.join(workspaceRoot, requirementPath)]);
  assert.equal(writable.networkAccess, false);

  assert.equal((await workflow.transitionRequirement(requirementPath, "review", workspaceRoot)).phase, "review");
  const reviewSandbox = await workflow.getRequirementSandbox(requirementPath, workspaceRoot);
  assert.equal(reviewSandbox.type, "workspaceWrite");
  if (reviewSandbox.type !== "workspaceWrite") throw new Error("Review must remain writable");
  assert.deepEqual(reviewSandbox.writableRoots, [path.join(workspaceRoot, requirementPath)]);
  assert.equal((await workflow.transitionRequirement(requirementPath, "completed", workspaceRoot)).phase, "completed");
  assert.equal((await workflow.getRequirementSandbox(requirementPath, workspaceRoot)).type, "readOnly");
  await assert.rejects(() => workflow.transitionRequirement(requirementPath, "completed", workspaceRoot));
  assert.equal((await workflow.transitionRequirement(requirementPath, "design", workspaceRoot)).phase, "design");
  assert.equal((await workflow.getRequirementSandbox(requirementPath, workspaceRoot)).type, "workspaceWrite");
});

test("legacy Requirement directories are initialized in design phase", async () => {
  const legacyPath = "projects/demo/requirements/legacy";
  await mkdir(path.join(workspaceRoot, legacyPath), { recursive: true });
  const state = await workflow.getRequirementWorkflow(legacyPath, workspaceRoot);
  assert.equal(state.phase, "design");
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});
