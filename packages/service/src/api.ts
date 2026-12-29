import path from "node:path";
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ServiceConfig } from "@ascend/shared";
import { EXTENSION_ORIGIN, localDateString } from "@ascend/shared";
import { connectedExtensions, type ExtensionRegistry } from "./extensions.js";
import {
  createDailyNote,
  listMarkdownFiles,
  readNote,
  saveNote,
} from "./vault.js";
import { resolveVaultNote } from "./vault-path.js";
import { PANEL_CONTEXT_EVENT, panelContext } from "./panel-context.js";
import { readPins, readViewState, writePins, writeViewState } from "./view-state.js";
import { deleteRealm, renameRealm } from "./realms.js";
import { readVaultImage, saveAttachment } from "./attachments.js";
import { exportAnki } from "./anki-export.js";
import { importAnki } from "./anki-import.js";
import { MAX_ARCHIVE_BYTES } from "./anki-source.js";
import { withFileLock } from "./write-lock.js";
import { carryTask, deferTask } from "./tasks.js";
import { copyEntry, moveEntry } from "./relocate.js";
import { fileFailureMessage, LayoutRefusal, listRealmFolders, resolveRealmSource } from "./widgets.js";
import {
  forgetNote,
  queryBacklinks,
  queryCommittedBlockIds,
  queryDailyTasks,
  queryPreviousDailyDate,
  queryProjects,
  queryRealms,
  queryTasks,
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
import * as gitConflicts from "./git-conflicts.js";
import { addPrivate, listPrivate, removePrivate } from "./private-notes.js";
import { replaceFrontmatterEntry } from "./frontmatter.js";
import type { GitContext } from "./git.js";
import { type CommitSchedule, runGitSettings } from "./commit-schedule.js";
import { renameSchema, moveSchema, copySchema, trashRestoreSchema } from "./validation.js";
import { getEmbeddedAssets } from "./embedded.js";
import { type AuthState,consumeHandshakeToken, issueHandshakeToken, secretMatches } from "./auth.js";
import {
  commitTaskToDaily,
  completeTaskAndIndex,
  createProjectAndIndex,
  createRealmAndIndex,
  createTaskInRealm,
  OperationError,
  planTaskAndIndex,
  repeatTaskAndIndex,
  removeTaskAndIndex,
  saveNoteAndIndex,
  setNoteTags,
  setRealmViewAndIndex,
  setRealmWidgetsAndIndex,
  serviceStatus,
  tailLogs,
} from "./operations.js";
import {
  cancelImport,
  importProgress,
  scanImportSource,
  startRealmImport,
  type ImportRegistry,
} from "./realm-import.js";
import { parseCalendarQuery, queryCalendarRange } from "./calendar.js";
import { isDungeonCommand, runDungeonCommand } from "./dungeon.js";
import { isPresetCommand, runPresetCommand } from "./presets.js";
import { isScheduleCommand, runScheduleCommand } from "./schedule-commands.js";
import { listProtectionGaps } from "./protection-gaps.js";
import { queryCardQueue, queryCardStats, queryScheduledCards, reviewCard } from "./reviews.js";

/** Everything a route needs, passed in explicitly by `server.ts`. */
export interface RequestContext {
  config: ServiceConfig;
  vault: string;
  database: Database;
  cacheDirectory: string;
  configDir: string;
  logger: {
    tail: (lineCount: number) => Promise<string>;
    /** Writes the Service log; optional so a test context can leave it out. */
    log?: ((level: "info" | "warn" | "error", message: string) => Promise<void>) | undefined;
  };
  auth: AuthState;
  startedAt: number;
  /** Told which vault paths a mutation wrote, so the socket can push an event. */
  onChange?: ((paths: string[]) => void) | undefined;
  /** Told that a rescan ran, so the Reminder schedule can be recomputed from the fresh index. */
  onRescan?: (() => void) | undefined;
  /** Pushes an event to every socket; the Dungeon announces its state through it. */
  publish?: ((type: string, payload: unknown) => void) | undefined;
  appDistDirectory: string;
  /** The extensions connected over the socket, for `GET /api/extensions`. */
  extensions: ExtensionRegistry;
  getPort: () => number;
  stop: () => Promise<void>;
  /**
   * The vault's git layer. The running Service always sets it; a test that
   * builds a context without it gets 503 from the git routes.
   */
  git?: GitContext | undefined;
  /** The auto-commit schedule behind `/api/git/settings`. */
  commitSchedule?: CommitSchedule | undefined;
  /** The folder imports running or finished this session; a test context may leave it out (503). */
  imports?: ImportRegistry | undefined;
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

/**
 * Whether a browser request comes from an origin the Service trusts: the app
 * on this port, Vite in dev, or the extension. The extension has exactly one
 * origin, fixed by its manifest key (ADR-0019), so every other
 * `chrome-extension://` origin is refused like any other page.
 */
export function isAllowedOrigin(request: Request, port: number): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const isDev = process.env.ASCEND_ENV === "dev";
  const allowed = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    // Vite dev server origin (fixed port 5173 in dev mode)
    ...(isDev ? ["http://127.0.0.1:5173", "http://localhost:5173"] : []),
    EXTENSION_ORIGIN,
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

/**
 * Whether the request names this Service in its `Host` header: the loopback
 * address or `localhost`, on this port. Anything else is refused, so a page
 * served from some other hostname that resolves to 127.0.0.1 never reaches a
 * route, whatever its `Origin` says.
 */
export function isAllowedHost(request: Request, url: URL, port: number): boolean {
  const host = (request.headers.get("host") ?? url.host).toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

/**
 * Whether the request carries a standing credential: the session cookie the
 * app tab holds, or the CLI token a non-browser client presents. A one-time
 * handshake token is not one; it is only ever spent, by the handshake and by
 * the extension's socket upgrade.
 */
function hasCredential(request: Request, url: URL, auth: AuthState): boolean {
  return (
    secretMatches(parseCookie(request, "ascend_session"), auth.sessionSecret) ||
    secretMatches(request.headers.get("x-ascend-token"), auth.cliToken) ||
    secretMatches(url.searchParams.get("token"), auth.cliToken)
  );
}

/**
 * The one authorisation check, shared by every HTTP route and the WebSocket
 * upgrade (IMPLEMENTATION.md §3). Both conditions are required:
 *
 * - The `Origin`, when there is one, must be allowlisted. A browser cannot
 *   forge it, so this refuses a hostile page even if it somehow holds a
 *   credential.
 * - The caller must hold a credential. `Origin` only narrows who may call and
 *   never grants access: a client that is not a browser can send any `Origin`
 *   it likes, so an allowlisted one proves nothing by itself (issue #55).
 */
export function isAuthorized(request: Request, url: URL, auth: AuthState, port: number): boolean {
  if (request.headers.get("origin") !== null && !isAllowedOrigin(request, port)) return false;
  return hasCredential(request, url, auth);
}

function sessionCookie(auth: AuthState): string {
  return `ascend_session=${encodeURIComponent(auth.sessionSecret)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`;
}

const UNAUTHORIZED_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ascend Realms</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem;color:#222}
code{background:#eee;padding:.1em .4em;border-radius:4px}@media(prefers-color-scheme:dark){body{background:#111;color:#ddd}code{background:#222}}</style></head>
<body><h1>Ascend is running</h1>
<p>This address does not open the app on its own. To open it, run this in a terminal:</p>
<p><code>ascend open</code></p>
<p>The address changes each time Ascend starts, so use that command instead of a bookmark.</p></body></html>`;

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
): Promise<Response> {
  return sendJson(
    { code: "error", message, ...(details === undefined ? {} : { details }) },
    { status },
    request,
    port,
  );
}

/**
 * Decodes one URL path segment. A backslash is left as it is rather than
 * turned into a separator: paths are POSIX, and the vault path guard refuses
 * one outright instead of letting it be normalised into a traversal.
 */
function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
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
  // A compiled release serves the files baked into the executable; a checkout
  // serves the app's build directory. Either way `relative` was checked above.
  const embeddedApp = getEmbeddedAssets()?.app;
  const embeddedPath = embeddedApp && Object.hasOwn(embeddedApp, relative) ? embeddedApp[relative] : undefined;
  if (embeddedApp && embeddedPath === undefined) return null;
  const file = Bun.file(embeddedPath ?? filePath);
  if (!(await file.exists())) return null;
  const isDocument = relative.endsWith(".html");
  const contentType = isDocument
    ? "text/html; charset=utf-8"
    : relative.endsWith(".js")
      ? "text/javascript; charset=utf-8"
      : relative.endsWith(".css")
        ? "text/css; charset=utf-8"
        : "application/octet-stream";
  // Serving the app's own document is the handshake: the tab leaves with a
  // loopback-bound, HttpOnly, SameSite=Strict session cookie, which its
  // same-origin fetches then carry. Those fetches send no Origin header at all,
  // so without this the app could not authenticate to its own Service.
  const cookieHeader = isDocument ? { "set-cookie": sessionCookie(context.auth) } : {};
  return new Response(await file.arrayBuffer(), {
    headers: {
      "content-type": contentType,
      ...cookieHeader,
      ...corsHeaders(request, context.getPort()),
    },
  });
}

/**
 * Who may exchange a handshake for the session cookie. A presented token is
 * judged on its own: a one-time token is spent here, the CLI credential is
 * accepted, and anything else — a token already spent included — is refused
 * even from the app's origin, so replaying a used token never works. With no
 * token, only an existing session may renew itself. An allowlisted `Origin`
 * is never enough by itself, since any non-browser client can send one.
 */
function handshakeAccepted(request: Request, url: URL, auth: AuthState, port: number): boolean {
  const origin = request.headers.get("origin");
  if (origin !== null && !isAllowedOrigin(request, port)) return false;
  const presented = request.headers.get("x-ascend-token") ?? url.searchParams.get("token");
  if (presented !== null) {
    return consumeHandshakeToken(auth, presented) || secretMatches(presented, auth.cliToken);
  }
  return secretMatches(parseCookie(request, "ascend_session"), auth.sessionSecret);
}

/** Routes one HTTP request: handshake, authorisation, the API, then static files. */
export async function handleRequest(request: Request, context: RequestContext): Promise<Response> {
  const url = new URL(request.url);
  const port = context.getPort();
  // The Host check runs before everything, the preflight and the handshake
  // included, so a request addressed to another hostname gets no answer at all.
  if (!isAllowedHost(request, url, port)) return new Response("Forbidden", { status: 403 });
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: corsHeaders(request, port) });

  if (url.pathname === "/api/handshake" && request.method === "POST") {
    // A browser must come from an allowlisted origin; anything else has to
    // present a credential. Without this the handshake hands full vault access
    // to any page that can guess the port.
    if (!handshakeAccepted(request, url, context.auth, port)) {
      return sendError("Unauthorized", 401, undefined, request, port);
    }
    // The answer never carries a credential. The session travels only in the
    // HttpOnly cookie, which script cannot read; a token in the body would be
    // in reach of any script running in the page.
    return sendJson(
      { ok: true, port, vault: context.vault, environment: context.config.environment },
      { headers: { "set-cookie": sessionCookie(context.auth) } },
      request,
      port,
    );
  }

  // Opening the app from outside the browser (`ascend install`): the CLI mints
  // a one-time token and opens `/?handshake=<token>`. Spending it serves the
  // document, which sets the session cookie, so the long-lived CLI credential
  // never lands in the browser's history and a second use of the address fails.
  if (request.method === "GET" && url.pathname === "/" && request.headers.get("origin") === null) {
    const opening = url.searchParams.get("handshake");
    if (opening && consumeHandshakeToken(context.auth, opening)) {
      const document = await serveStatic(request, context);
      if (document) return document;
    }
  }

  // Minting a handshake token is for the native host, which holds the CLI
  // credential and hands the token on to the extension. A browser may not mint
  // one: it already has the cookie, and a token in a body is a token in reach
  // of page script.
  if (url.pathname === "/api/handshake/token" && request.method === "POST") {
    if (
      request.headers.get("origin") !== null ||
      !secretMatches(request.headers.get("x-ascend-token"), context.auth.cliToken)
    ) {
      return sendError("Unauthorized", 401, undefined, request, port);
    }
    return sendJson({ token: issueHandshakeToken(context.auth) }, {}, request, port);
  }

  if (!isAuthorized(request, url, context.auth, port)) {
    // A person who types or clicks the plain address meets this page, not JSON.
    // It names no port, token or vault: it only says how to get in (#180).
    if (request.method === "GET" && url.pathname === "/" && (request.headers.get("accept") ?? "").includes("text/html")) {
      return new Response(UNAUTHORIZED_PAGE, {
        status: 401,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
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
    if (url.pathname === "/api/extensions" && request.method === "GET") {
      return sendJson(
        { extensions: connectedExtensions(context.extensions, Date.now()) },
        {},
        request,
        port,
      );
    }
    // Protection Gaps are read here and over the socket from the same query.
    if (url.pathname === "/api/protection-gaps" && request.method === "GET") {
      return sendJson({ gaps: listProtectionGaps(context.database) }, {}, request, port);
    }
    if (url.pathname === "/api/status") {
      return sendJson(
        serviceStatus(context, {
          port,
          environment: context.config.environment,
          startedAt: context.startedAt,
          git: context.git?.status,
        }),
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
      const pins = writePins(
        context.database,
        Array.isArray(body.pins) ? body.pins.filter((pin): pin is string => typeof pin === "string") : [],
      );
      return sendJson({ pins }, {}, request, port);
    }
    // The Realm and note the user was in, so a reload lands back there.
    // An image a note embeds, found the way Obsidian finds it. Only image
    // types are served. An SVG may carry script, so it is sandboxed: it
    // still draws in an <img>, but opened on its own it runs nothing.
    if (url.pathname === "/api/file" && request.method === "GET") {
      const image = await readVaultImage(
        context.vault,
        url.searchParams.get("ref"),
        url.searchParams.get("from") ?? undefined,
      );
      return new Response(new Blob([image.bytes as Uint8Array<ArrayBuffer>]), {
        headers: {
          "content-type": image.type,
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          ...corsHeaders(request, port),
        },
      });
    }
    // A pasted, dropped or picked image, already re-encoded to WebP by the app.
    if (url.pathname === "/api/attachments" && request.method === "POST") {
      const bytes = new Uint8Array(await request.arrayBuffer());
      return sendJson(
        await saveAttachment(context, url.searchParams.get("realm"), bytes),
        {},
        request,
        port,
      );
    }
    // An Anki export (.apkg or CSV) as multipart: `file`, `realm`, and for a
    // CSV an optional `deck`. The size is checked before the body is read.
    if (url.pathname === "/api/import/anki" && request.method === "POST") {
      const declared = Number(request.headers.get("content-length") ?? 0);
      if (declared > MAX_ARCHIVE_BYTES + 1024 * 1024) {
        throw new OperationError("invalid_import", "That file is larger than 128 MB.", 413);
      }
      const form = await request.formData().catch(() => undefined);
      const file = form?.get("file");
      if (!form || !(file instanceof File)) {
        throw new OperationError("invalid_import", "Send the export as a multipart upload in a `file` field.");
      }
      const deck = form.get("deck");
      return sendJson(
        await importAnki(context, {
          realm: form.get("realm"),
          filename: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
          ...(typeof deck === "string" && deck.trim() ? { deck } : {}),
        }),
        {},
        request,
        port,
      );
    }
    // Cards as an Anki `.apkg` or CSV: `scope` is realm, folder or note, and
    // `path` names it. A download; nothing is written into the vault.
    if (url.pathname === "/api/export/anki" && request.method === "GET") {
      const exported = await exportAnki(context, {
        scope: url.searchParams.get("scope"),
        path: url.searchParams.get("path"),
        format: url.searchParams.get("format"),
      });
      return new Response(new Blob([exported.bytes as Uint8Array<ArrayBuffer>]), {
        headers: {
          "content-type": exported.contentType,
          "content-disposition": `attachment; filename="${exported.filename}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "x-ascend-notes": String(exported.notes),
          "x-ascend-cards": String(exported.cards),
          "x-ascend-media": String(exported.media),
          ...corsHeaders(request, port),
        },
      });
    }
    if (url.pathname === "/api/view-state" && request.method === "GET") {
      return sendJson(readViewState(context.database), {}, request, port);
    }
    if (url.pathname === "/api/view-state" && request.method === "PUT") {
      const before = readViewState(context.database).realm;
      const saved = writeViewState(context.database, await readBody<unknown>(request));
      // An open side panel re-tints from this, so it is told only when the
      // Realm in front changed, not on every note or tab the app saves.
      if (saved.realm !== before) context.publish?.(PANEL_CONTEXT_EVENT, panelContext(context.database));
      return sendJson(saved, {}, request, port);
    }
    if (url.pathname === "/api/logs.tail") {
      const lines = url.searchParams.get("lines");
      return sendJson(
        await tailLogs(context.logger, lines === null ? undefined : Number(lines)),
        {},
        request,
        port,
      );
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
      context.onRescan?.();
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
      const isMove = url.pathname === "/api/move";
      const parsed = (isMove ? moveSchema : copySchema).safeParse(await readBody(request));
      if (!parsed.success) {
        return sendError(
          "A source and a destination folder are required",
          400,
          parsed.error.flatten().fieldErrors,
          request,
          port,
        );
      }
      const relocateEntry = isMove ? moveEntry : copyEntry;
      const result = await relocateEntry(context.vault, parsed.data.source, parsed.data.destination);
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

    // A note's tags are a mutation of their own, not a whole-note save: the
    // editor never holds the frontmatter, and the Service is the only thing
    // that writes it, through frontmatter.ts.
    const tagsMatch = url.pathname.match(/^\/api\/notes\/([^/]+)\/tags$/);
    if (tagsMatch && request.method === "PUT") {
      const body = await readBody<{ tags?: unknown; baseVersion?: unknown }>(request);
      return sendJson(
        await setNoteTags(context, decodePath(tagsMatch[1]!), body.tags, body.baseVersion),
        {},
        request,
        port,
      );
    }

    const noteMatch = url.pathname.match(/^\/api\/notes\/([^/]+)$/);
    if (noteMatch) {
      const notePath = decodePath(noteMatch[1]!);
      if (request.method === "GET")
        return sendJson(await readNote(context.vault, notePath), {}, request, port);
      if (request.method === "PUT") {
        // `baseVersion` is the version the client loaded. A save without one
        // is unconditional, which only the Service's own writers should rely on.
        const { content, baseVersion } = await readBody<{ content: string; baseVersion?: string }>(
          request,
        );
        return sendJson(
          await saveNoteAndIndex(context, notePath, content, baseVersion),
          {},
          request,
          port,
        );
      }
      if (request.method === "DELETE") {
        const trashed = await trash.moveToTrash(
          { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
          notePath,
          "note",
        );
        // The index is keyed by the canonical path the guard resolved, not by
        // however the request happened to spell it.
        forgetNote(context.database, trashed.originalPath);
        return sendJson({ ok: true }, {}, request, port);
      }
    }
    // Settings: renaming a Realm moves its folder; deleting one sends it to
    // Ascend's trash, from where it can be restored.
    if (url.pathname === "/api/realm/rename" && request.method === "POST") {
      const body = await readBody<{ realm?: unknown; name?: unknown }>(request);
      return sendJson(await renameRealm(context, body.realm, body.name), {}, request, port);
    }
    if (url.pathname === "/api/realm/delete" && request.method === "POST") {
      const body = await readBody<{ realm?: unknown }>(request);
      return sendJson(
        await deleteRealm(context, body.realm),
        {},
        request,
        port,
      );
    }
    // The theme picker: a Realm's background and accent.
    if (url.pathname === "/api/realm/view" && request.method === "PUT") {
      const body = await readBody<{ realm?: unknown; view?: unknown }>(request);
      return sendJson(await setRealmViewAndIndex(context, body.realm, body.view), {}, request, port);
    }
    // The Layout editor: a Realm's widget list, written as one `widgets:` block.
    if (url.pathname === "/api/realm/widgets" && request.method === "PUT") {
      const body = await readBody<{ realm?: unknown; widgets?: unknown }>(request);
      try {
        return sendJson(await setRealmWidgetsAndIndex(context, body.realm, body.widgets), {}, request, port);
      } catch (error) {
        if (error instanceof OperationError) throw error;
        // The filesystem failed. Its message names absolute paths and reads
        // as `EPERM: operation not permitted, rename …`; the user gets the
        // cause in words, the log gets the detail.
        const relative = typeof body.realm === "string" ? `${body.realm}/.realm.md` : ".realm.md";
        await context.logger.log?.("error", `Layout write failed: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
        return sendError(fileFailureMessage(error, relative), 500, undefined, request, port);
      }
    }
    // The Layout editor's source picker: every folder in a Realm, empty ones too.
    if (url.pathname === "/api/realm/folders" && request.method === "GET") {
      const realm = url.searchParams.get("realm") ?? "";
      if (!realm) return sendError("A realm is required", 400, undefined, request, port);
      try {
        return sendJson({ folders: await listRealmFolders(context.vault, realm) }, {}, request, port);
      } catch (error) {
        if (error instanceof LayoutRefusal) return sendError(error.message, 400, undefined, request, port);
        // Anything else is the filesystem failing mid-walk; its message can
        // hold absolute paths, so it goes to the log, not the response.
        await context.logger.log?.("error", `Listing Realm folders failed: ${error instanceof Error ? error.message : String(error)}`).catch(() => undefined);
        return sendError("Could not list the Realm's folders", 500, undefined, request, port);
      }
    }
    // Copying a folder from elsewhere on the computer into a new Realm (#113).
    // It reads outside the vault, so it is for the app tab and the CLI only:
    // the extension's origin is refused even with a credential.
    if (url.pathname === "/api/realm/import" || url.pathname.startsWith("/api/realm/import/")) {
      if (request.headers.get("origin") === EXTENSION_ORIGIN) {
        return sendError("Unauthorized", 401, undefined, request, port);
      }
      const registry = context.imports;
      if (!registry) return sendError("Importing is not available", 503, undefined, request, port);
      const importContext = {
        vault: context.vault,
        database: context.database,
        onChange: context.onChange,
        cacheDirectory: context.cacheDirectory,
        git: context.git,
      };
      const rest = url.pathname.slice("/api/realm/import".length);
      if (rest === "/scan" && request.method === "POST") {
        const body = await readBody<{ path?: unknown; name?: unknown }>(request);
        return sendJson(await scanImportSource(importContext, body.path, body.name), {}, request, port);
      }
      if (rest === "" && request.method === "POST") {
        const body = await readBody<{ path?: unknown; name?: unknown; purpose?: unknown }>(request);
        const started = await startRealmImport(importContext, registry, {
          source: body.path,
          name: body.name,
          purpose: body.purpose,
        });
        return sendJson(started, { status: 202 }, request, port);
      }
      const id = rest.startsWith("/") ? decodePath(rest.slice(1)) : "";
      if (id && request.method === "GET") return sendJson(importProgress(registry, id), {}, request, port);
      if (id && request.method === "DELETE") return sendJson(await cancelImport(registry, id), {}, request, port);
    }
    if (url.pathname === "/api/realm" && request.method === "POST") {
      const body = await readBody<{ name: string; purpose?: string }>(request);
      return sendJson(
        await createRealmAndIndex(context, body.name, body.purpose ?? ""),
        {},
        request,
        port,
      );
    }
    if (url.pathname === "/api/notes" && request.method === "POST") {
      const body = await readBody<{
        path?: string;
        title?: string;
        content: string;
        realm?: string;
        private?: boolean;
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
      // Creating is not saving. The app refuses a taken name, but the Service
      // is the one writer, so it refuses too rather than overwrite a note.
      // The check and the write share one lock, so two creates cannot both
      // pass the check and the second overwrite the first.
      const target = (await resolveVaultNote(context.vault, notePath)).absolute;
      // A private note is listed in `.gitignore` before it exists, so no
      // commit can land between the file appearing and the line. The
      // frontmatter is safe to touch because the note is new.
      const marked = body.private === true ? await addPrivate(context.vault, notePath, context.git) : undefined;
      const content = marked ? replaceFrontmatterEntry(body.content ?? "", "steward", "never") : body.content;
      const created = await withFileLock(target, async () =>
        (await Bun.file(target).exists())
          ? undefined
          : saveNote(context.vault, notePath, content),
      );
      if (!created) {
        // The name was taken: the entry is dropped if this request added it.
        if (marked?.added) await removePrivate(context.vault, notePath);
        return sendError(
          `A note already exists at ${notePath}. Choose another name.`,
          409,
          undefined,
          request,
          port,
        );
      }
      await reindexNote(context.database, context.vault, created.path);
      return sendJson(created, {}, request, port);
    }
    // Private paths: listed in the vault's `.gitignore`, never committed.
    if (url.pathname === "/api/private" && request.method === "GET") {
      return sendJson({ paths: await listPrivate(context.vault) }, {}, request, port);
    }
    if (url.pathname === "/api/private" && request.method === "POST") {
      const body = await readBody<{ path?: unknown }>(request);
      if (typeof body.path !== "string") return sendError("A path is required", 400, undefined, request, port);
      return sendJson(await addPrivate(context.vault, body.path, context.git), {}, request, port);
    }
    if (url.pathname === "/api/private/remove" && request.method === "POST") {
      const body = await readBody<{ path?: unknown }>(request);
      if (typeof body.path !== "string") return sendError("A path is required", 400, undefined, request, port);
      return sendJson({ removed: await removePrivate(context.vault, body.path) }, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "GET") {
      return sendJson(
        { tasks: queryTasks(context.database, realmForRequest(url, "Core")) },
        {},
        request,
        port,
      );
    }
    /**
     * The Cards in one Realm (ADR-0034), optionally narrowed by `source` to a
     * folder (recursive, with or without its trailing `/`) or one note. A
     * source outside the Realm, or naming no note or folder in the index, is
     * refused rather than answered with nothing, so a mistyped widget `source`
     * shows up as an error instead of a deck that is quietly empty.
     */
    if (
      (url.pathname === "/api/cards" || url.pathname === "/api/cards/queue" || url.pathname === "/api/cards/stats") &&
      request.method === "GET"
    ) {
      const realm = url.searchParams.get("realm")?.trim().replace(/\/+$/, "");
      if (!realm) return sendError("A realm is required", 400, undefined, request, port);
      const requested = url.searchParams.get("source")?.trim() || undefined;
      // The same check a Layout save makes, so a saved source is never refused here.
      let source: string | undefined;
      try {
        source = requested === undefined ? undefined : await resolveRealmSource(context.vault, realm, requested);
      } catch (error) {
        return sendError(error instanceof Error ? error.message : "Invalid source", 400, undefined, request, port);
      }
      const query = { realm, ...(source ? { source } : {}) };
      // Each Card carries its schedule; the queue is today's learning, due
      // and new Cards in the order a session takes them (ADR-0034).
      return sendJson(
        url.pathname === "/api/cards"
          ? { cards: queryScheduledCards(context.database, query, Date.now()) }
          : url.pathname === "/api/cards/stats"
            ? queryCardStats(context.database, query, Date.now())
            : queryCardQueue(context.database, query, Date.now()),
        {},
        request,
        port,
      );
    }
    // A review: stamps the Card's block id if it has none, appends to the
    // Review Log and advances the Card's schedule.
    if (url.pathname === "/api/cards/review" && request.method === "POST") {
      return sendJson(await reviewCard(context, await readBody<unknown>(request)), {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "POST") {
      const body = await readBody<{ path?: string; text: string; heading?: string }>(request);
      const task = await createTaskInRealm(context, {
        realm: realmForRequest(url, "Core"),
        text: body.text,
        ...(body.path === undefined ? {} : { path: body.path }),
        ...(body.heading === undefined ? {} : { heading: body.heading }),
      });
      return sendJson(task, {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "PATCH") {
      const body = await readBody<{
        path: string;
        line?: number;
        blockId?: string;
        done?: boolean;
      }>(request);
      return sendJson(await completeTaskAndIndex(context, body), {}, request, port);
    }
    if (url.pathname === "/api/tasks" && request.method === "DELETE") {
      const body = await readBody<{ path: string; line?: number; blockId?: string }>(request);
      return sendJson(await removeTaskAndIndex(context, body), {}, request, port);
    }
    // The calendar's drag: the same command as the socket's `task.plan`.
    if (url.pathname === "/api/tasks/plan" && request.method === "POST") {
      const body = await readBody<{
        path: string;
        line?: number;
        blockId?: string;
        date: string;
        baseVersion?: string;
      }>(request);
      return sendJson(await planTaskAndIndex(context, body), {}, request, port);
    }
    // The recurrence picker: the same command as the socket's `task.repeat.set`.
    // `rule`, `date` and `until` are tokens or ISO dates; `null` removes one and
    // a key left out keeps it.
    if (url.pathname === "/api/tasks/repeat" && request.method === "POST") {
      const body = await readBody<{
        path: string;
        line?: number;
        blockId?: string;
        rule?: string | null;
        date?: string | null;
        until?: string | null;
        baseVersion?: string;
      }>(request);
      return sendJson(await repeatTaskAndIndex(context, body), {}, request, port);
    }
    // The timetable: `POST /api/schedule/block.add` runs the socket's
    // `schedule.block.add`, and so on; `GET /api/schedule` is `schedule.read`.
    if (url.pathname === "/api/schedule" || url.pathname.startsWith("/api/schedule/")) {
      const action = url.pathname === "/api/schedule" ? "read" : url.pathname.slice("/api/schedule/".length);
      const type = `schedule.${action}`;
      const isRead = action === "read";
      if (isScheduleCommand(type) && request.method === (isRead ? "GET" : "POST")) {
        const body = isRead ? {} : await readBody<unknown>(request);
        const payload =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : {};
        return sendJson(await runScheduleCommand(context, type, payload), {}, request, port);
      }
    }
    if (url.pathname === "/api/daily" && request.method === "GET") {
      const date = url.searchParams.get("date") ?? localDateString();
      const dailyPath = await createDailyNote(context.vault, date);
      const dailyNote = await readNote(context.vault, dailyPath);
      return sendJson(dailyNote, {}, request, port);
    }
    // The calendar's range: the same answer as the socket's `calendar.range`.
    // `?from=&to=&scope=realm|all`; a bad date or a range over 62 days is a 400.
    if (url.pathname === "/api/calendar" && request.method === "GET") {
      const query = parseCalendarQuery({
        from: url.searchParams.get("from") ?? undefined,
        to: url.searchParams.get("to") ?? undefined,
        ...(url.searchParams.has("scope") ? { scope: url.searchParams.get("scope") } : {}),
      });
      return sendJson(await queryCalendarRange(context, query), {}, request, port);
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
      // "Yesterday" is the last day there is a Daily Note for, not the
      // calendar's: Monday reviews Friday when the weekend went unopened.
      const date =
        url.searchParams.get("date") ?? queryPreviousDailyDate(context.database, localDateString());
      const tasks = date ? queryDailyTasks(context.database, date) : [];
      return sendJson({ date, tasks }, {}, request, port);
    }
    if (url.pathname === "/api/daily/commit" && request.method === "POST") {
      const body = await readBody<{ path: string; line?: number; blockId?: string; date?: string }>(
        request,
      );
      return sendJson(await commitTaskToDaily(context, body), {}, request, port);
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
      return sendJson(
        await createProjectAndIndex(context, body.realm ?? "Core", body.name),
        {},
        request,
        port,
      );
    }
    if (url.pathname === "/api/search")
      return sendJson(
        { results: searchIndexedNotes(context.database, url.searchParams.get("q") ?? "") },
        {},
        request,
        port,
      );
    // Git routes
    if (url.pathname === "/api/git/settings" && (request.method === "GET" || request.method === "PUT")) {
      const schedule = context.commitSchedule;
      if (!schedule) {
        return sendJson({ ok: false, message: "Git is not available" }, { status: 503 }, request, port);
      }
      const change = request.method === "PUT" ? await readBody<Record<string, unknown>>(request) : undefined;
      return sendJson(runGitSettings(schedule, change), {}, request, port);
    }
    if (url.pathname === "/api/git" || url.pathname.startsWith("/api/git/")) {
      const gitContext = context.git;
      if (!gitContext) {
        return sendJson({ ok: false, message: "Git is not available" }, { status: 503 }, request, port);
      }
      if (url.pathname === "/api/git" && request.method === "GET") {
        // `?probe=1` is what the app sends when Settings opens, so a git
        // installed since the Service started is noticed without a restart.
        if (url.searchParams.get("probe") === "1") await git.detectGit(gitContext);
        return sendJson(await git.gitStatus(gitContext), {}, request, port);
      }
      if (url.pathname === "/api/git/init" && request.method === "POST") {
        const result = await git.gitInit(gitContext);
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
      if (url.pathname === "/api/git/enable" && request.method === "POST") {
        const result = await git.gitEnable(gitContext);
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
      if (url.pathname === "/api/git/decline" && request.method === "POST") {
        return sendJson(git.gitDecline(gitContext), {}, request, port);
      }
      if (url.pathname === "/api/git/commit" && request.method === "POST") {
        const { message } = await readBody<{ message?: string }>(request);
        const result = await git.gitCommitAll(gitContext, message || git.buildCommitMessage(0));
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
      if (url.pathname === "/api/git/sync" && request.method === "POST") {
        const result = await git.gitSync(gitContext);
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
      if (url.pathname === "/api/git/resume" && request.method === "POST") {
        return sendJson(git.gitResume(gitContext), {}, request, port);
      }
      // ADR-0039: the halted notes with a preview of each side, then the user's
      // choice for every one of them.
      if (url.pathname === "/api/git/conflicts" && request.method === "GET") {
        const result = await gitConflicts.listConflicts(gitContext);
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
      if (url.pathname === "/api/git/resolve" && request.method === "POST") {
        const body = await readBody<{ choices?: unknown }>(request);
        const choices = body.choices;
        if (typeof choices !== "object" || choices === null || Array.isArray(choices)) {
          return sendError("A choice for each conflicted note is required", 400, undefined, request, port);
        }
        const result = await gitConflicts.resolveConflicts(gitContext, choices as Record<string, unknown>);
        return sendJson(result, { status: result.ok ? 200 : 400 }, request, port);
      }
    }

    // Trash routes
    if (url.pathname === "/api/trash" && request.method === "GET") {
      return sendJson(await trash.listTrash({ vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database }), {}, request, port);
    }
    if (url.pathname === "/api/trash/restore" && request.method === "POST") {
      const parsed = trashRestoreSchema.safeParse(await readBody(request));
      if (!parsed.success) {
        return sendError("A trash entry id is required", 400, parsed.error.flatten().fieldErrors, request, port);
      }
      const { id } = parsed.data;
      return sendJson(await trash.restoreFromTrash({ vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database }, id), {}, request, port);
    }
    if (url.pathname === "/api/trash/purge" && request.method === "POST") {
      const result = await trash.purgeExpired(
        { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
        { retentionDays: context.config.trashRetentionDays ?? 15 },
      );
      return sendJson(result, {}, request, port);
    }
    // Settings → Trash → Empty: everything goes on to the OS trash now rather
    // than after the retention period. It is still recoverable from there.
    if (url.pathname === "/api/trash/empty" && request.method === "POST") {
      const result = await trash.purgeExpired(
        { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
        { retentionDays: 0, now: new Date(Date.now() + 1000) },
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
      // A rename moves a path and rewrites links in other notes, so the index
      // is rebuilt like a move's; otherwise search and the pool keep the old path.
      await rebuildIndex(context.database, context.vault);
      return sendJson(result, { status: result.rewritten !== undefined ? 200 : 400 }, request, port);
    }


    // The Dungeon: GET reads the state and Presets, POST /api/dungeon/<action>
    // runs the same command the socket's `dungeon.<action>` does.
    if (url.pathname === "/api/dungeon" || url.pathname.startsWith("/api/dungeon/")) {
      const action = url.pathname === "/api/dungeon" ? "state" : url.pathname.slice("/api/dungeon/".length);
      const type = `dungeon.${action}`;
      const isRead = action === "state";
      if (isDungeonCommand(type) && request.method === (isRead ? "GET" : "POST")) {
        const body = isRead ? {} : await readBody<unknown>(request);
        const payload =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : {};
        const dungeon = {
          vault: context.vault,
          database: context.database,
          onChange: context.onChange,
          publish: context.publish,
        };
        return sendJson(await runDungeonCommand(dungeon, type, payload), {}, request, port);
      }
    }

    // Presets: GET lists them, POST /api/presets/<action> runs the same
    // command the socket's `preset.<action>` does, writing Core/Presets.md.
    if (url.pathname === "/api/presets" || url.pathname.startsWith("/api/presets/")) {
      const action = url.pathname === "/api/presets" ? "list" : url.pathname.slice("/api/presets/".length);
      const type = `preset.${action}`;
      const isRead = action === "list";
      if (isPresetCommand(type) && request.method === (isRead ? "GET" : "POST")) {
        const body = isRead ? {} : await readBody<unknown>(request);
        const payload =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : {};
        return sendJson(await runPresetCommand(context, type, payload), {}, request, port);
      }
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
    if (error instanceof OperationError) {
      return sendJson(
        {
          ok: false,
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        { status: error.status },
        request,
        port,
      );
    }
    // The one place the route layer shapes an unexpected error. The message
    // reaches the client because refusals such as "A Realm is not moved from
    // the explorer." are plain Errors the user needs to read. The stack never
    // does (it names source files and absolute paths, and the old guard only
    // stripped it in production, from a string it could not recognise as an
    // Error); it goes to the Service log instead.
    const message = error instanceof Error ? error.message : "Unknown error";
    const failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    await context.logger
      .log?.("error", `${request.method} ${new URL(request.url).pathname} failed: ${failure}`)
      .catch(() => undefined);
    return sendError(message, 400, undefined, request, port);
  }

  const staticResponse = await serveStatic(request, context);
  if (staticResponse) return staticResponse;
  return sendError("Not found", 404, undefined, request, port);
}

export function appDistDirectory(): string {
  return path.resolve(import.meta.dirname, "../../app/dist");
}
