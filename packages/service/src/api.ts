import path from "node:path";
import type { ServiceConfig } from "@ascend/shared";
import {
  commitTask,
  createDailyNote,
  createProject,
  createRealm,
  createTask,
  deleteNote,
  getBacklinks,
  listMarkdownFiles,
  listProjects,
  listRealms,
  listTasks,
  readNote,
  removeTask,
  saveNote,
  searchNotes,
  updateTask,
} from "./vault.js";

interface RequestContext {
  config: ServiceConfig;
  vault: string;
  database: { getIndexCount?: () => number };
  cacheDirectory: string;
  configDir: string;
  logger: { tail: (lineCount: number) => Promise<string> };
  token: string;
  startedAt: number;
  appDistDirectory: string;
  getPort: () => number;
  stop: () => Promise<void>;
}

function corsHeaders(request: Request, port: number): Record<string, string> {
  const origin = request.headers.get("origin");
  // Only an allowlisted origin gets CORS headers at all. Echoing an arbitrary
  // origin alongside allow-credentials would let any page the user visits read
  // responses from the Service. See IMPLEMENTATION.md section 3.
  if (!origin || !isAllowedOrigin(request, port)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "content-type,x-ascend-token",
  };
}

export function parseCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) return decodeURIComponent(valueParts.join("="));
  }
  return null;
}

// Extension IDs are not known until the extension ships in Stage 2; until then
// this is the hook that will carry them, fed from the environment.
function allowedExtensionOrigins(): string[] {
  return (process.env.ASCEND_EXTENSION_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.startsWith("chrome-extension://"));
}

export function isAllowedOrigin(request: Request, port: number): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    ...allowedExtensionOrigins(),
  ].includes(origin);
}

export function isAuthorized(request: Request, url: URL, token: string, port: number): boolean {
  if (isAllowedOrigin(request, port)) return true;
  return parseCookie(request, "ascend_session") === token
    || request.headers.get("x-ascend-token") === token
    || url.searchParams.get("token") === token;
}

async function sendJson(data: unknown, init: ResponseInit = {}, request: Request = new Request("http://127.0.0.1"), port = 0): Promise<Response> {
  return new Response(JSON.stringify(data, null, 2), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...corsHeaders(request, port),
      ...(init.headers ?? {}),
    },
  });
}

function sendError(message: string, status = 400, details?: unknown, request?: Request, port = 0): Promise<Response> {
  return sendJson({ code: "error", message, ...(details === undefined ? {} : { details }) }, { status }, request, port);
}

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value).replace(/\\/g, "/");
  } catch {
    throw new Error("Invalid URL path encoding");
  }
}

async function readBody<T>(request: Request): Promise<T> {
  if (request.method === "GET" || request.method === "HEAD") return {} as T;
  try {
    return (await request.json()) as T;
  } catch {
    throw new Error("Request body must be valid JSON");
  }
}

function realmForRequest(url: URL, fallback: string): string {
  return url.searchParams.get("realm")?.trim() || fallback || "Core";
}

async function serveStatic(request: Request, context: RequestContext): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const relative = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  const root = path.resolve(context.appDistDirectory);
  const filePath = path.resolve(root, relative);
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
    return sendError("Forbidden", 403, undefined, request, context.getPort());
  }
  const file = Bun.file(filePath);
  if (!(await file.exists())) return null;
  const contentType = filePath.endsWith(".html")
    ? "text/html; charset=utf-8"
    : filePath.endsWith(".js")
      ? "text/javascript; charset=utf-8"
      : filePath.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "application/octet-stream";
  return new Response(await file.arrayBuffer(), { headers: { "content-type": contentType, ...corsHeaders(request, context.getPort()) } });
}

