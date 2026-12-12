import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";

type Message = { id: string; role: "user" | "assistant" | "activity"; text: string };
type Approval = { requestId: string | number; method: string; command?: string; reason?: string; host?: string; protocol?: string };

function itemText(item: any): string {
  const parts = Array.isArray(item?.content) ? item.content : [];
  const value = parts.filter((part: any) => typeof part?.text === "string").map((part: any) => part.text).join("");
  return value || (typeof item?.text === "string" ? item.text : "");
}

export default function AgentPanel() {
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
  const scrollRef = useRef<HTMLDivElement>(null);

  function activity(text: string) {
    setMessages((items) => [...items, { id: "activity-" + Date.now() + "-" + items.length, role: "activity", text }]);
  }

  function handleEvent(event: { type: string; data: any }) {
    const data = event.data || {};
    if (event.type === "connection/ready") {
      setConnected(true); setError("");
      setThreadId(data.threadId || null); setThreadName(data.threadName || "新对话");
    } else if (event.type === "connection/closed") {
      setConnected(false); setSending(false); setActiveTurnId(null); setApproval(null); setStatus("连接中断"); setError(data.error || "Codex 连接中断");
    } else if (event.type === "thread/started" || event.type === "thread/resumed") {
      setThreadId(data.threadId || data.thread?.id || null); setThreadName(data.name || "新对话");
    } else if (event.type === "turn/started") {
      setActiveTurnId(data.turn?.id || null); setStatus("运行中");
    } else if (event.type === "turn/completed") {
      setActiveTurnId(null); setSending(false);
      const result = data.turn?.status || "completed";
      setStatus(result === "completed" ? "已完成" : result === "interrupted" ? "已中断" : "执行失败");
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

  async function loadHistory() {
    const response = await fetch("/api/agent/history");
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "读取会话历史失败");
    const restored: Message[] = [];
    for (const turn of result.turns || []) {
      for (const item of turn.items || []) {
        const text = itemText(item);
        if (text && (item.type === "userMessage" || item.type === "agentMessage")) {
          restored.push({ id: String(item.id || restored.length), role: item.type === "userMessage" ? "user" : "assistant", text });
        }
      }
    }
    setMessages(restored);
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
      if (result.connected) await loadHistory();
    }).catch(() => undefined);
    const events = new EventSource("/api/agent/events");
    events.addEventListener("agent", (event) => {
      try { handleEvent(JSON.parse((event as MessageEvent).data)); } catch { /* ignore invalid event */ }
    });
    return () => { active = false; events.close(); };
  }, []);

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
      try { await loadHistory(); } catch (historyError) { setError(historyError instanceof Error ? historyError.message : "读取会话历史失败"); }
      setStatus(result.threadId ? "已恢复" : "就绪");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "连接 Codex 失败");
      setConnected(false);
    } finally { setConnecting(false); }
  }

  async function newThread() {
    try {
      const response = await fetch("/api/agent/threads", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "创建会话失败");
      setThreadId(result.threadId); setThreadName(result.name || "新对话");
      setMessages([]); setApproval(null); setActiveTurnId(null); setStatus("就绪"); setError("");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "创建会话失败"); }
  }

  async function sendMessage() {
    const text = input.trim();
    if (!text || sending || !connected) return;
    setInput(""); setSending(true); setStatus("运行中"); setError("");
    setMessages((items) => [...items, { id: "user-" + Date.now(), role: "user", text }]);
    try {
      const response = await fetch("/api/agent/messages", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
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
        <div className="agent-head-actions"><button className="agent-small-button" onClick={newThread} disabled={!connected}>＋ 新对话</button></div>
      </div>
      <div className="agent-status-line">
        <span className={connected ? "agent-dot connected" : "agent-dot"} />
        <span>{connected ? "Codex 已连接" : connecting ? "正在连接…" : "Codex 尚未连接"}</span>
        <span className="agent-status-spacer" /><span>{status}</span>
        {!connected && <button className="agent-connect" onClick={connectAgent} disabled={connecting}>{connecting ? "连接中…" : "连接 Codex"}</button>}
        {connected && <button className="agent-connect" onClick={connectAgent} disabled={connecting}>检查连接</button>}
      </div>
      <div className="agent-thread-name">{threadName}{threadId && <span title={threadId}>{threadId.slice(0, 12)}</span>}</div>
      {error && <div className="agent-error">{error}</div>}
      <div className="agent-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="conversation-empty">
            <span className="assistant-mark large">✳</span>
            <strong>{connected ? "开始一段新的对话" : "连接 Codex 开始对话"}</strong>
            <p>在这里与 Codex 连续讨论。当前阶段先验证 Agent 对话，项目和需求上下文将在 DEV-04 接入。</p>
          </div>
        ) : messages.map((item) => item.role === "activity" ? (
          <div className="agent-activity" key={item.id}><i />{item.text}</div>
        ) : (
          <div className={"agent-message " + item.role} key={item.id}>
            <div className="agent-message-role">{item.role === "user" ? "你" : "Codex"}</div>
            <div className="agent-message-bubble">{item.role === "assistant" ? <ReactMarkdown>{item.text}</ReactMarkdown> : item.text}</div>
          </div>
        ))}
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
          <textarea value={input} onChange={(event) => setInput(event.target.value)} placeholder={connected ? "输入消息，与 Codex 开始对话…" : "请先连接 Codex App Server"} rows={3} disabled={!connected || sending} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(); } }} />
          <div className="agent-composer-footer">
            <span>Enter 发送 · Shift + Enter 换行</span>
            {sending ? <button className="agent-stop" onClick={interrupt} title="中断当前任务">■</button> : <button onClick={sendMessage} disabled={!connected || !input.trim()} aria-label="发送">↑</button>}
          </div>
        </div>
        <div className="assistant-footnote">Codex 的文件与命令操作遵循官方审批设置</div>
      </div>
    </aside>
  );
}
