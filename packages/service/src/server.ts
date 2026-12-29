import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Environment, ServiceConfig, ServiceInfo } from "@ascend/shared";
import { localDateString, syncHaltedNotice } from "@ascend/shared";
import { handleRequest, type RequestContext } from "./api.js";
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
import { getEmbeddedAssets } from "./embedded.js";
import { applySchema, migrateDatabase } from "./migrate.js";
import { rebuildIndex, scanVault } from "./indexer.js";
import { sweepReviewed } from "./inbox.js";
import { bootstrapVault, ensureVaultIdentity } from "./vault.js";
import { commitRepeatMigration, migrateRepeatRules } from "./migrate-repeat-rules.js";
import * as git from "./git.js";
import { type CommitSchedule, createCommitSchedule } from "./commit-schedule.js";
import { createReminderSchedule, recomputeReminders, stopReminders } from "./reminders.js";
import { connectionClosed, createNoticeDispatcher, raiseNotice, stopNotices } from "./notices.js";
import * as trash from "./trash.js";
import { createAuthState } from "./auth.js";
import { createImportRegistry, sweepImportLeftovers } from "./realm-import.js";
import { type DungeonContext, recordHeartbeat, recoverDungeon, tickDungeon } from "./dungeon.js";
import { describeGitState, serviceState } from "./operations.js";
import {
  authorizeUpgrade,
  connectedExtensions,
  createExtensionRegistry,
  forgetConnection,
  type SocketConnection,
} from "./extensions.js";
import {
  createDedupCache,
  createEventLog,
  EVENTS,
  handleMessage,
  type Observation,
  type ProtocolContext,
  publishEvent,
  publishObservation,
  watchForNotices,
} from "./protocol.js";
import {
  checkProtectionGaps,
  createProtectionGapMonitor,
  recoverProtectionGaps,
  stopWatchingProtectionGaps,
} from "./protection-gaps.js";

/** The topic every socket subscribes to for pushed events. */
const EVENTS_TOPIC = "events";

/** The one path that upgrades to the WebSocket. Under /api so the dev proxy can carry it. */
export const SOCKET_PATH = "/api/ws";


/** A started Service: its server, where it keeps things, and how to stop it. */
export interface RunningService {
  server: Bun.Server<SocketConnection>;
  config: ServiceConfig;
  configDir: string;
  vault: string;
  cacheDirectory: string;
  logger: ServiceLogger;
  /** The CLI credential, also in `service.token`; never the session cookie. */
  token: string;
  startedAt: number;
  stop: () => Promise<void>;
}

/** Overrides for tests and the CLI; everything else comes from the config file. */
export interface StartServiceOptions {
  configDir?: string;
  environment?: Environment;
  /** Test override: the period of the 15-minute auto-commit choice, in milliseconds. */
  autoCommitInterval?: number;
  /** Test override: how long "on every save" waits after the last write, in milliseconds. */
  autoCommitDebounce?: number;
  /** Test override: how often a clean vault pulls from its remote, in milliseconds. */
  autoPullInterval?: number;
  vault?: string;
  bootstrap?: boolean;
  /**
   * Called once a stop has finished. The command line passes a function that
   * ends the process, because a Service stopped over HTTP otherwise left its
   * process alive with nothing to do (#170).
   */
  onStopped?: () => void;
}

/**
 * Starts the Service: bootstraps and indexes the vault, takes the lock, serves
 * HTTP and the WebSocket on a random loopback port, and runs the rescan poll.
 */