export async function handleRequest(request: Request, context: RequestContext): Promise<Response> {
  const url = new URL(request.url);
  const port = context.getPort();
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request, port) });

  if (url.pathname === "/api/handshake" && request.method === "POST") {
    // A browser must come from an allowlisted origin; anything else (the CLI,
    // the native host) has to present the token it already holds. Without this
    // the handshake hands full vault access to any page that can guess the port.
    if (!isAuthorized(request, url, context.token, port)) {
      return sendError("Unauthorized", 401, undefined, request, port);
    }
    const cookie = parseCookie(request, "ascend_session");
    if (cookie === context.token) {
      return sendJson({ ok: true, port, vault: context.vault, environment: context.config.environment }, {}, request, port);
    }
    return sendJson({
      ok: true,
      token: context.token,
      port,
      vault: context.vault,
      environment: context.config.environment,
    }, {
      headers: {
        "set-cookie": `ascend_session=${encodeURIComponent(context.token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
      },
    }, request, port);
  }

  if (!isAuthorized(request, url, context.token, port)) {
    return sendError("Unauthorized", 401, undefined, request, port);
  }

  try {
    if (url.pathname === "/api/health") return sendJson({ ok: true, port, vault: context.vault, environment: context.config.environment }, {}, request, port);
    if (url.pathname === "/api/status") return sendJson({
      ok: true,
      port,
      vault: context.vault,
      environment: context.config.environment,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - context.startedAt) / 1000)),
      gitState: "unavailable",
      indexCount: context.database.getIndexCount?.() ?? 0,
    }, {}, request, port);
    if (url.pathname === "/api/bootstrap") return sendJson({
      ok: true,
      vault: context.vault,
      realms: await listRealms(context.vault),
      files: await listMarkdownFiles(context.vault),
    }, {}, request, port);
    if (url.pathname === "/api/vault") return sendJson({ ok: true, root: context.vault, realms: await listRealms(context.vault), files: await listMarkdownFiles(context.vault) }, {}, request, port);
    if (url.pathname === "/api/realms") return sendJson({ realms: await listRealms(context.vault) }, {}, request, port);
    if (url.pathname === "/api/config") return sendJson(context.config, {}, request, port);
    if (url.pathname === "/api/logs.tail") {
      const count = Math.min(500, Math.max(1, Number(url.searchParams.get("lines") ?? "50")));
      return sendJson({ logs: await context.logger.tail(count) }, {}, request, port);
    }
    if (url.pathname === "/api/stop" && request.method === "POST") {
      // Shut down after this response has been flushed; stopping first closes
      // the socket and the caller sees a connection error rather than an ack.
      const response = await sendJson({ ok: true }, {}, request, port);
      setTimeout(() => void context.stop(), 50);
      return response;
    }
    if (url.pathname === "/api/reindex") {
      const notes = await listMarkdownFiles(context.vault);
      const tasks = await listTasks(context.vault);
      context.database.getIndexCount?.();
      return sendJson({ ok: true, notes: notes.length, tasks: tasks.length }, {}, request, port);
    }

    const noteMatch = url.pathname.match(/^\/api\/notes\/([^/]+)$/);
    if (noteMatch) {
      const notePath = decodePath(noteMatch[1]!);
      if (request.method === "GET") return sendJson(await readNote(context.vault, notePath), {}, request, port);
      if (request.method === "PUT") return sendJson(await saveNote(context.vault, notePath, (await readBody<{ content: string }>(request)).content), {}, request, port);
      if (request.method === "DELETE") { await deleteNote(context.vault, notePath); return sendJson({ ok: true }); }
    }
    if (url.pathname === "/api/realm" && request.method === "POST") {
      const body = await readBody<{ name: string }>(request);
      return sendJson(await createRealm(context.vault, body.name), {}, request, port);
    }
    if (url.pathname === "/api/notes" && request.method === "POST") {
      const body = await readBody<{ path?: string; title?: string; content: string; realm?: string }>(request);
      const realm = body.realm ?? "Core";
      const notePath = body.path ?? `${realm}/${(body.title ?? "Untitled").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled"}.md`;
      return sendJson(await saveNote(context.vault, notePath, body.content), {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "GET") {
      const realm = realmForRequest(url, "Core");
      return sendJson({ tasks: await listTasks(context.vault, realm) }, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "POST") {
      const body = await readBody<{ path?: string; text: string }>(request);
      const destination = body.path ?? `${realmForRequest(url, "Core")}/Tasks.md`;
      return sendJson(await createTask(context.vault, destination, body.text), {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "PATCH") {
      return sendJson(await updateTask(context.vault, await readBody<{ path: string; line?: number; blockId?: string; done?: boolean }>(request)), {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "DELETE") {
      return sendJson({ ok: await removeTask(context.vault, await readBody<{ path: string; line?: number; blockId?: string }>(request)) }, {}, request, port);
    }
    if (url.pathname === "/api/daily" && request.method === "GET") {
      const date = url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
      const dailyPath = await createDailyNote(context.vault, date);
      const dailyNote = await readNote(context.vault, dailyPath);
      return sendJson(dailyNote, {}, request, port);
    }
    if (url.pathname === "/api/daily/commit" && request.method === "POST") {
      const body = await readBody<{ path: string; line?: number; blockId?: string; date?: string }>(request);
      return sendJson({ path: await commitTask(context.vault, body, body.date) }, {}, request, port);
    }
    if (url.pathname === "/api/projects" && request.method === "GET") {
      return sendJson({ projects: await listProjects(context.vault, realmForRequest(url, "Core")) }, {}, request, port);
    }
    if (url.pathname === "/api/projects" && request.method === "POST") {
      const body = await readBody<{ name: string; realm?: string }>(request);
      return sendJson(await createProject(context.vault, body.realm ?? "Core", body.name), {}, request, port);
    }
    if (url.pathname === "/api/search") return sendJson({ results: await searchNotes(context.vault, url.searchParams.get("q") ?? "") }, {}, request, port);
    if (url.pathname === "/api/backlinks") return sendJson({ links: await getBacklinks(context.vault, decodePath(url.searchParams.get("path") ?? "")) }, {}, request, port);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return sendError(message, 400, error instanceof Error ? error.stack : undefined, request, port);
  }

  const staticResponse = await serveStatic(request, context);
  if (staticResponse) return staticResponse;
  return sendError("Not found", 404, undefined, request, port);
}

export function appDistDirectory(): string {
  return path.resolve(import.meta.dirname, "../../app/dist");
}
