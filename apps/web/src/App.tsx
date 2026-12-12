import { useEffect, useState } from "react";

type Health = { status: "ok"; service: string; timestamp: string };

type View = "prototype" | "document";

export default function App() {
  const [view, setView] = useState<View>("prototype");
  const [health, setHealth] = useState<"checking" | "connected" | "offline">("checking");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) throw new Error("Health check failed");
        return response.json() as Promise<Health>;
      })
      .then(() => active && setHealth("connected"))
      .catch(() => active && setHealth("offline"));
    return () => {
      active = false;
    };
  }, []);

  function submitMessage() {
    if (!message.trim()) return;
    // DEV-01 only validates the workbench interaction. Agent messaging is DEV-03.
    setMessage("");
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">P</span><span>PDS</span></div>
        <span className="top-divider" />
        <div className="breadcrumb">Projects / <strong>产品体验升级</strong> / 需求 001</div>
        <div className="top-spacer" />
        <div className={`service-status ${health}`}>
          <span className="status-dot" />
          {health === "connected" ? "本地服务已连接" : health === "offline" ? "本地服务未连接" : "正在连接本地服务"}
        </div>
        <span className="top-divider" />
        <div className="avatar">X</div>
      </header>

      <main className="workspace">
        <aside className="file-panel">
          <div className="panel-heading"><strong>工作区文件</strong><button className="icon-button" aria-label="更多">···</button></div>
          <div className="project-card">
            <div className="eyebrow">CURRENT PROJECT</div>
            <strong>产品体验升级</strong>
            <p>示例项目 · 1 个需求</p>
          </div>
          <div className="file-tree">
            <div className="tree-section">PROJECT</div>
            <div className="tree-row"><span>▾</span>产品体验升级</div>
            <div className="tree-row indent"><span>▾</span>requirements</div>
            <div className="tree-row deep"><span>▾</span>requirement-001</div>
            <button className={`tree-row deep tree-select ${view === "prototype" ? "selected" : ""}`} onClick={() => setView("prototype")}><span>▧</span>prototype <small>HTML</small></button>
            <button className={`tree-row deep tree-select ${view === "document" ? "selected" : ""}`} onClick={() => setView("document")}><span>▤</span>PRD.md <small>MD</small></button>
            <div className="tree-row deep"><span>▤</span>requirement.md</div>
            <div className="tree-section">DESIGN SYSTEM</div>
            <div className="tree-row"><span>▾</span>MDSS <small>固定版本</small></div>
            <div className="tree-row indent"><span>▣</span>tokens</div>
            <div className="tree-row indent"><span>▦</span>components</div>
            <div className="tree-row indent"><span>▧</span>product pack</div>
          </div>
          <div className="design-system"><span className="ds-mark">M</span><div><strong>MDSS Design System</strong><p>已关联 · 固定版本</p></div></div>
        </aside>

        <section className="artifact-panel">
          <div className="tabs-bar">
            <button className={view === "prototype" ? "tab active" : "tab"} onClick={() => setView("prototype")}>原型预览</button>
            <button className={view === "document" ? "tab active" : "tab"} onClick={() => setView("document")}>需求文档</button>
            <div className="toolbar"><span className="preview-placeholder">DEV-02 将接入真实本地文件</span></div>
          </div>
          <div className="preview-area">
            {view === "prototype" ? (
              <div className="browser-preview">
                <div className="browser-bar"><i /><i /><i /><span>本地原型预览将在 DEV-02 接入</span></div>
                <div className="prototype-placeholder">
                  <div className="prototype-brand">northstar<span>.</span></div>
                  <div className="prototype-kicker">PRODUCT WORKSPACE</div>
                  <h1>让复杂的工作，<br />变得清晰而简单。</h1>
                  <p>这里将展示 Requirement 对应的真实 HTML 原型。当前为工作台布局占位，尚未连接文件系统。</p>
                  <div className="placeholder-button">原型预览区域</div>
                </div>
              </div>
            ) : (
              <article className="document-placeholder">
                <div className="document-meta">产品体验升级 / 需求 001 / PRD.md</div>
                <h1>需求文档预览</h1>
                <p>DEV-02 将在这里读取并渲染工作区中的真实 Markdown 文件。</p>
                <h2>文档展示区域</h2>
                <p>当前只验证工作台布局和前后端服务连接，不创建虚假的需求正文。</p>
              </article>
            )}
          </div>
        </section>

        <aside className="assistant-panel">
          <div className="assistant-heading"><span className="assistant-mark">✳</span><div><strong>AI 助手</strong><p>Agent 连接将在 DEV-03 实现</p></div></div>
          <div className="conversation-context">当前上下文：产品体验升级 / 需求 001 / MDSS</div>
          <div className="conversation-empty">
            <span className="assistant-mark large">✳</span>
            <strong>从需求开始</strong>
            <p>连接 Agent 后，你可以在这里讨论需求、探索方案，并让 AI 维护需求文档和原型。</p>
          </div>
          <div className="composer">
            <textarea value={message} onChange={(event) => setMessage(event.target.value)} placeholder="描述你的需求…" rows={3} />
            <div className="composer-footer"><span>当前需求 · Agent 尚未连接</span><button disabled={!message.trim()} onClick={submitMessage} aria-label="发送">↑</button></div>
          </div>
          <div className="assistant-footnote">当前为 DEV-01 骨架，消息暂不发送给 Agent</div>
        </aside>
      </main>
    </div>
  );
}