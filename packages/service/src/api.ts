import path from "node:path";
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ServiceConfig } from "@ascend/shared";
import { localDateString, shiftDate } from "@ascend/shared";
import {
  commitTask,
  createDailyNote,
  createProject,
  createRealm,
  createTask,
  type CreateTaskOptions,
  deleteNote,
  listMarkdownFiles,
  readNote,
  removeTask,
  saveNote,
  updateTask,
} from "./vault.js";
import { carryTask, completeTask, deferTask, hasOpenChildren } from "./tasks.js";
import { copyEntry, moveEntry } from "./relocate.js";
import {
  countIndexedNotes,
  forgetNote,
  queryBacklinks,
  queryCommittedBlockIds,
  queryDailyTasks,
  queryProjects,
  queryRealms,
  queryTasks,
  queryTasksByBlockId,
  reindexNote,
  queryBacklinkDetail,
  queryBlocks,
  rebuildIndex,
  resolveBlock,
  scanVault,
  searchIndexedNotes,
} from "./indexer.js";
import * as relocate from "./relocate.js";
import {
  countInboxItems,
  dropInboxItem,
  fileInboxItem,
  keepInboxItem,
  listInbox,
  parseDestination,
  parseRef,
  type InboxResult,
} from "./inbox.js";
import * as trash from "./trash.js";
import * as git from "./git.js";
import { renameSchema, moveSchema, copySchema, trashRestoreSchema } from "./validation.js";

interface RequestContext {
  config: ServiceConfig;
  vault: string;
  database: Database;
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
  const isDev = process.env.ASCEND_ENV === "dev";
  const allowed = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    // Vite dev server origin (fixed port 5173 in dev mode)
    ...(isDev ? ["http://127.0.0.1:5173", "http://localhost:5173"] : []),
    ...allowedExtensionOrigins(),
  ];
  return allowed.includes(origin);
}

// SEC-008: Simple in-memory rate limiter
interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const rateLimitMap = new Map<string, RateLimitEntry>();
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const RATE_LIMIT_MAX_REQUESTS = 100; // 100 requests per minute per IP

export function checkRateLimit(ip: string): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);
  
  if (!entry || now > entry.resetAt) {
    // First request or window expired
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, remaining: RATE_LIMIT_MAX_REQUESTS - 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
  }
  
  if (entry.count >= RATE_LIMIT_MAX_REQUESTS) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }
  
  entry.count++;
  return { allowed: true, remaining: RATE_LIMIT_MAX_REQUESTS - entry.count, resetAt: entry.resetAt };
}

export function getClientIp(request: Request): string {
  // Check for forwarded headers (behind proxy)
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() || forwarded;
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp;
  // Fallback: use a hash of the user agent + random for local dev
  const userAgent = request.headers.get("user-agent") || "";
  return `local-${createHash("sha256").update(userAgent).digest("hex").slice(0, 8)}`;
}

export function isAuthorized(request: Request, url: URL, token: string, port: number): boolean {
  if (isAllowedOrigin(request, port)) return true;
  return (
    parseCookie(request, "ascend_session") === token ||
    request.headers.get("x-ascend-token") === token ||
    url.searchParams.get("token") === token
  );
}

