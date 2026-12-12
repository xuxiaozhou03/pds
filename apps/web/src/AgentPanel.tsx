import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";

type Message = { id: string; role: "user" | "assistant" | "activity"; text: string };
type Session = { threadId: string; name: string; updatedAt: string; projectPath?: string | null; requirementPath?: string | null };
type Approval = { requestId: string | number; method: string; command?: string; reason?: string; host?: string; protocol?: string };

type RequirementSummary = { title: string; goal: string; targetUsers: string[]; problem: string; scenarios: string[]; features: string[]; rules: string[]; exclusions: string[]; openQuestions: string[] };
type RequirementWorkflow = { phase: "design" | "review" | "completed"; requirementPath: string };
type RequirementDraftPhase = "exploration" | "confirmation";
type AgentTaskSnapshot = { id: string; taskId: string; label: string; threadId: string; status: "pending" | "running" | "waiting_user" | "completed" | "failed" | "interrupted"; error?: string };

function parseRequirementProposal(value: string): RequirementSummary | null {
  const match = value.match(/```pds-requirement-proposal\s*([\s\S]*?)```/i);
  if (!match) return null;
  try {
    const raw = JSON.parse(match[1]) as Record<string, unknown>;
    if (typeof raw.title !== "string" || typeof raw.goal !== "string" || typeof raw.problem !== "string") return null;
    const list = (item: unknown) => Array.isArray(item) ? item.filter((entry): entry is string => typeof entry === "string") : [];
    return { title: raw.title, goal: raw.goal, problem: raw.problem, targetUsers: list(raw.targetUsers), scenarios: list(raw.scenarios), features: list(raw.features), rules: list(raw.rules), exclusions: list(raw.exclusions), openQuestions: list(raw.openQuestions) };
  } catch { return null; }
}
function hasRequirementExplorationMarker(value: string) {
  return /```pds-requirement-exploration\s*active\s*```/i.test(value);
}
function hideProposalBlock(value: string) {
  return value
    .replace(/```pds-requirement-proposal\s*[\s\S]*?```/i, "\n\n（需求概要已整理，请在下方确认。）")
    .replace(/```pds-requirement-exploration\s*[\s\S]*?```/i, "\n\n（已进入需求探索。）");
}

type RuntimeInfo = {
  model: { id: string | null; name: string | null };
  provider: { id: string | null; name: string; kind: "official" | "gateway" | "custom" | "local" | "cloud" | "unknown"; host: string | null };
  authentication: { type: string | null; label: string; planType: string | null; requiresOpenaiAuth: boolean | null };
  checkedAt: string;
  warnings: string[];
};


function itemText(item: any): string {
  const parts = Array.isArray(item?.content) ? item.content : [];
  const value = parts.filter((part: any) => typeof part?.text === "string").map((part: any) => part.text).join("");
  return value || (typeof item?.text === "string" ? item.text : "");
}

type AgentPanelProps = { projectPath: string | null; requirementPath: string | null; onFilesChanged: () => void; onContextChange: (projectPath: string | null, requirementPath: string | null) => void };