export async function startService(options: StartServiceOptions = {}): Promise<RunningService> {
  const environment = options.environment ?? getEnvironment();
  const configDir = options.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = (options.vault ?? config.vault) ? path.resolve(options.vault ?? config.vault) : "";
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");

  const cacheDirectory = getCacheDirectory(vault, environment);
  const databasePath = getDatabasePath(vault, environment);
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
  // The lock comes before anything touches the vault. Bootstrap moves and
  // writes files, so a second start that bootstrapped first changed the vault
  // under the running Service and only then found it could not start.
  await acquireLock(configDir, initialInfo);
  try {
    if (options.bootstrap !== false) await bootstrapVault(vault, environment);
    await ensureDirectory(cacheDirectory);
  } catch (error) {
    await clearLock(configDir, process.pid);
    throw error;
  }

  const logger = new ServiceLogger(configDir);
  const database = new ServiceDatabase(databasePath);
  const embeddedSchema = getEmbeddedAssets()?.schema;
  const schemaChanged = embeddedSchema
    ? applySchema(
        database.database,
        Object.entries(embeddedSchema).map(([name, sql]) => ({ name, sql })),
      )
    : await migrateDatabase(database.database, path.resolve(import.meta.dirname, "db", "schema"));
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

  // One-time, git-visible: old `#daily`/`#weekly` tags become `@` rules (spec
  // #145). Before indexing, so the index reads the new grammar on its first
  // pass. The commit waits for the git context below.
  const repeatRewrites = await migrateRepeatRules(vault, database.database);
  if (repeatRewrites.length) await logger.log("info", `Migrated repeat rules in ${repeatRewrites.length} notes`);

  // A kept item whose 24 hours ran out while the Service was down should not
  // survive into the first index, so the sweep runs before it.
  const inboxContext = { vault, cacheDirectory, database: database.database };
  try {
    await sweepReviewed(inboxContext);
  } catch (error) {
    await logger.log("warn", `Inbox sweep failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // The index is a cache, so a schema change just throws it away and rebuilds.
  // Otherwise a scan catches whatever changed while the Service was not running.
  const indexed = schemaChanged
    ? await rebuildIndex(database.database, vault)
    : await scanVault(database.database, vault);
  await logger.log("info", `Indexed ${indexed.notes} notes and ${indexed.tasks} tasks`);

  const auth = createAuthState(token);
  const events = createEventLog();
  const dedup = createDedupCache();
  const extensions = createExtensionRegistry();
  let server: Bun.Server<SocketConnection> | undefined;
  const sockets = new Map<string, Bun.ServerWebSocket<SocketConnection>>();
  // Every event goes to every open socket. Sockets subscribe on open, so one
  // that is connected while an event fires receives it live; one that was not
  // asks for it with hello { since } when it reconnects.
  events.listeners.add((event) => {
    server?.publish(EVENTS_TOPIC, JSON.stringify(event));
  });
  // A Reminder firing or a Dungeon ending raises a notice: a toast in every
  // app tab, and one browser notification through one extension. Undelivered
  // notices from before a restart are in SQLite and go to the first browser
  // that connects.
  const notices = createNoticeDispatcher({
    database: database.database,
    clock: {
      now: Date.now,
      setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    extensions,
    send: (connectionId, envelope) => {
      const socket = sockets.get(connectionId);
      if (!socket) return false;
      // 0 means dropped; a negative count is queued behind backpressure, which
      // still arrives.
      return socket.send(JSON.stringify(envelope)) !== 0;
    },
    broadcast: (notice) => {
      publishEvent(events, EVENTS.noticeRaised, notice);
    },
  });
  watchForNotices(events, notices);
  // ADR-0014: a conflict halts the git layer, and a halt is announced like a
  // Reminder, because the tab may go unopened for days. The hooks directory
  // is in the app-data dir, not the vault, so the vault cannot plant hooks in it.
  const gitContext = await git.createGitContext(vault, database.database, {
    hooksPath: path.join(configDir, "git-hooks"),
    onHalted: (halt) => {
      raiseNotice(notices, syncHaltedNotice(halt.paths, Date.now()));
      void logger.log("warn", `Git halted: ${halt.paths.length} conflicted path(s)`);
    },
  });
  // Its own commit, whatever the commit-frequency setting says.
  await commitRepeatMigration(gitContext, repeatRewrites).catch((error: unknown) =>
    logger.log("warn", `Repeat-rule commit failed: ${error instanceof Error ? error.message : String(error)}`),
  );
  // The Service's own clock drives Reminders; the app only displays them. The
  // schedule is recomputed from the index after anything that can change it,
  // which is how a completed or deleted Task cancels its Reminder.
  const reminders = createReminderSchedule({
    database: database.database,
    clock: {
      now: Date.now,
      setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    publish: (reminder) => {
      publishEvent(events, EVENTS.reminderFired, reminder);
    },
    refresh: () => scanVault(database.database, vault),
    onError: (error) =>
      void logger.log(
        "warn",
        `Reminder schedule failed: ${error instanceof Error ? error.message : String(error)}`,
      ),
  });
  const rescheduleReminders = (): void => {
    try {
      const { fired } = recomputeReminders(reminders);
      // A count only: the log never carries vault content.
      if (fired.length > 0) void logger.log("info", `Fired ${fired.length} reminder(s)`);
    } catch (error) {
      void logger.log(
        "warn",
        `Reminder schedule failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  // Assigned below, once the timers exist; a write that lands before then has
  // nothing to debounce.
  let commitSchedule: CommitSchedule | undefined;
  // Mutations from either transport report the files they wrote here.
  const onChange = (paths: string[]): void => {
    publishEvent(events, EVENTS.indexChanged, { paths, changed: paths.length, removed: 0 });
    commitSchedule?.noteChange();
    rescheduleReminders();
  };
  // A Reminder whose time passed while the Service was down fires now, late.
  rescheduleReminders();

  // The Service owns the Dungeon's clock. A run that was in progress when the
  // Service last stopped is resumed, or closed if its end time passed while
  // nothing was watching; then a one-second beat ends runs on time.
  const dungeon: DungeonContext = {
    vault,
    database: database.database,
    onChange,
    publish: (type, payload) => publishEvent(events, type, payload),
  };
  try {
    const recovered = await recoverDungeon(dungeon);
    if (recovered !== "none") await logger.log("info", `Dungeon ${recovered} after restart`);
  } catch (error) {
    await logger.log("warn", `Dungeon recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  // Protection Gaps: silence from every extension for as long as the registry
  // takes to call a socket stale is a gap. Gaps a crash left open close first,
  // at the last moment they were confirmed; then a five-second beat watches.
  const protectionGaps = createProtectionGapMonitor({
    database: database.database,
    startedAt: Date.now(),
    publish: (type, payload) => publishEvent(events, type, payload),
    thresholdMs: extensions.staleAfterMs,
  });
  try {
    const closed = recoverProtectionGaps(protectionGaps);
    if (closed > 0) await logger.log("info", `Closed ${closed} Protection Gap(s) left open by the last run`);
  } catch (error) {
    await logger.log("warn", `Protection Gap recovery failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const protectionClock = setInterval(() => {
    try {
      checkProtectionGaps(protectionGaps, Date.now());
    } catch (error) {
      void logger.log("warn", `Protection Gap check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, 5_000);

  const dungeonClock = setInterval(() => {
    void tickDungeon(dungeon).catch((error: unknown) =>
      logger.log("warn", `Dungeon tick failed: ${error instanceof Error ? error.message : String(error)}`),
    );
  }, 1_000);

  // Reads the git status the last refresh left on the context; the refresh
  // itself is async so a slow git never holds up the event loop.
  const observe = (): Observation => ({
    gitState: describeGitState(gitContext.status),
    date: localDateString(),
  });
  let lastObservation: Observation | undefined;
  try {
    await git.gitStatus(gitContext);
    lastObservation = observe();
  } catch (error) {
    await logger.log("warn", `Git status failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  // CLAUDE.md: there are no filesystem change notifications. The app rescans on
  // tab focus; this covers a long-open tab and anything a plugin writes. Each
  // tick also checks the git state and the date, and pushes what moved.
  const pollTick = async (): Promise<void> => {
    // Kept inbox items expire after 24 hours (ADR-0031). Sweeping before the
    // scan means the rewritten Inbox.md is indexed in the same tick.
    await sweepReviewed(inboxContext);
    const scan = await scanVault(database.database, vault);
    await git.gitStatus(gitContext);
    const current = observe();
    publishObservation(events, lastObservation, current, scan);
    lastObservation = current;
    // Every tick, not only when the scan found changes: it is also how a new
    // day's Daily Note gets its Reminders armed after midnight.
    rescheduleReminders();
  };
  // A tick on a large vault, or one stalled on a slow disk, can outlast the
  // interval. Overlapping ticks would sweep the Inbox twice and queue scans
  // behind each other, so a tick that finds the last one still running skips.
  let pollRunning = false;
  const poll = setInterval(() => {
    if (pollRunning) return;
    pollRunning = true;
    void pollTick()
      .catch((error: unknown) =>
        logger.log(
          "warn",
          `Vault scan failed: ${error instanceof Error ? error.message : String(error)}`,
        ),
      )
      .finally(() => {
        pollRunning = false;
      });
  }, 30_000);

  // The git layer's phase is the guard against overlapping saves: a save that
  // finds it committing, syncing or halted does nothing.
  const autoCommit = async (quit = false) => {
    try {
      await git.gitAutoSave(gitContext, { quit });
    } catch (error) {
      void logger.log("warn", `Auto-commit failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  // The frequency is a machine-local setting (SQLite meta), and changing it
  // rearms the timer in place. `autoCommitInterval` stands for the 15-minute
  // choice in tests; the 5- and 60-minute choices keep their ratio to it.
  const testInterval = options.autoCommitInterval;
  commitSchedule = createCommitSchedule({
    frequency: git.getCommitFrequency(database.database),
    save: () => autoCommit(),
    persist: (frequency) => git.setCommitFrequency(database.database, frequency),
    onChanged: (commitFrequency) => publishEvent(events, EVENTS.gitSettingsChanged, { commitFrequency }),
    ...(testInterval === undefined
      ? {}
      : { periodMs: (frequency: "5m" | "15m" | "60m") => testInterval * { "5m": 1 / 3, "15m": 1, "60m": 4 }[frequency] }),
    debounceMs: options.autoCommitDebounce,
  });
  const schedule = commitSchedule;

  // A clean vault never reaches `gitSync` through the save timer, so it would
  // stay behind the other machine for as long as it sat idle (#194). Pull once
  // at start, without holding startup up for a slow remote, and then on a
  // timer. The next vault scan indexes whatever the pull brought in.
  const AUTO_PULL_INTERVAL_MS = 5 * 60 * 1000;
  const autoPull = async () => {
    try {
      await git.gitAutoPull(gitContext);
    } catch (error) {
      void logger.log("warn", `Auto-pull failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  void autoPull();
  const pullTimer = setInterval(() => {
    void autoPull();
  }, options.autoPullInterval ?? AUTO_PULL_INTERVAL_MS);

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

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    clearInterval(poll);
    clearInterval(pullTimer);
    schedule.stop();
    clearInterval(purgeTimer);
    stopReminders(reminders);
    stopNotices(notices);
    clearInterval(dungeonClock);
    clearInterval(protectionClock);
    // Nothing watches after this, so no gap can stay open past it.
    try {
      stopWatchingProtectionGaps(protectionGaps, Date.now());
    } catch {
      // The next start closes whatever is left, at its last confirmed time.
    }
    // A restart after this reads the heartbeat to decide where a run that
    // overran the downtime really ended.
    try {
      recordHeartbeat(dungeon);
    } catch {
      // The database may already be unusable; the last tick's heartbeat stands.
    }

    // Commit on quit. Commit only: every git call has a timeout, and a pull
    // and push on top would hold shutdown hostage to the network.
    // "Manual" means the user decides when to commit, quit included.
    if (schedule.frequency() !== "manual") await autoCommit(true);
    // A commit can move the git state; nobody is left to tell, so no event.

    // Open sockets keep a graceful stop waiting for ever, so they are closed
    // first. Clients reconnect and catch up with hello { since }.
    for (const socket of sockets.values()) socket.close(1001, "Service stopping");
    sockets.clear();
    if (server) await server.stop(false);
    database.close();
    await clearLock(configDir, process.pid);
    await logger.log("info", "Ascend Service stopped");
    options.onStopped?.();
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
  // Copies of outside folders are built under the cache directory; one a crash
  // left behind is removed now, before any import can be mistaken for it.
  const importRegistry = createImportRegistry();
  void sweepImportLeftovers(cacheDirectory, importRegistry);
  const requestContext: RequestContext = {
    config: { ...config, vault },
    configDir,
    vault,
    cacheDirectory,
    database: database.database,
    logger,
    auth,
    startedAt,
    onChange,
    onRescan: rescheduleReminders,
    publish: dungeon.publish,
    appDistDirectory: path.resolve(import.meta.dirname, "../../app/dist"),
    extensions,
    getPort: () => server?.port ?? 0,
    stop,
    git: gitContext,
    commitSchedule: schedule,
    imports: importRegistry,
  };
  const statusInputs = () => ({ port: server?.port ?? 0, environment, startedAt, git: gitContext.status });
  const protocolContext: ProtocolContext = {
    vault,
    database: database.database,
    onChange,
    logger,
    events,
    dedup,
    describe: () => ({ vault, environment, port: server?.port ?? 0 }),
    snapshot: () => serviceState({ vault, database: database.database }, statusInputs()),
    extensions,
    notices,
    protectionGaps,
    commitSchedule: schedule,
  };

  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request, bunServer) => {
        const url = new URL(request.url);
        if (url.pathname === SOCKET_PATH) {
          // The upgrade passes the same check as every HTTP route. A browser's
          // WebSocket handshake always carries Origin, so a hostile page is
          // refused here before any socket exists (cross-site WebSocket hijacking).
          // The extension's origin also has to spend a native-host token here;
          // see authorizeUpgrade.
          const port = bunServer.port ?? 0;
          const client = authorizeUpgrade(request, url, auth, port);
          if (client === undefined) {
            return withCspHeaders(new Response("Unauthorized", { status: 401 }));
          }
          if (bunServer.upgrade(request, { data: { id: randomUUID(), client } })) return undefined;
          return withCspHeaders(new Response("Expected a WebSocket upgrade", { status: 426 }));
        }
        return withCspHeaders(await handleRequest(request, requestContext));
      },
      websocket: {
        open(ws) {
          sockets.set(ws.data.id, ws);
          ws.subscribe(EVENTS_TOPIC);
        },
        close(ws) {
          sockets.delete(ws.data.id);
          connectionClosed(notices, ws.data.id);
          // An extension going away is news to the app, just as its arrival was.
          if (forgetConnection(extensions, ws.data.id, Date.now())) {
            publishEvent(events, EVENTS.extensionsChanged, {
              extensions: connectedExtensions(extensions, Date.now()),
            });
          }
        },
        async message(ws, rawMessage) {
          const replies = await handleMessage(protocolContext, String(rawMessage), ws.data);
          for (const reply of replies) ws.send(JSON.stringify(reply));
        },
      },
    });
  } catch (error) {
    clearInterval(poll);
    clearInterval(dungeonClock);
    clearInterval(protectionClock);
    database.close();
    await clearLock(configDir, process.pid);
    throw error;
  }

  const runningInfo: ServiceInfo = { ...initialInfo, port: server?.port ?? 0 };
  // A failed final write must not take down a Service that is already serving.
  // writeLock removes its own temporary files, so the failure is only logged.
  try {
    await writeLock(configDir, runningInfo);
  } catch (error) {
    await logger.log(
      "error",
      `Could not write the final lock file: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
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