async function sendJson(
  data: unknown,
  init: ResponseInit = {},
  request: Request = new Request("http://127.0.0.1"),
  port = 0,
): Promise<Response> {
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

function sendError(
  message: string,
  status = 400,
  details?: unknown,
  request?: Request,
  port = 0,
  environment?: "development" | "production",
): Promise<Response> {
  // SEC-007: Don't leak error stacks in production
  const safeDetails = environment === "production" && details instanceof Error
    ? undefined
    : details;
  return sendJson(
    { code: "error", message, ...(safeDetails === undefined ? {} : { details: safeDetails }) },
    { status },
    request,
    port,
  );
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

function readPins(database: Database): string[] {
  const row = database.query("SELECT value FROM meta WHERE key = 'pins'").get() as {
    value?: string;
  } | null;
  if (!row?.value) return [];
  try {
    const parsed = JSON.parse(row.value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((pin): pin is string => typeof pin === "string")
      : [];
  } catch {
    return [];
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
  const isDocument = filePath.endsWith(".html");
  const contentType = isDocument
    ? "text/html; charset=utf-8"
    : filePath.endsWith(".js")
      ? "text/javascript; charset=utf-8"
      : filePath.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "application/octet-stream";
  // Serving the app's own document is the handshake: the tab leaves with a
  // loopback-bound, HttpOnly, SameSite=Strict session cookie, which its
  // same-origin fetches then carry. Those fetches send no Origin header at all,
  // so without this the app could not authenticate to its own Service.
  const sessionCookie = isDocument
    ? {
        "set-cookie": `ascend_session=${encodeURIComponent(context.token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
      }
    : {};
  return new Response(await file.arrayBuffer(), {
    headers: {
      "content-type": contentType,
      ...sessionCookie,
      ...corsHeaders(request, context.getPort()),
    },
  });
}

export async function handleRequest(request: Request, context: RequestContext): Promise<Response> {
  const url = new URL(request.url);
  const port = context.getPort();
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: corsHeaders(request, port) });

  if (url.pathname === "/api/handshake" && request.method === "POST") {
    // A browser must come from an allowlisted origin; anything else (the CLI,
    // the native host) has to present the token it already holds. Without this
    // the handshake hands full vault access to any page that can guess the port.
    if (!isAuthorized(request, url, context.token, port)) {
      return sendError("Unauthorized", 401, undefined, request, port);
    }
    const cookie = parseCookie(request, "ascend_session");
    if (cookie === context.token) {
      return sendJson(
        { ok: true, port, vault: context.vault, environment: context.config.environment },
        {},
        request,
        port,
      );
    }
    return sendJson(
      {
        ok: true,
        token: context.token,
        port,
        vault: context.vault,
        environment: context.config.environment,
      },
      {
        headers: {
          "set-cookie": `ascend_session=${encodeURIComponent(context.token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
        },
      },
      request,
      port,
    );
  }

  if (!isAuthorized(request, url, context.token, port)) {
    return sendError("Unauthorized", 401, undefined, request, port);
  }

  try {
    if (url.pathname === "/api/health")
      return sendJson(
        { ok: true, port, vault: context.vault, environment: context.config.environment },
        {},
        request,
        port,
      );
    if (url.pathname === "/api/status") {
      const status = git.gitStatus(context.vault, context.database);
      const gitState =
        status.conflicted.length > 0
          ? "conflict"
          : status.dirty > 0
            ? String(status.dirty)
            : status.repo
              ? "clean"
              : "unavailable";
      return sendJson(
        {
          ok: true,
          port,
          vault: context.vault,
          environment: context.config.environment,
          uptimeSeconds: Math.max(0, Math.floor((Date.now() - context.startedAt) / 1000)),
          gitState,
          indexCount: countIndexedNotes(context.database),
        },
        {},
        request,
        port,
      );
    }
    if (url.pathname === "/api/bootstrap")
      return sendJson(
        {
          ok: true,
          vault: context.vault,
          realms: queryRealms(context.database),
          files: await listMarkdownFiles(context.vault),
          inboxCount: await countInboxItems(context.vault),
        },
        {},
        request,
        port,
      );
    if (url.pathname === "/api/vault")
      return sendJson(
        {
          ok: true,
          root: context.vault,
          realms: queryRealms(context.database),
          files: await listMarkdownFiles(context.vault),
          inboxCount: await countInboxItems(context.vault),
        },
        {},
        request,
        port,
      );
    if (url.pathname === "/api/realms")
      return sendJson({ realms: queryRealms(context.database) }, {}, request, port);
    if (url.pathname === "/api/config") return sendJson(context.config, {}, request, port);
    // Pins are global and capped at three (DESIGN.md §5). They are app state, so
    // they live in SQLite rather than in the browser, which the Service cannot
    // reach and which would not survive a different browser.
    if (url.pathname === "/api/pins" && request.method === "GET") {
      return sendJson({ pins: readPins(context.database) }, {}, request, port);
    }
    if (url.pathname === "/api/pins" && request.method === "PUT") {
      const body = await readBody<{ pins?: unknown }>(request);
      const pins = Array.isArray(body.pins)
        ? body.pins.filter((pin): pin is string => typeof pin === "string").slice(0, 3)
        : [];
      context.database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('pins', ?)", [
        JSON.stringify(pins),
      ]);
      return sendJson({ pins }, {}, request, port);
    }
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
    // Called on tab focus as well as on demand: CLAUDE.md's answer to having no
    // filesystem change notifications.
    if (url.pathname === "/api/reindex" || url.pathname === "/api/rescan") {
      const result = await scanVault(context.database, context.vault);
      return sendJson({ ok: true, ...result }, {}, request, port);
    }

    /**
     * Moving and copying. The index is keyed by path, so both rebuild it rather
     * than patching rows — the cache is derived and cheap to rebuild, and a
     * half-updated index is worse than a slow one.
     */
    if (
      (url.pathname === "/api/move" || url.pathname === "/api/copy") &&
      request.method === "POST"
    ) {
      const body = await readBody<{ source?: string; destination?: string }>(request);
      if (!body.source || typeof body.destination !== "string") {
        return sendError(
          "A source and a destination folder are required",
          400,
          undefined,
          request,
          port,
        );
      }
      const relocate = url.pathname === "/api/move" ? moveEntry : copyEntry;
      const result = await relocate(context.vault, body.source, body.destination);
      await rebuildIndex(context.database, context.vault);
      return sendJson({ ok: true, ...result }, {}, request, port);
    }

    /**
     * The cache reset. It deletes only what `.ascend/` holds — SQLite, the FTS
     * index, the checklist index, the Tab Log — and rebuilds it from the notes.
     * Not one Markdown file is touched, which is the whole point: the cache is
     * derived, so throwing it away can only cost time.
     */
    /**
     * Resolving `[[note#^id]]`. `note` narrows it when the link carried a path;
     * without one a bare id resolves only when a single note holds it, so the
     * route answers with every match and says how many it found rather than
     * picking one.
     */
    if (url.pathname === "/api/blocks" && request.method === "GET") {
      const blockId = url.searchParams.get("id");
      const notePath = url.searchParams.get("note") ?? undefined;
      if (!blockId) return sendError("A block id is required", 400, undefined, request, port);
      const matches = resolveBlock(context.database, blockId, notePath);
      return sendJson({ ok: true, matches, ambiguous: matches.length > 1 }, {}, request, port);
    }

    const blocksMatch = url.pathname.match(/^\/api\/blocks\/([^/]+)$/);
    if (blocksMatch && request.method === "GET") {
      return sendJson(
        { ok: true, blocks: queryBlocks(context.database, decodePath(blocksMatch[1]!)) },
        {},
        request,
        port,
      );
    }

    if (url.pathname === "/api/reset-cache" && request.method === "POST") {
      const result = await rebuildIndex(context.database, context.vault);
      return sendJson({ ok: true, ...result }, {}, request, port);
    }

    const noteMatch = url.pathname.match(/^\/api\/notes\/([^/]+)$/);
    if (noteMatch) {
      const notePath = decodePath(noteMatch[1]!);
      if (request.method === "GET")
        return sendJson(await readNote(context.vault, notePath), {}, request, port);
      if (request.method === "PUT") {
        const saved = await saveNote(
          context.vault,
          notePath,
          (await readBody<{ content: string }>(request)).content,
        );
        await reindexNote(context.database, context.vault, saved.path);
        return sendJson(saved, {}, request, port);
      }
      if (request.method === "DELETE") {
        await trash.moveToTrash(
          { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
          notePath,
          "note",
        );
        forgetNote(context.database, notePath);
        return sendJson({ ok: true }, {}, request, port);
      }
    }
    if (url.pathname === "/api/realm" && request.method === "POST") {
      const body = await readBody<{ name: string; purpose?: string }>(request);
      const realm = await createRealm(context.vault, body.name, body.purpose ?? "");
      await scanVault(context.database, context.vault);
      return sendJson(realm, {}, request, port);
    }
    if (url.pathname === "/api/notes" && request.method === "POST") {
      const body = await readBody<{
        path?: string;
        title?: string;
        content: string;
        realm?: string;
      }>(request);
      const realm = body.realm ?? "Core";
      const notePath =
        body.path ??
        `${realm}/${
          (body.title ?? "Untitled")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "untitled"
        }.md`;
      const created = await saveNote(context.vault, notePath, body.content);
      await reindexNote(context.database, context.vault, created.path);
      return sendJson(created, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "GET") {
      return sendJson(
        { tasks: queryTasks(context.database, realmForRequest(url, "Core")) },
        {},
        request,
        port,
      );
    }
    if (url.pathname === "/api/tasks" && request.method === "POST") {
      const body = await readBody<{ path?: string; text: string; heading?: string }>(request);
      const destination = body.path ?? `${realmForRequest(url, "Core")}/Tasks.md`;
      
      // Validate destination path: only <Realm>/Tasks.md or <Realm>/Projects/<Name>/index.md
      const destParts = destination.split("/");
      const currentRealm = realmForRequest(url, "Core");
      const destRealm = destParts[0] ?? "";
      if (destParts.length < 2 || (destRealm !== currentRealm && !context.vault.includes(destRealm))) {
        return sendJson({ ok: false, message: "Invalid destination: must be within a Realm" }, { status: 400 }, request, port);
      }
      
      // Check if it's a project index.md (direct child project)
      let heading = body.heading;
      if (destParts.length === 4 && destParts[1] === "Projects" && destParts[3] === "index.md") {
        heading = heading ?? "Tasks";
      } else if (destParts.length === 2 && destParts[1] === "Tasks.md") {
        heading = heading ?? "Tasks";
      } else {
        return sendJson({ ok: false, message: "Invalid destination: must be <Realm>/Tasks.md or <Realm>/Projects/<Name>/index.md" }, { status: 400 }, request, port);
      }
      
      // isTaken from indexer's block lookup
      const isTaken = (id: string) => queryTasksByBlockId(context.database, id).length > 0;
      const options: CreateTaskOptions = { heading, isTaken };
      const task = await createTask(context.vault, destination, body.text, options);
      await reindexNote(context.database, context.vault, destination);
      return sendJson(task, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "PATCH") {
      const body = await readBody<{
        path: string;
        line?: number;
        blockId?: string;
        done?: boolean;
      }>(request);
      // Completion cascades through subtasks and reaches both copies of a
      // committed task, so it goes through completeTask rather than a line edit.
      const result = await completeTask(context.database, context.vault, {
        path: body.path,
        done: body.done !== false,
        ...(body.blockId === undefined ? {} : { blockId: body.blockId }),
        ...(body.line === undefined ? {} : { line: body.line }),
      });
      for (const written of result.written)
        await reindexNote(context.database, context.vault, written);
      return sendJson({ ok: result.changed > 0, ...result }, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "DELETE") {
      const body = await readBody<{ path: string; line?: number; blockId?: string }>(request);
      const removed = await removeTask(context.vault, body);
      await reindexNote(context.database, context.vault, body.path);
      return sendJson({ ok: removed }, {}, request, port);
    }
    if (url.pathname === "/api/daily" && request.method === "GET") {
      const date = url.searchParams.get("date") ?? localDateString();
      const dailyPath = await createDailyNote(context.vault, date);
      const dailyNote = await readNote(context.vault, dailyPath);
      return sendJson(dailyNote, {}, request, port);
    }
    // Yesterday's unfinished work, for the review widget.
    // Yesterday's Review: defer a line, or carry it into today. Completing and
    // removing already have routes, so the review reuses those.
    if (url.pathname === "/api/yesterday/defer" && request.method === "POST") {
      const body = await readBody<{ path: string; line?: number; blockId?: string }>(request);
      const deferred = await deferTask(context.vault, body);
      await reindexNote(context.database, context.vault, body.path);
      return sendJson({ ok: deferred }, {}, request, port);
    }
    if (url.pathname === "/api/yesterday/carry" && request.method === "POST") {
      const body = await readBody<{ path: string; line?: number; blockId?: string; date?: string }>(
        request,
      );
      const result = await carryTask(context.vault, body, body.date);
      for (const written of result.written)
        await reindexNote(context.database, context.vault, written);
      return sendJson(result, {}, request, port);
    }
    if (url.pathname === "/api/yesterday" && request.method === "GET") {
      const yesterday = shiftDate(localDateString(), -1);
      const date = url.searchParams.get("date") ?? yesterday;
      return sendJson({ date, tasks: queryDailyTasks(context.database, date) }, {}, request, port);
    }
    if (url.pathname === "/api/daily/commit" && request.method === "POST") {
      const body = await readBody<{ path: string; line?: number; blockId?: string; date?: string }>(
        request,
      );
      // A parent with unfinished children cannot be committed: commit the
      // leaves, or finish the parent (IMPLEMENTATION.md §5).
      const sourceLines = (await readNote(context.vault, body.path)).content.split(/\r?\n/);
      const at =
        body.line !== undefined
          ? body.line - 1
          : sourceLines.findIndex(
              (line: string) => body.blockId !== undefined && line.includes(`^${body.blockId}`),
            );
      if (at >= 0 && hasOpenChildren(sourceLines, at)) {
        return sendError(
          "That task has unfinished subtasks. Commit those, or finish them first.",
          409,
          undefined,
          request,
          port,
        );
      }
      const isTaken = (id: string) => queryTasksByBlockId(context.database, id).length > 0;
      const dailyPath = await commitTask(context.vault, body, body.date, { isTaken });
      // The source may have just been stamped with a block id, so both files
      // are reindexed, not only the Daily Note.
      await reindexNote(context.database, context.vault, body.path);
      await reindexNote(context.database, context.vault, dailyPath);
      return sendJson({ path: dailyPath }, {}, request, port);
    }
    // Which block ids today's Daily Note already holds, so the pool can badge a
    // committed line instead of hiding it (ADR-0028: "committed today" is derived).
    if (url.pathname === "/api/daily/committed" && request.method === "GET") {
      const date = url.searchParams.get("date") ?? localDateString();
      return sendJson(
        { date, blockIds: queryCommittedBlockIds(context.database, date) },
        {},
        request,
        port,
      );
    }
    // Triage (ADR-0025, ADR-0031). Items are named by hash plus the line they
    // were read at; an item that no longer matches is a 409, never a guess.
    if (url.pathname === "/api/inbox" || url.pathname.startsWith("/api/inbox/")) {
      const inbox = {
        vault: context.vault,
        cacheDirectory: context.cacheDirectory,
        database: context.database,
      };
      const finish = async (result: InboxResult) => {
        if (!result.ok) return sendError(result.message, 409, undefined, request, port);
        for (const written of result.written)
          await reindexNote(context.database, context.vault, written);
        return sendJson(
          { ...result, inboxCount: await countInboxItems(context.vault) },
          {},
          request,
          port,
        );
      };
      if (url.pathname === "/api/inbox" && request.method === "GET") {
        const items = await listInbox(inbox);
        return sendJson(
          { items, inboxCount: items.filter((item) => item.reviewedAt === undefined).length },
          {},
          request,
          port,
        );
      }
      const body = await readBody<{ line?: unknown; hash?: unknown; destination?: unknown }>(
        request,
      );
      const ref = parseRef(body);
      if (!ref) return sendError("An inbox item hash is required", 400, undefined, request, port);
      if (url.pathname === "/api/inbox/file" && request.method === "POST") {
        const destination = parseDestination(body.destination);
        if (!destination)
          return sendError("A destination is required", 400, undefined, request, port);
        return finish(await fileInboxItem(inbox, ref, destination));
      }
      if (url.pathname === "/api/inbox/keep" && request.method === "POST") {
        return finish(await keepInboxItem(inbox, ref));
      }
      if (url.pathname === "/api/inbox" && request.method === "DELETE") {
        return finish(await dropInboxItem(inbox, ref));
      }
    }
    if (url.pathname === "/api/projects" && request.method === "GET") {
      return sendJson(
        { projects: queryProjects(context.database, realmForRequest(url, "Core")) },
        {},
        request,
        port,
      );
    }
    if (url.pathname === "/api/projects" && request.method === "POST") {
      const body = await readBody<{ name: string; realm?: string }>(request);
      const project = await createProject(context.vault, body.realm ?? "Core", body.name);
      await reindexNote(context.database, context.vault, project.index_path);
      return sendJson(project, {}, request, port);
    }
    if (url.pathname === "/api/search")
      return sendJson(
        { results: searchIndexedNotes(context.database, url.searchParams.get("q") ?? "") },
        {},
        request,
        port,
      );
    // Git routes
    if (url.pathname === "/api/git" && request.method === "GET") {
      return sendJson(git.gitStatus(context.vault, context.database), {}, request, port);
    }
    if (url.pathname === "/api/git/init" && request.method === "POST") {
      const result = await git.gitInit(context.vault, context.database);
      return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/git/enable" && request.method === "POST") {
      const result = await git.gitEnable(context.vault, context.database);
      return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/git/decline" && request.method === "POST") {
      return sendJson(git.gitDecline(context.database), {}, request, port);
    }
    if (url.pathname === "/api/git/commit" && request.method === "POST") {
      const { message } = await readBody<{ message?: string }>(request);
      const result = await git.gitCommitAll(context.vault, context.database, message || git.buildCommitMessage(0));
      return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/git/sync" && request.method === "POST") {
      const result = await git.gitSync(context.vault, context.database);
      return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/git/resume" && request.method === "POST") {
      return sendJson(git.gitResume(context.database), {}, request, port);
    }

    // Trash routes
    if (url.pathname === "/api/trash" && request.method === "GET") {
      return sendJson(await trash.listTrash({ vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database }), {}, request, port);
    }
    if (url.pathname === "/api/trash/restore" && request.method === "POST") {
      const { id } = await readBody<{ id: string }>(request);
      return sendJson(await trash.restoreFromTrash({ vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database }, id), {}, request, port);
    }
    if (url.pathname === "/api/trash/purge" && request.method === "POST") {
      const result = await trash.purgeExpired(
        { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
        { retentionDays: context.config.trashRetentionDays ?? 15 },
      );
      return sendJson(result, {}, request, port);
    }

    // Relocate routes
    if (url.pathname === "/api/rename" && request.method === "POST") {
      const body = await readBody(request);
      const parsed = renameSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson({ ok: false, message: "Invalid input", errors: parsed.error.flatten().fieldErrors }, { status: 400 }, request, port);
      }
      const result = await relocate.renameEntry(context.vault, parsed.data.source, parsed.data.newName);
      return sendJson(result, { status: result.rewritten !== undefined ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/move" && request.method === "POST") {
      const body = await readBody(request);
      const parsed = moveSchema.safeParse(body);
      if (!parsed.success) {
        return sendJson({ ok: false, message: "Invalid input", errors: parsed.error.flatten().fieldErrors }, { status: 400 }, request, port);
      }
      const result = await relocate.moveEntry(context.vault, parsed.data.source, parsed.data.destination);
      return sendJson(result, { status: result.rewritten !== undefined ? 200 : 400 }, request, port);
    }
    if (url.pathname === "/api/copy" && request.method === "POST") {
      const body = await readBody(request);
      const parsed = copySchema.safeParse(body);
      if (!parsed.success) {
        return sendJson({ ok: false, message: "Invalid input", errors: parsed.error.flatten().fieldErrors }, { status: 400 }, request, port);
      }
      const result = await relocate.copyEntry(context.vault, parsed.data.source, parsed.data.destination);
      return sendJson(result, { status: result.rewritten !== undefined ? 200 : 400 }, request, port);
    }


    if (url.pathname === "/api/backlinks") {
      const target = decodePath(url.searchParams.get("path") ?? "");
      return sendJson(
        {
          links: queryBacklinks(context.database, target),
          backlinks: queryBacklinkDetail(context.database, target),
        },
        {},
        request,
        port,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return sendError(message, 400, error instanceof Error ? error.stack : undefined, request, port, context.config.environment);
  }

  const staticResponse = await serveStatic(request, context);
  if (staticResponse) return staticResponse;
  return sendError("Not found", 404, undefined, request, port);
}

export function appDistDirectory(): string {
  return path.resolve(import.meta.dirname, "../../app/dist");
}