export default function AgentPanel({ projectPath, requirementPath, onFilesChanged, onContextChange }: AgentPanelProps) {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threadName, setThreadName] = useState("新对话");
  const [status, setStatus] = useState("未开始");
  const [messages, setMessages] = useState<Message[]>([]);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo | null>(null);
  const [refreshingInfo, setRefreshingInfo] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [proposal, setProposal] = useState<RequirementSummary | null>(null);
  const [draftPhase, setDraftPhase] = useState<RequirementDraftPhase | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [proposalSaving, setProposalSaving] = useState(false);
  const [workflow, setWorkflow] = useState<RequirementWorkflow | null>(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [currentTask, setCurrentTask] = useState<AgentTaskSnapshot | null>(null);
  const proposalKeyRef = useRef("");
  const contextKeyRef = useRef((projectPath ?? "") + "|" + (requirementPath ?? ""));
  const restoringSessionRef = useRef(false);
  const pendingContextSwitchRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const onFilesChangedRef = useRef(onFilesChanged);

  useEffect(() => { onFilesChangedRef.current = onFilesChanged; }, [onFilesChanged]);

  async function loadProposal(targetThreadId: string) {
    try {
      const response = await fetch("/api/requirements/proposals/" + encodeURIComponent(targetThreadId));
      const result = await response.json();
      if (response.ok) { setProposal(result.draft?.summary ?? null); setDraftPhase(result.draft?.phase ?? null); }
    } catch { /* proposal can be recovered from the conversation */ }
  }

  useEffect(() => {
    if (!requirementPath) {
      setWorkflow(null);
      return;
    }
    setWorkflow(null);
    let active = true;
    fetch("/api/requirements/workflow?" + new URLSearchParams({ path: requirementPath }))
      .then((response) => response.json())
      .then((result) => { if (active && result.workflow) setWorkflow(result.workflow); })
      .catch(() => { if (active) setWorkflow(null); });
    return () => { active = false; };
  }, [requirementPath]);

  useEffect(() => {
    if (sending || restoringSessionRef.current || !threadId || !projectPath || requirementPath) return;
    const lastUserIndex = messages.map((item) => item.role).lastIndexOf("user");
    const lastAssistant = messages.slice(lastUserIndex + 1).reverse().find((item) => item.role === "assistant");
    if (!lastAssistant) return;
    const next = parseRequirementProposal(lastAssistant.text);
    if (next) {
      const key = threadId + ":" + JSON.stringify(next);
      if (proposalKeyRef.current === key) return;
      proposalKeyRef.current = key;
      setProposal(next);
      setDraftPhase("confirmation");
      setProposalSaving(true);
      void (async () => {
        const explorationResponse = await fetch("/api/requirements/exploration", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId, projectPath }),
        });
        const explorationResult = await explorationResponse.json();
        if (!explorationResponse.ok) throw new Error(explorationResult.error || "保存需求探索状态失败");
        const response = await fetch("/api/requirements/proposals", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId, projectPath, summary: next }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "保存需求概要失败");
      })().catch((reason) => setError(reason instanceof Error ? reason.message : "保存需求概要失败")).finally(() => setProposalSaving(false));
      return;
    }
    if (!hasRequirementExplorationMarker(lastAssistant.text)) return;
    const key = threadId + ":exploration";
    if (proposalKeyRef.current === key) return;
    proposalKeyRef.current = key;
    setDraftPhase("exploration");
    void fetch("/api/requirements/exploration", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId, projectPath }),
    }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "保存需求探索状态失败");
    }).catch((reason) => setError(reason instanceof Error ? reason.message : "保存需求探索状态失败"));
  }, [messages, sending, threadId, projectPath, requirementPath]);

  async function confirmProposal() {
    if (!threadId || !projectPath || !proposal || proposalBusy || proposalSaving || sending) return;
    setProposalBusy(true);
    setError("");
    try {
      const response = await fetch("/api/requirements/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ threadId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "确认需求失败");
      setProposal(null);
      setDraftPhase(null);
      proposalKeyRef.current = "";
      onFilesChangedRef.current();
      onContextChange(result.projectPath ?? projectPath, result.requirementPath);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "确认需求失败");
    } finally {
      setProposalBusy(false);
    }
  }

  async function transitionWorkflow(nextPhase: "review" | "completed" | "design") {
    if (!requirementPath || workflowBusy) return;
    setWorkflowBusy(true);
    try {
      const response = await fetch("/api/requirements/workflow/transition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: requirementPath, phase: nextPhase }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "更新需求阶段失败");
      setWorkflow(result.workflow);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "更新需求阶段失败");
    } finally {
      setWorkflowBusy(false);
    }
  }

  function activity(text: string) {
    setMessages((items) => [...items, { id: "activity-" + Date.now() + "-" + items.length, role: "activity", text }]);
  }

  function handleEvent(event: { type: string; data: any }) {
    const data = event.data || {};
    if (event.type === "runtime/info") {
      setRuntimeInfo(data as RuntimeInfo);
    } else if (event.type === "connection/ready") {
      setConnected(true); setError("");
      setThreadId(data.threadId || null); setThreadName(data.threadName || "新对话");
    } else if (event.type === "connection/closed") {
      setConnected(false); setSending(false); setActiveTurnId(null); setApproval(null); setStatus("连接中断"); setError(data.error || "Codex 连接中断");
    } else if (event.type === "thread/started" || event.type === "thread/resumed") {
      setThreadId(data.threadId || data.thread?.id || null); setThreadName(data.name || "新对话");
    } else if (event.type === "task/updated") {
      if (!data.threadId || !threadId || data.threadId === threadId) setCurrentTask(data as AgentTaskSnapshot);
    } else if (event.type === "turn/started") {
      setActiveTurnId(data.turn?.id || null); setStatus("运行中");
    } else if (event.type === "turn/completed") {
      setActiveTurnId(null); setSending(false);
      const result = data.turn?.status || "completed";
      setStatus(result === "completed" ? "已完成" : result === "interrupted" ? "已中断" : "执行失败");
      if (result === "completed") onFilesChangedRef.current();
    } else if (event.type === "item/agentMessage/delta") {
      const delta = String(data.delta || "");
      if (delta) setMessages((items) => {
        const last = items[items.length - 1];
        if (last?.role === "assistant" && last.id === "streaming") {
          return [...items.slice(0, -1), { ...last, text: last.text + delta }];
        }
        return [...items, { id: "streaming", role: "assistant", text: delta }];
      });
    } else if (event.type === "item/started") {
      const item = data.item || {};
      const label = item.type === "commandExecution" ? "正在执行命令：" + (item.command || "") : item.type === "fileChange" ? "正在准备文件修改" : item.type === "mcpToolCall" ? "正在调用工具" : "";
      if (label) activity(label);
    } else if (event.type === "approval/requested") {
      setApproval(data as Approval); setStatus("等待审批");
    } else if (event.type === "approval/resolved") {
      setApproval(null); setStatus("运行中");
    } else if (event.type === "agent/error") {
      const message = data.message || "Agent 发生错误"; setError(message); activity(message);
    }
  }

  async function loadHistory(targetThreadId?: string) {
    const response = await fetch("/api/agent/history" + (targetThreadId ? "?threadId=" + encodeURIComponent(targetThreadId) : ""));
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "读取会话历史失败");
    const restored: Message[] = [];
    for (const turn of result.turns || []) {
      for (const item of turn.items || []) {
        const text = itemText(item);
        if (text && (item.type === "userMessage" || item.type === "agentMessage")) {
          restored.push({ id: String(item.id || restored.length), role: item.type === "userMessage" ? "user" : "assistant", text: hideProposalBlock(text) });
        }
      }
    }
    setMessages(restored);
  }

  async function loadSessions() {
    const response = await fetch("/api/agent/threads");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "读取历史会话失败");
    setSessions(result.threads || []);
  }

  async function loadTasks(targetThreadId: string) {
    try {
      const response = await fetch("/api/agent/tasks?threadId=" + encodeURIComponent(targetThreadId));
      const result = await response.json();
      if (response.ok) setCurrentTask((result.tasks || [])[0] ?? null);
    } catch { /* task history is supplementary to the conversation */ }
  }

  async function openSession(session: Session) {
    if (sending) return;
    try {
      const response = await fetch("/api/agent/threads/" + encodeURIComponent(session.threadId) + "/resume", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "恢复会话失败");
      setThreadId(result.threadId);
      setThreadName(result.name || session.name);
      await loadTasks(session.threadId);
      setConnected(true);
      restoringSessionRef.current = (result.projectPath ?? null) !== projectPath || (result.requirementPath ?? null) !== requirementPath;
      onContextChange(result.projectPath ?? null, result.requirementPath ?? null);
      setMessages([]);
      setProposal(null); setDraftPhase(null); proposalKeyRef.current = "";
      await loadHistory(session.threadId);
      await loadProposal(session.threadId);
      setHistoryOpen(false);
      setStatus("已恢复");
      setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "恢复会话失败"); }
  }

  useEffect(() => {
    let active = true;
    fetch("/api/agent/status").then((response) => response.json()).then(async (result) => {
      if (!active) return;
      setConnected(Boolean(result.connected));
      setError(result.error || "");
      setThreadId(result.threadId || null);
      setThreadName(result.threadName || "新对话");
      setActiveTurnId(result.activeTurnId || null);
      setSending(Boolean(result.activeTurnId));
      setStatus(result.activeTurnId ? "运行中" : result.threadId ? "已恢复" : "未开始");
      setRuntimeInfo(result.runtimeInfo || null);
      if (result.connected) {
        const currentKey = contextKeyRef.current;
        const savedKey = (result.projectPath ?? "") + "|" + (result.requirementPath ?? "");
        if (currentKey !== savedKey) {
          setMessages([]);
          if (result.activeTurnId) pendingContextSwitchRef.current = true;
          else {
            const [currentProject, currentRequirement] = currentKey.split("|");
            const response = await fetch("/api/agent/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectPath: currentProject || null, requirementPath: currentRequirement || null }) });
            const created = await response.json();
            if (!response.ok) throw new Error(created.error || "创建隔离会话失败");
            setThreadId(created.threadId); setThreadName(created.name || "新对话"); setStatus("就绪");
          }
        } else {
          await loadHistory();
        }
        await loadSessions();
        if (result.threadId && currentKey === savedKey) await loadProposal(result.threadId);
      }
    }).catch(() => undefined);
    const events = new EventSource("/api/agent/events");
    events.addEventListener("agent", (event) => {
      try { handleEvent(JSON.parse((event as MessageEvent).data)); } catch { /* ignore invalid event */ }
    });
    return () => { active = false; events.close(); };
  }, []);

  useEffect(() => {
    const nextKey = (projectPath ?? "") + "|" + (requirementPath ?? "");
    if (contextKeyRef.current !== nextKey) {
      contextKeyRef.current = nextKey;
      if (restoringSessionRef.current) { restoringSessionRef.current = false; return; }
      if (connected) {
        if (sending) pendingContextSwitchRef.current = true;
        else void newThread();
      }
      return;
    }
    if (pendingContextSwitchRef.current && connected && !sending) {
      pendingContextSwitchRef.current = false;
      void newThread();
    }
  }, [projectPath, requirementPath, connected, sending]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages, approval]);

  async function connectAgent() {
    setConnecting(true); setError("");
    try {
      const response = await fetch("/api/agent/connect", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "连接 Codex 失败");
      setConnected(true); setThreadId(result.threadId || null); setThreadName(result.threadName || "新对话");
      setRuntimeInfo(result.runtimeInfo || null);
      if (result.threadId) await loadTasks(result.threadId);
      try { await loadSessions(); } catch { /* history list can be retried */ }
      if (projectPath || requirementPath) await newThread();
      else { try { await loadHistory(); } catch (historyError) { setError(historyError instanceof Error ? historyError.message : "读取会话历史失败"); } }
      setStatus(result.threadId ? "已恢复" : "就绪");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "连接 Codex 失败");
      setConnected(false);
    } finally { setConnecting(false); }
  }


  async function refreshRuntimeInfo() {
    setRefreshingInfo(true);
    try {
      const response = await fetch("/api/agent/info");
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "读取 Codex 服务信息失败");
      setRuntimeInfo(result.runtimeInfo || null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "读取 Codex 服务信息失败");
    } finally {
      setRefreshingInfo(false);
    }
  }

  async function newThread() {
    try {
      const response = await fetch("/api/agent/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectPath, requirementPath }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "创建会话失败");
      setThreadId(result.threadId); setThreadName(result.name || "新对话");
      setMessages([]); setApproval(null); setActiveTurnId(null); setProposal(null); setDraftPhase(null); setCurrentTask(null); proposalKeyRef.current = ""; setStatus("就绪"); setError("");
      void loadSessions();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "创建会话失败"); }
  }

  async function sendMessage() {
    const text = input.trim();
    if (!text || sending || !connected || proposalSaving) return;
    setInput(""); setSending(true); setProposal(null); proposalKeyRef.current = ""; setStatus("运行中"); setError("");
    if (threadName === "新对话") setThreadName(text.replace(/\s+/g, " ").slice(0, 32));
    setMessages((items) => [...items, { id: "user-" + Date.now(), role: "user", text }]);
    try {
      if (draftPhase && threadId && projectPath && !requirementPath) {
        const explorationResponse = await fetch("/api/requirements/exploration", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId, projectPath }),
        });
        const explorationResult = await explorationResponse.json();
        if (!explorationResponse.ok) throw new Error(explorationResult.error || "更新需求探索状态失败");
        setDraftPhase("exploration");
      }
      const response = await fetch("/api/agent/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, projectPath, requirementPath }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "发送消息失败");
      setThreadId(result.threadId); setActiveTurnId(result.turnId || null);
    } catch (reason) {
      setSending(false); setStatus("发送失败");
      setError(reason instanceof Error ? reason.message : "发送消息失败");
    }
  }

  async function interrupt() {
    try {
      const response = await fetch("/api/agent/interrupt", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "中断失败");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "中断失败"); }
  }

  async function decide(decision: "accept" | "decline") {
    if (!approval) return;
    try {
      const response = await fetch("/api/agent/approvals/" + approval.requestId, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "审批处理失败");
      setApproval(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "审批处理失败"); }
  }

  return (
    <aside className="assistant-panel">
      <div className="assistant-heading">
        <span className="assistant-mark">✳</span>
        <div><strong>AI 助手</strong><p>Codex App Server</p></div>
        <div className="agent-head-actions"><button className="agent-small-button" onClick={() => { setHistoryOpen((value) => !value); void loadSessions(); }}>历史</button><button className="agent-small-button" onClick={newThread} disabled={!connected || sending}>＋ 新对话</button></div>
      </div>
      <div className="agent-status-line">
        <span className={connected ? "agent-dot connected" : "agent-dot"} />
        <span>{connected ? "Codex 已连接" : connecting ? "正在连接…" : "Codex 尚未连接"}</span>
        <span className="agent-status-spacer" /><span>{status}</span>
        {!connected && <button className="agent-connect" onClick={connectAgent} disabled={connecting}>{connecting ? "连接中…" : "连接 Codex"}</button>}
        
      </div>
      {historyOpen && (
        <div className="agent-history">
          <div className="agent-history-heading"><strong>历史对话</strong><button onClick={() => setHistoryOpen(false)}>关闭</button></div>
          {sessions.length ? sessions.map((session) => (
            <button className={session.threadId === threadId ? "agent-history-item active" : "agent-history-item"} key={session.threadId} onClick={() => void openSession(session)}>
              <strong>{session.name || "新对话"}</strong><span>{new Date(session.updatedAt).toLocaleString()}</span>
            </button>
          )) : <p className="agent-history-empty">暂无历史会话</p>}
        </div>
      )}

      <div className="agent-thread-name">{threadName}{threadId && <span title={threadId}>{threadId.slice(0, 12)}</span>}</div>
      {draftPhase === "exploration" && !requirementPath && <div className="agent-workflow-strip"><span>需求阶段：探索中</span></div>}
      {currentTask && <div className="agent-workflow-strip"><span>当前任务：{currentTask.label} · {currentTask.status === "running" ? "执行中" : currentTask.status === "completed" ? "已完成" : currentTask.status === "failed" ? "失败" : currentTask.status === "interrupted" ? "已中断" : currentTask.status === "waiting_user" ? "等待确认" : "等待执行"}</span>{currentTask.error && <span>{currentTask.error}</span>}</div>}
      {workflow && <div className="agent-workflow-strip"><span>需求阶段：{workflow.phase === "design" ? "设计中" : workflow.phase === "review" ? "评审中" : "已完成"}</span>{workflow.phase === "design" && <button onClick={() => void transitionWorkflow("review")} disabled={workflowBusy}>提交评审</button>}{workflow.phase === "review" && <><button onClick={() => void transitionWorkflow("design")} disabled={workflowBusy}>退回设计</button><button onClick={() => void transitionWorkflow("completed")} disabled={workflowBusy}>完成需求</button></>}{workflow.phase === "completed" && <button onClick={() => void transitionWorkflow("design")} disabled={workflowBusy}>重新打开</button>}</div>}
      {error && <div className="agent-error">{error}</div>}
      <div className="agent-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="conversation-empty">
            <span className="assistant-mark large">✳</span>
            <strong>{connected ? "开始一段新的对话" : "连接 Codex 开始对话"}</strong>
            <p>可以进行产品讨论或探索新需求。确认需求前，PDS 不会创建需求文件。</p>
          </div>
        ) : messages.map((item) => item.role === "activity" ? (
          <div className="agent-activity" key={item.id}><i />{item.text}</div>
        ) : (
          <div className={"agent-message " + item.role} key={item.id}>
            <div className="agent-message-role">{item.role === "user" ? "你" : "Codex"}</div>
            <div className="agent-message-bubble">{item.role === "assistant" ? <ReactMarkdown>{hideProposalBlock(item.text)}</ReactMarkdown> : item.text}</div>
          </div>
        ))}
        {proposal && !requirementPath && (
          <div className="agent-proposal">
            <div className="agent-proposal-heading"><strong>需求概要</strong><span>等待你确认</span></div>
            <h4>{proposal.title}</h4>
            <p>{proposal.goal}</p>
            <p><b>要解决的问题：</b>{proposal.problem}</p>
            {proposal.targetUsers.length > 0 && <p><b>目标用户：</b>{proposal.targetUsers.join("、")}</p>}
            {proposal.scenarios.length > 0 && <p><b>核心场景：</b>{proposal.scenarios.join("；")}</p>}
            {proposal.features.length > 0 && <p><b>功能范围：</b>{proposal.features.join("、")}</p>}
            {proposal.rules.length > 0 && <p><b>关键规则：</b>{proposal.rules.join("；")}</p>}
            {proposal.exclusions.length > 0 && <p><b>明确不做：</b>{proposal.exclusions.join("、")}</p>}
            {proposal.openQuestions.length > 0 && <p><b>待确认：</b>{proposal.openQuestions.join("；")}</p>}
            <div><button onClick={() => void confirmProposal()} disabled={proposalBusy || proposalSaving || sending}>{proposalSaving ? "保存概要…" : proposalBusy ? "创建中…" : "确认需求并创建"}</button></div>
            <small>如果概要不准确，可以继续在对话中提出修改；确认前不会创建需求文件。</small>
          </div>
        )}
        {approval && (
          <div className="agent-approval">
            <strong>{approval.method.includes("fileChange") ? "请求修改文件" : approval.method.includes("permissions") ? "请求额外权限" : "需要你的许可"}</strong>
            <p>{approval.reason || "Codex 请求执行以下操作，请确认是否允许继续。"}</p>
            {approval.command && <code>{approval.command}</code>}
            {approval.host && <code>{approval.protocol}://{approval.host}</code>}
            <div><button className="approval-accept" onClick={() => decide("accept")}>允许本次</button><button onClick={() => decide("decline")}>拒绝</button></div>
          </div>
        )}
      </div>
      <div className="agent-composer-wrap">
        <div className="agent-composer">
          <textarea value={input} onChange={(event) => setInput(event.target.value)} placeholder={connected ? "输入消息，与 Codex 开始对话…" : "请先连接 Codex App Server"} rows={2} maxLength={20000} disabled={!connected || sending || proposalSaving} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(); } }} />
          <div className="agent-composer-footer">
            <span>Enter 发送 · Shift + Enter 换行</span>
            {sending ? <button className="agent-stop" onClick={interrupt} title="中断当前任务">■</button> : <button onClick={sendMessage} disabled={!connected || !input.trim() || proposalSaving} aria-label="发送">↑</button>}
          </div>
        </div>
        <div className="assistant-footnote">Codex 的文件与命令操作遵循官方审批设置</div>
      </div>
    </aside>
  );
}
