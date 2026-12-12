import { serve } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { promises as fs } from "node:fs";
import path from "node:path";
import agentRouter from "./agent";
import { beginRequirementExploration, confirmRequirementDraft, getRequirementDraft, getRequirementWorkflow, saveRequirementProposal, transitionRequirement } from "./workflow";

type FileNode = {
  name: string;
  path: string;
  kind: "directory" | "file";
  children?: FileNode[];
  size?: number;
  modifiedAt?: string;
};

const app = new Hono();
const workspaceRoot = path.resolve(
  process.env.PDS_WORKSPACE ?? path.join(process.cwd(), ".pds-workspace"),
);
const projectsRoot = path.join(workspaceRoot, "projects");
const mdssRoot = path.join(workspaceRoot, "design-systems", "mdss");
const ignoredNames = new Set(["node_modules", ".git", ".DS_Store"]);
const textExtensions = new Set([
  ".md", ".markdown", ".html", ".htm", ".txt", ".json", ".css", ".js", ".svg",
]);
const previewExtensions = new Set([
  ...textExtensions, ".png", ".jpg", ".jpeg", ".gif", ".webp", ".woff", ".woff2",
]);
const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

let workspaceInitialization: Promise<void> | null = null;

// Legacy root-level requirements can only be migrated automatically when there
// is exactly one Project. With multiple Projects, ownership is ambiguous, so
// keep the data visible as unassigned instead of guessing.
async function ensureWorkspace() {
  if (workspaceInitialization) return workspaceInitialization;
  workspaceInitialization = (async () => {
    await fs.mkdir(projectsRoot, { recursive: true });
    await fs.mkdir(mdssRoot, { recursive: true });

    const projectEntries = await fs.readdir(projectsRoot, { withFileTypes: true });
    const projectDirectories = projectEntries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
    const legacyRoot = path.join(workspaceRoot, "requirements");
    try {
      const legacyStat = await fs.lstat(legacyRoot);
      if (!legacyStat.isDirectory() || legacyStat.isSymbolicLink()) return;
      const legacyEntries = await fs.readdir(legacyRoot, { withFileTypes: true });
      if (projectDirectories.length === 1) {
        const projectRoot = path.join(projectsRoot, projectDirectories[0].name);
        const targetRoot = path.join(projectRoot, "requirements");
        await fs.mkdir(targetRoot, { recursive: true });
        for (const entry of legacyEntries) {
          if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
          const source = path.join(legacyRoot, entry.name);
          const target = path.join(targetRoot, entry.name);
          try {
            await fs.lstat(target);
            // Never overwrite an existing Requirement. Leave the legacy copy visible.
            continue;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          await fs.rename(source, target);
        }
        const remaining = await fs.readdir(legacyRoot);
        if (remaining.length === 0) await fs.rmdir(legacyRoot);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  })();
  try {
    await workspaceInitialization;
  } catch (error) {
    workspaceInitialization = null;
    throw error;
  }
}

function resolveWorkspacePath(relativePath: string) {
  const normalized = relativePath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (
    !normalized ||
    normalized.startsWith("/") ||
    segments.some((segment) => !segment || segment === "." || segment === ".." || segment.startsWith("."))
  ) {
    throw new Error("Invalid workspace path");
  }

  const absolutePath = path.resolve(workspaceRoot, ...segments);
  const relative = path.relative(workspaceRoot, absolutePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Path is outside the workspace");
  }
  return { absolutePath, segments };
}

async function assertNoSymlinks(segments: string[]) {
  let current = workspaceRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error("File not found");
      }
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error("Symbolic links are not allowed");
  }
}

async function readTree(absolutePath: string, relativePath: string, depth = 0): Promise<FileNode> {
  const stat = await fs.lstat(absolutePath);
  const name = path.basename(absolutePath);
  if (stat.isDirectory()) {
    const entries = await fs.readdir(absolutePath, { withFileTypes: true });
    const children: FileNode[] = [];
    if (depth < 8) {
      for (const entry of entries.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN");
      })) {
        if (ignoredNames.has(entry.name) || entry.name.startsWith(".")) continue;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        const childPath = path.join(absolutePath, entry.name);
        const childRelative = path.posix.join(relativePath, entry.name);
        try {
          children.push(await readTree(childPath, childRelative, depth + 1));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    return { name, path: relativePath, kind: "directory", children };
  }
  return {
    name,
    path: relativePath,
    kind: "file",
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
  };
}

async function optionalTree(absolutePath: string, relativePath: string) {
  try {
    return await readTree(absolutePath, relativePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function errorResponse(c: Context, error: unknown) {
  const message = error instanceof Error ? error.message : "Workspace operation failed";
  const status = message === "File not found" ? 404 : message.includes("larger than") ? 413 : 400;
  return c.json({ error: message }, status);
}

app.get("/api/health", (c) => {
  return c.json({
    status: "ok",
    service: "pds-server",
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/workspace", async (c) => {
  try {
    await ensureWorkspace();
    return c.json({ rootPath: workspaceRoot });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.get("/api/workspace/tree", async (c) => {
  try {
    await ensureWorkspace();
    const [projects, mdss, legacyRequirements] = await Promise.all([
      readTree(projectsRoot, "projects"),
      optionalTree(mdssRoot, "design-systems/mdss"),
      optionalTree(path.join(workspaceRoot, "requirements"), "requirements"),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({
      rootPath: workspaceRoot,
      projects: projects.children ?? [],
      mdss,
      legacyRequirements: legacyRequirements?.children?.length ? legacyRequirements : null,
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/api/projects", async (c) => {
  try {
    await ensureWorkspace();
    const projectsStat = await fs.lstat(projectsRoot);
    if (!projectsStat.isDirectory() || projectsStat.isSymbolicLink()) throw new Error("Project directory is not safe");
    const body = await c.req.json<{ name?: string; description?: string }>();
    const name = body.name?.trim();
    const description = body.description?.trim() ?? "";
    if (!name) return c.json({ error: "项目名称不能为空" }, 400);
    if (name.length > 80 || description.length > 2000) return c.json({ error: "项目名称最多 80 字，简介最多 2000 字" }, 400);
    const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
    const id = base || `project-${Date.now()}`;
    const projectPath = path.join(projectsRoot, id);
    try {
      await fs.mkdir(projectPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return c.json({ error: "项目目录已存在，请调整项目名称" }, 409);
      throw error;
    }
    await fs.mkdir(path.join(projectPath, "requirements"), { recursive: true });
    const content = [`# ${name}`, "", "## 项目简介", "", description || "待补充。", "", "## 项目目标", "", "待补充。", ""].join("\n");
    await fs.writeFile(path.join(projectPath, "project.md"), content, "utf8");
    c.header("Cache-Control", "no-store");
    return c.json({ project: { name: id, path: `projects/${id}`, kind: "directory" }, projectPath: `projects/${id}` }, 201);
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/api/requirements/exploration", async (c) => {
  try {
    const body = await c.req.json<{ threadId?: string; projectPath?: string }>();
    if (!body.threadId || !body.projectPath) return c.json({ error: "缺少会话或 Project 信息" }, 400);
    const draft = await beginRequirementExploration(body.threadId, body.projectPath);
    return c.json({ draft });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/api/requirements/proposals", async (c) => {
  try {
    const body = await c.req.json<{ threadId?: string; projectPath?: string; summary?: unknown }>();
    if (!body.threadId || !body.projectPath) return c.json({ error: "缺少会话或 Project 信息" }, 400);
    const draft = await saveRequirementProposal(body.threadId, body.projectPath, body.summary);
    return c.json({ draft });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.get("/api/requirements/proposals/:threadId", async (c) => {
  try {
    return c.json({ draft: await getRequirementDraft(c.req.param("threadId")) });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/api/requirements/confirm", async (c) => {
  try {
    await ensureWorkspace();
    const body = await c.req.json<{ threadId?: string }>();
    if (!body.threadId) return c.json({ error: "缺少会话 ID" }, 400);
    const result = await confirmRequirementDraft(body.threadId, workspaceRoot);
    c.header("Cache-Control", "no-store");
    return c.json(result, 201);
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.get("/api/requirements/workflow", async (c) => {
  try {
    await ensureWorkspace();
    const requirementPath = c.req.query("path") ?? "";
    return c.json({ workflow: await getRequirementWorkflow(requirementPath, workspaceRoot) });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.post("/api/requirements/workflow/transition", async (c) => {
  try {
    await ensureWorkspace();
    const body = await c.req.json<{ path?: string; phase?: string }>();
    if (!body.path) return c.json({ error: "缺少 Requirement 路径" }, 400);
    return c.json({ workflow: await transitionRequirement(body.path, body.phase, workspaceRoot) });
  } catch (error) {
    return errorResponse(c, error);
  }
});

app.get("/api/workspace/file", async (c) => {
  try {
    await ensureWorkspace();
    const relativePath = c.req.query("path") ?? "";
    const { absolutePath, segments } = resolveWorkspacePath(relativePath);
    await assertNoSymlinks(segments);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile()) return c.json({ error: "Path is not a file" }, 400);
    if (stat.size > 1_000_000) return c.json({ error: "File is larger than the 1 MB preview limit" }, 413);
    const extension = path.extname(absolutePath).toLowerCase();
    if (!textExtensions.has(extension)) return c.json({ error: "This file type cannot be previewed" }, 415);
    const content = await fs.readFile(absolutePath, "utf8");
    c.header("Cache-Control", "no-store");
    return c.json({
      path: relativePath,
      content,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      mimeType: mimeTypes[extension] ?? "text/plain; charset=utf-8",
    });
  } catch (error) {
    return errorResponse(c, error);
  }
});

// This endpoint only serves workspace files. HTML is embedded by the UI in a
// sandboxed iframe without allow-same-origin, keeping prototype JS out of the PDS origin.
app.get("/api/workspace/preview/*", async (c) => {
  try {
    await ensureWorkspace();
    const prefix = "/api/workspace/preview/";
    const relativePath = decodeURIComponent(c.req.path.slice(prefix.length));
    const { absolutePath, segments } = resolveWorkspacePath(relativePath);
    await assertNoSymlinks(segments);
    const stat = await fs.stat(absolutePath);
    if (!stat.isFile()) return c.text("Not found", 404);
    if (stat.size > 5_000_000) return c.text("Preview resource is too large", 413);
    const extension = path.extname(absolutePath).toLowerCase();
    if (!previewExtensions.has(extension)) return c.text("Unsupported preview resource", 415);
    const body = await fs.readFile(absolutePath);
    return new Response(body, {
      headers: {
        "Content-Type": mimeTypes[extension] ?? "application/octet-stream",
        "Content-Security-Policy": "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to load preview";
    return c.text(message, message === "File not found" ? 404 : 400);
  }
});

app.route("/api/agent", agentRouter);

const port = Number(process.env.PDS_PORT ?? 4310);
const hostname = "127.0.0.1";

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.info(`PDS server listening at http://${hostname}:${info.port}`);
  console.info(`PDS workspace: ${workspaceRoot}`);
});
