import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "pds-tasks-test-"));
process.env.PDS_DATA_DIR = path.join(root, "data");
const tasks = await import("./tasks");

test("only explicit domain actions resolve to tasks", () => {
  assert.equal(tasks.resolveDomainTask("帮我分析一下这个需求的方向"), null);
  assert.equal(tasks.resolveDomainTask("这个 PRD 是否完整？"), null);
  assert.equal(tasks.resolveDomainTask("PRD 要怎么生成？"), null);
  assert.equal(tasks.resolveDomainTask("生成 PRD 和原型"), null);
  assert.equal(tasks.resolveDomainTask("生成 PRD"), tasks.agentTaskDefinitions["requirement.generate_prd"]);
  assert.equal(tasks.resolveDomainTask("帮我修改一下 PRD 的权限规则"), tasks.agentTaskDefinitions["requirement.modify_prd"]);
  assert.equal(tasks.resolveDomainTask("生成页面原型"), tasks.agentTaskDefinitions["requirement.generate_prototype"]);
  assert.equal(tasks.resolveDomainTask("评审当前需求"), tasks.agentTaskDefinitions["requirement.review"]);
});

test("domain tasks persist lifecycle independently from Requirement workflow", async () => {
  const task = await tasks.createAgentTask({
    taskId: "requirement.generate_prd",
    label: "生成 PRD",
    threadId: "thread-1",
    projectPath: "projects/demo",
    requirementPath: "projects/demo/requirements/sample",
    input: "生成 PRD",
  });
  assert.equal(task.status, "running");
  assert.equal((await tasks.listAgentTasks("thread-1")).length, 1);
  const completed = await tasks.updateAgentTask(task.id, "completed");
  assert.equal(completed?.status, "completed");
  assert.equal((await tasks.listAgentTasks())[0]?.status, "completed");
});

after(async () => rm(root, { recursive: true, force: true }));
