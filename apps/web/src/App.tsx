import { useCallback, useEffect, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import AgentPanel from "./AgentPanel";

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
  legacyRequirements?: FileNode | null;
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
  selectedContextPath,
  onSelect,
}: {
  node: FileNode;
  depth: number;
  selectedPath: string | null;
  selectedContextPath: string | null;
  onSelect: (node: FileNode) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const isDirectory = node.kind === "directory";
  const selected = selectedPath === node.path || selectedContextPath === node.path;
  const extension = node.name.split(".").pop()?.toUpperCase();
  return (
    <>
      <button
        className={`tree-row ${isDirectory ? "tree-folder" : "tree-file"} ${selected ? "selected" : ""}`}
        style={{ paddingLeft: 9 + depth * 16 }}
        onClick={() => {
          onSelect(node);
          if (isDirectory) setExpanded((value) => !value);
        }}
        title={node.path}
      >
        <span className="tree-chevron">{isDirectory ? (expanded ? "▾" : "▸") : ""}</span>
        <span className="tree-icon">{isDirectory ? "▰" : node.name.toLowerCase().endsWith(".html") ? "▧" : "▤"}</span>
        <span className="tree-name">{node.name}</span>
        {!isDirectory && extension && <small>{extension}</small>}
      </button>
      {isDirectory && expanded && node.children?.map((child) => (
        <TreeNode key={child.path} node={child} depth={depth + 1} selectedPath={selectedPath} selectedContextPath={selectedContextPath} onSelect={onSelect} />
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
  const [selectedContextPath, setSelectedContextPath] = useState<string | null>(null);
  const [file, setFile] = useState<WorkspaceFile | null>(null);
  const [fileError, setFileError] = useState("");
  const [loadingFile, setLoadingFile] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [health, setHealth] = useState<"checking" | "connected" | "offline">("checking");
  const [refreshKey, setRefreshKey] = useState(0);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);
  const [projectCreateError, setProjectCreateError] = useState("");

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
    setSelectedContextPath(node.path);
    if (node.kind === "file") setSelectedPath(node.path);
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectName.trim() || creatingProject) return;
    setCreatingProject(true);
    setProjectCreateError("");
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: projectName.trim(), description: projectDescription.trim() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "创建项目失败");
      setNewProjectOpen(false);
      setProjectName("");
      setProjectDescription("");
      setSelectedPath(null);
      setSelectedContextPath(result.projectPath);
      await loadTree(false);
      setSelectedPath(null);
    } catch (error) {
      setProjectCreateError(error instanceof Error ? error.message : "创建项目失败");
    } finally {
      setCreatingProject(false);
    }
  }

  function refreshWorkspace() {
    void loadTree(true);
    if (selectedPath) setRefreshKey((value) => value + 1);
  }


  const contextPath = selectedContextPath ?? selectedPath;
  const selectedProject = contextPath?.startsWith("projects/")
    ? contextPath.split("/").slice(0, 2).join("/")
    : null;
  const selectedSegments = contextPath?.split("/") ?? [];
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
        <div className="breadcrumb">Workspace {selectedProject && <>/ <strong>{selectedProject.split("/")[1]}</strong></>} {requirementRoot && <>/ <span>{requirementRoot.split("/").pop()}</span></>}</div>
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
            <div className="panel-heading-actions"><button className="new-project-button" onClick={() => { setProjectCreateError(""); setNewProjectOpen(true); }}>＋ 新建项目</button><button className="icon-button refresh-button" onClick={refreshWorkspace} disabled={refreshing} title="刷新文件树和当前文件">↻</button></div>
          </div>
          {newProjectOpen && (
            <div className="project-modal-backdrop" role="presentation">
              <form className="project-modal" onSubmit={createProject}>
                <div className="project-modal-heading"><strong>新建 Project</strong><button type="button" className="modal-close" onClick={() => setNewProjectOpen(false)}>×</button></div>
                <label>项目名称<input autoFocus value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={80} placeholder="例如：商家订单管理系统" required /></label>
                <label>项目简介<textarea value={projectDescription} onChange={(event) => setProjectDescription(event.target.value)} maxLength={2000} rows={4} placeholder="简单描述项目背景和目标，可稍后补充。" /></label>
                {projectCreateError && <p className="project-create-error">{projectCreateError}</p>}
                <div className="project-modal-actions"><button type="button" onClick={() => setNewProjectOpen(false)}>取消</button><button type="submit" disabled={!projectName.trim() || creatingProject}>{creatingProject ? "创建中…" : "创建项目"}</button></div>
              </form>
            </div>
          )}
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
                <TreeNode key={project.path} node={project} depth={0} selectedPath={selectedPath} selectedContextPath={selectedContextPath} onSelect={selectFile} />
              ))
            ) : (
              <div className="tree-message">还没有 Project。<br />点击上方「新建项目」开始。</div>
            )}
            {tree?.legacyRequirements && (
              <>
                <div className="tree-section">UNASSIGNED REQUIREMENTS</div>
                <div className="tree-message">这些旧需求无法自动判断所属 Project。请先将其归属到某个 Project 的 requirements/ 目录。</div>
                <TreeNode node={tree.legacyRequirements} depth={0} selectedPath={selectedPath} selectedContextPath={selectedContextPath} onSelect={selectFile} />
              </>
            )}
            <div className="tree-section design-section">DESIGN SYSTEM</div>
            {tree?.mdss ? (
              <TreeNode node={tree.mdss} depth={0} selectedPath={selectedPath} selectedContextPath={selectedContextPath} onSelect={selectFile} />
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

        <AgentPanel projectPath={selectedProject} requirementPath={requirementRoot} onFilesChanged={refreshWorkspace} onContextChange={(projectPath, requirementPath) => { setSelectedContextPath(requirementPath ?? projectPath ?? ""); if (requirementPath) setSelectedPath(requirementPath + "/requirement.md"); }} />
      </main>
    </div>
  );
}
