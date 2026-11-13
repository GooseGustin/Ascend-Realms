import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Environment, ServiceConfig, ServiceInfo } from "@ascend/shared";
import { handleRequest } from "./api.js";
import {
  ensureDirectory,
  getCacheDirectory,
  getConfigDir,
  getDatabasePath,
  getEnvironment,
  readConfig,
} from "./config.js";
import { ServiceDatabase } from "./database.js";
import { ServiceLogger } from "./logger.js";
import { acquireLock, clearLock, writeLock } from "./lock.js";
import { migrateDatabase } from "./migrate.js";
import { rebuildIndex, scanVault } from "./indexer.js";
import { bootstrapVault, ensureVaultIdentity } from "./vault.js";
import * as git from "./git.js";
import * as trash from "./trash.js";
import { isAllowedOrigin } from "./api.js";


export interface RunningService {
  server: Bun.Server<undefined>;
  config: ServiceConfig;
  configDir: string;
  vault: string;
  cacheDirectory: string;
  logger: ServiceLogger;
  token: string;
  startedAt: number;
  stop: () => Promise<void>;
}

export interface StartServiceOptions {
  configDir?: string;
  environment?: Environment;
  autoCommitInterval?: number;
  vault?: string;
  bootstrap?: boolean;
}

export async function startService(options: StartServiceOptions = {}): Promise<RunningService> {
  const environment = options.environment ?? getEnvironment();
  const configDir = options.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = (options.vault ?? config.vault) ? path.resolve(options.vault ?? config.vault) : "";
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  if (options.bootstrap !== false) await bootstrapVault(vault);

  const cacheDirectory = getCacheDirectory(vault, environment);
  const databasePath = getDatabasePath(vault, environment);
  await ensureDirectory(cacheDirectory);
  const token = randomUUID();
  const startedAt = Date.now();
  const initialInfo: ServiceInfo = {
    port: 0,
    token,
    vault,
    environment,
    pid: process.pid,
    startedAt: new Date(startedAt).toISOString(),
  };
  await acquireLock(configDir, initialInfo);

  const logger = new ServiceLogger(configDir);
  const database = new ServiceDatabase(databasePath);
  const schemaChanged = await migrateDatabase(
    database.database,
    path.resolve(import.meta.dirname, "db", "schema"),
  );
  await logger.log("info", `Starting Ascend Service for ${vault}`);

  // One-time, git-visible: every Note gains an `id:` in frontmatter. Guarded by
  // a meta flag because it rewrites files, and it must happen before indexing so
  // the ids land in the index on the first pass.
  const identityDone = (
    database.database.query("SELECT value FROM meta WHERE key = 'note_identity'").get() as {
      value?: string;
    } | null
  )?.value;
  if (identityDone !== "1") {
    const rewritten = await ensureVaultIdentity(vault);
    database.database.run("INSERT OR REPLACE INTO meta(key, value) VALUES ('note_identity', '1')");
    if (rewritten.length) await logger.log("info", `Added an id to ${rewritten.length} notes`);
  }

  // The index is a cache, so a schema change just throws it away and rebuilds.
  // Otherwise a scan catches whatever changed while the Service was not running.
  const indexed = schemaChanged
    ? await rebuildIndex(database.database, vault)
    : await scanVault(database.database, vault);
  await logger.log("info", `Indexed ${indexed.notes} notes and ${indexed.tasks} tasks`);

  // CLAUDE.md: there are no filesystem change notifications. The app rescans on
  // tab focus; this covers a long-open tab and anything a plugin writes.
  const poll = setInterval(() => {
    void scanVault(database.database, vault).catch((error: unknown) =>
      logger.log(
        "warn",
        `Vault scan failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
  }, 30_000);

  const AUTO_COMMIT_INTERVAL_MS = options.autoCommitInterval ?? 15 * 60 * 1000;
  let commitInProgress = false;
  const autoCommit = async () => {
    if (commitInProgress) return;
    commitInProgress = true;
    try {
      const status = git.gitStatus(vault, database.database);
      if (status.dirty > 0) {
        await git.gitCommitAll(vault, database.database, git.buildCommitMessage(status.dirty));
        await git.gitSync(vault, database.database);
      }
    } catch (error) {
      logger.log("warn", `Auto-commit failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      commitInProgress = false;
    }
  };
  const commitTimer = setInterval(() => {
    void autoCommit();
  }, AUTO_COMMIT_INTERVAL_MS);

  // Trash purge: run at startup and every 6 hours
  const TRASH_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const runTrashPurge = async () => {
    try {
      const result = await trash.purgeExpired(
        { vault, cacheDirectory, database: database.database },
        { retentionDays: config.trashRetentionDays ?? 15 },
      );
      if (result.purged > 0 || result.failed > 0) {
        await logger.log("info", `Trash purge: ${result.purged} purged, ${result.failed} failed`);
      }
    } catch (error) {
      await logger.log("warn", `Trash purge failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await runTrashPurge(); // Run at startup
  const purgeTimer = setInterval(() => {
    void runTrashPurge();
  }, TRASH_PURGE_INTERVAL_MS);

  let server: Bun.Server<undefined> | undefined;
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    clearInterval(poll);
    clearInterval(commitTimer);
    clearInterval(purgeTimer);

    // Commit on quit
    await autoCommit();

    if (server) await server.stop(false);
    database.close();
    await clearLock(configDir, process.pid);
    await logger.log("info", "Ascend Service stopped");
  };

  // SEC-011: CSP header for all responses
  const CSP_HEADER = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

  const withCspHeaders = (response: Response): Response => {
    const headers = new Headers(response.headers);
    headers.set("content-security-policy", CSP_HEADER);
    headers.set("x-content-type-options", "nosniff");
    headers.set("x-frame-options", "DENY");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };

  // SEC-012: Bind to loopback only - local-first architecture, no external exposure.
  // The Service is designed to run on the user's machine only. To expose remotely,
  // use a reverse proxy (e.g., Tailscale, ngrok, or SSH tunnel) in front.
  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) =>
        withCspHeaders(
          await handleRequest(request, {
            config: { ...config, vault },
            configDir,
            vault,
            cacheDirectory,
            database: database.database,
            logger,
            token,
            startedAt,
            appDistDirectory: path.resolve(import.meta.dirname, "../../app/dist"),
            getPort: () => server?.port ?? 0,
            stop,
          }),
        ),
      websocket: {
        // @ts-expect-error Bun's WebSocketHandler type doesn't include upgrade but runtime supports it
        upgrade(req) {
          const origin = req.headers.get("origin");
          const port = server?.port ?? 0;
          if (!origin || !isAllowedOrigin(req as unknown as Request, port)) return false;
          return true;
        },
        open(ws) {
          ws.send(
            JSON.stringify({
              v: 1,
              id: "",
              kind: "event",
              type: "hello",
              payload: { vault: config.vault, environment, port: server?.port ?? 0 },
            }),
          );
        },
        message(ws, rawMessage) {
          let envelope: Record<string, unknown>;
          try {
            envelope = JSON.parse(String(rawMessage)) as Record<string, unknown>;
          } catch {
            ws.send(
              JSON.stringify({
                v: 1,
                id: "",
                kind: "error",
                type: "invalid_json",
                payload: { code: "invalid_json", message: "Message must be valid JSON" },
              }),
            );
            return;
          }
          if (envelope.type === "hello") {
            ws.send(
              JSON.stringify({
                v: 1,
                id: typeof envelope.id === "string" ? envelope.id : "",
                kind: "response",
                type: "hello",
                payload: { vault: config.vault, environment, port: server?.port ?? 0 },
              }),
            );
            return;
          }
          ws.send(
            JSON.stringify({
              v: 1,
              id: typeof envelope.id === "string" ? envelope.id : "",
              kind: "response",
              type: typeof envelope.type === "string" ? envelope.type : "unknown",
              payload: { ok: true },
            }),
          );
        },
      },
    });
  } catch (error) {
    clearInterval(poll);
    database.close();
    await clearLock(configDir, process.pid);
    throw error;
  }

  const runningInfo: ServiceInfo = { ...initialInfo, port: server?.port ?? 0 };
  await writeLock(configDir, runningInfo);
  await logger.log("info", `Ascend Service listening on http://127.0.0.1:${server.port}`);
  if (environment === "development") console.log(`ASCEND_DEV_PORT=${server.port}`);

  return {
    server,
    config: { ...config, vault },
    configDir,
    vault,
    cacheDirectory,
    logger,
    token,
    startedAt,
    stop,
  };
}
