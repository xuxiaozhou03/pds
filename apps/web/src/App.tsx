import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";

type FileNode = {
  name: string;
  path: string;
  kind: "directory" | "file";
  children?: FileNode[];
  size?: number;
  modifiedAt?: string;
};
type WorkspaceTree = {
  rootPath: string;
  projects: FileNode[];
  mdss: FileNode | null;
};
type WorkspaceFile = {
  path: string;
  content: string;
  size: number;
  modifiedAt: string;
  mimeType: string;
};
type View = "prototype" | "document";

async function requestJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "请求失败");
  return result as T;
}

function findNode(nodes: FileNode[], targetPath: string): FileNode | null {
  for (const node of nodes) {
    if (node.path === targetPath) return node;
    const nested = node.children ? findNode(node.children, targetPath) : null;
    if (nested) return nested;
  }
  return null;
}

function findInitialFile(nodes: FileNode[]): FileNode | null {
  const files: FileNode[] = [];
  const visit = (node: FileNode) => {
    if (node.kind === "file") files.push(node);
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return (
    files.find((file) => file.name.toLowerCase() === "prd.md") ??
    files.find((file) => file.name.toLowerCase().endsWith(".html") || file.name.toLowerCase().endsWith(".htm")) ??
    files.find((file) => file.name.toLowerCase().endsWith(".md")) ??
    null
  );
}

function TreeNode({
  node,
  depth,
  selectedPath,
  onSelect,
}: {
  node: FileNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (node: FileNode) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const isDirectory = node.kind === "directory";
  const selected = selectedPath === node.path;
  const extension = node.name.split(".").pop()?.toUpperCase();
  return (
    <>
      <button
        className={`tree-row ${isDirectory ? "tree-folder" : "tree-file"} ${selected ? "selected" : ""}`}
        style={{ paddingLeft: 9 + depth * 16 }}
        onClick={() => isDirectory ? setExpanded((value) => !value) : onSelect(node)}
        title={node.path}
      >
        <span className="tree-chevron">{isDirectory ? (expanded ? "▾" : "▸") : ""}</span>
        <span className="tree-icon">{isDirectory ? "▰" : node.name.toLowerCase().endsWith(".html") ? "▧" : "▤"}</span>
        <span className="tree-name">{node.name}</span>
        {!isDirectory && extension && <small>{extension}</small>}
      </button>
      {isDirectory && expanded && node.children?.map((child) => (
        <TreeNode key={child.path} node={child} depth={depth + 1} selectedPath={selectedPath} onSelect={onSelect} />
      ))}
    </>
  );
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="empty-state">
      <span className="empty-icon">▤</span>
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}

export default function App() {
  const [tree, setTree] = useState<WorkspaceTree | null>(null);
  const [workspaceError, setWorkspaceError] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [file, setFile] = useState<WorkspaceFile | null>(null);
  const [fileError, setFileError] = useState("");
  const [loadingFile, setLoadingFile] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [health, setHealth] = useState<"checking" | "connected" | "offline">("checking");
  const [message, setMessage] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const loadTree = useCallback(async (keepSelection = true) => {
    setRefreshing(true);
    try {
      const nextTree = await requestJson<WorkspaceTree>("/api/workspace/tree");
      setTree(nextTree);
      setWorkspaceError("");
      if (!keepSelection || !selectedPath) {
        const initial = findInitialFile(nextTree.projects);
        setSelectedPath(initial?.path ?? null);
      }
    } catch (error) {
      setWorkspaceError(error instanceof Error ? error.message : "无法读取工作区");
    } finally {
      setRefreshing(false);
    }
  }, [selectedPath]);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((response) => {
        if (!response.ok) throw new Error("Health check failed");
        return response.json();
      })
      .then(() => active && setHealth("connected"))
      .catch(() => active && setHealth("offline"));
    return () => { active = false; };
  }, []);

  useEffect(() => { void loadTree(false); }, []);

  useEffect(() => {
    if (!selectedPath) {
      setFile(null);
      return;
    }
    let active = true;
    setLoadingFile(true);
    setFile(null);
    setFileError("");
    requestJson<WorkspaceFile>(`/api/workspace/file?${new URLSearchParams({ path: selectedPath })}`)
      .then((result) => active && setFile(result))
      .catch((error) => active && setFileError(error instanceof Error ? error.message : "无法读取文件"))
      .finally(() => active && setLoadingFile(false));
    return () => { active = false; };
  }, [selectedPath, refreshKey]);

  const view: View = file?.path.toLowerCase().endsWith(".html") || file?.path.toLowerCase().endsWith(".htm")
    ? "prototype"
    : "document";

  function selectFile(node: FileNode) {
    setSelectedPath(node.path);
  }

  function refreshWorkspace() {
    void loadTree(true);
    if (selectedPath) setRefreshKey((value) => value + 1);
  }

  function submitMessage() {
    if (!message.trim()) return;
    setMessage("");
  }

  const selectedProject = selectedPath?.startsWith("projects/")
    ? selectedPath.split("/").slice(0, 2).join("/")
    : null;
  const selectedSegments = selectedPath?.split("/") ?? [];
  const requirementIndex = selectedSegments.indexOf("requirements");
  const requirementRoot = requirementIndex >= 0 && selectedSegments[requirementIndex + 1]
    ? selectedSegments.slice(0, requirementIndex + 2).join("/")
    : null;
  const requirementFiles = requirementRoot && tree
    ? {
        prototype: findNode(tree.projects, `${requirementRoot}/prototype/index.html`),
        document: findNode(tree.projects, `${requirementRoot}/PRD.md`) ??
          findNode(tree.projects, `${requirementRoot}/requirement.md`),
      }
    : { prototype: null, document: null };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">P</span><span>PDS</span></div>
        <span className="top-divider" />
        <div className="breadcrumb">Workspace {selectedProject && <>/ <strong>{selectedProject.split("/")[1]}</strong></>}</div>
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
          <div className="panel-heading">
            <strong>工作区文件</strong>
            <button className="icon-button refresh-button" onClick={refreshWorkspace} disabled={refreshing} title="刷新文件树和当前文件">↻</button>
          </div>
          <div className="project-card">
            <div className="eyebrow">LOCAL WORKSPACE</div>
            <strong>本地项目空间</strong>
            <p>{tree?.rootPath ?? "正在读取工作区…"}</p>
          </div>
          <div className="file-tree">
            <div className="tree-section">PROJECT</div>
            {workspaceError ? (
              <div className="tree-message error">{workspaceError}</div>
            ) : tree?.projects.length ? (
              tree.projects.map((project) => (
                <TreeNode key={project.path} node={project} depth={0} selectedPath={selectedPath} onSelect={selectFile} />
              ))
            ) : (
              <div className="tree-message">还没有 Project。<br />在工作区的 projects/ 下创建项目目录后，点击刷新。</div>
            )}
            <div className="tree-section design-section">DESIGN SYSTEM</div>
            {tree?.mdss ? (
              <TreeNode node={tree.mdss} depth={0} selectedPath={selectedPath} onSelect={selectFile} />
            ) : (
              <div className="tree-message">MDSS 目录尚未初始化。</div>
            )}
          </div>
          <div className="design-system">
            <span className="ds-mark">M</span>
            <div><strong>MDSS Design System</strong><p>独立于 Project · 本地目录</p></div>
          </div>
        </aside>

        <section className="artifact-panel">
          <div className="tabs-bar">
            <div className="artifact-tabs">
              <button
                className={view === "prototype" ? "tab active" : "tab"}
                disabled={!requirementFiles.prototype}
                onClick={() => requirementFiles.prototype && setSelectedPath(requirementFiles.prototype.path)}
              >原型预览</button>
              <button
                className={view === "document" ? "tab active" : "tab"}
                disabled={!requirementFiles.document}
                onClick={() => requirementFiles.document && setSelectedPath(requirementFiles.document.path)}
              >需求文档</button>
            </div>
            <div className="toolbar">
              {file && <button className="refresh-content" onClick={() => setRefreshKey((value) => value + 1)} disabled={loadingFile}>↻ 刷新内容</button>}
            </div>
          </div>
          <div className="preview-area">
            {!selectedPath ? (
              <EmptyState title="选择一个文件开始查看" description="从左侧 Project / Requirement 中选择需求文档或原型文件。MDSS 文件也可以在这里查看。" />
            ) : loadingFile && !file ? (
              <EmptyState title="正在读取文件…" description={selectedPath} />
            ) : fileError ? (
              <EmptyState title="文件读取失败" description={fileError} />
            ) : file ? (
              <>
                <div className="file-meta">
                  <strong>{file.path}</strong><span>·</span><span>{view === "prototype" ? "HTML 原型" : "文件预览"}</span>
                  <span className="meta-spacer" />
                  <span>修改时间：{new Date(file.modifiedAt).toLocaleString()}</span>
                </div>
                {view === "prototype" ? (
                  <div className="browser-preview">
                    <div className="browser-bar"><i /><i /><i /><span>隔离的本地原型预览</span></div>
                    <iframe
                      key={`${file.path}-${file.modifiedAt}-${refreshKey}`}
                      className="prototype-frame"
                      title={file.path}
                      sandbox="allow-scripts"
                      referrerPolicy="no-referrer"
                      src={`/api/workspace/preview/${file.path.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(file.modifiedAt)}`}
                    />
                  </div>
                ) : file.path.toLowerCase().endsWith(".md") || file.path.toLowerCase().endsWith(".markdown") ? (
                  <article className="markdown-preview"><ReactMarkdown>{file.content}</ReactMarkdown></article>
                ) : (
                  <pre className="text-preview">{file.content}</pre>
                )}
              </>
            ) : (
              <EmptyState title="选择一个文件开始查看" description="从左侧文件树选择文件。" />
            )}
          </div>
        </section>

        <aside className="assistant-panel">
          <div className="assistant-heading"><span className="assistant-mark">✳</span><div><strong>AI 助手</strong><p>Agent 连接将在 DEV-03 实现</p></div></div>
          <div className="conversation-context">当前上下文：{selectedProject?.split("/")[1] ?? "尚未选择 Project"} · {selectedPath ?? "尚未选择文件"}</div>
          <div className="conversation-empty">
            <span className="assistant-mark large">✳</span>
            <strong>从需求开始</strong>
            <p>连接 Agent 后，你可以在这里讨论需求、探索方案，并让 AI 维护需求文档和原型。</p>
          </div>
          <div className="composer">
            <textarea value={message} onChange={(event) => setMessage(event.target.value)} placeholder="DEV-03 将开放 AI 对话…" rows={3} disabled />
            <div className="composer-footer"><span>当前需求 · Agent 尚未连接</span><button disabled={!message.trim()} onClick={submitMessage} aria-label="发送">↑</button></div>
          </div>
          <div className="assistant-footnote">文件保存在本地工作区 · 消息暂不发送给 Agent</div>
        </aside>
      </main>
    </div>
  );
}
