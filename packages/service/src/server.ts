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
import { bootstrapVault } from "./vault.js";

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
  vault?: string;
  bootstrap?: boolean;
}

export async function startService(options: StartServiceOptions = {}): Promise<RunningService> {
  const environment = options.environment ?? getEnvironment();
  const configDir = options.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = (options.vault ?? config.vault ? path.resolve(options.vault ?? config.vault) : "");
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  if (options.bootstrap !== false) await bootstrapVault(vault, environment);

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
  await acquireLock(configDir, initialInfo);

  const logger = new ServiceLogger(configDir);
  const database = new ServiceDatabase(databasePath);
  await migrateDatabase(database.database, path.resolve(import.meta.dirname, "db", "schema"));
  await logger.log("info", `Starting Ascend Service for ${vault}`);

  let server: Bun.Server<undefined> | undefined;
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (server) await server.stop(false);
    database.close();
    await clearLock(configDir, process.pid);
    await logger.log("info", "Ascend Service stopped");
  };

  try {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => handleRequest(request, {
        config: { ...config, vault },
        configDir,
        vault,
        cacheDirectory,
        database,
        logger,
        token,
        startedAt,
        appDistDirectory: path.resolve(import.meta.dirname, "../../app/dist"),
        getPort: () => server?.port ?? 0,
        stop,
      }),
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({
            v: 1,
            id: "",
            kind: "event",
            type: "hello",
            payload: { vault: config.vault, environment, port: server?.port ?? 0 },
          }));
        },
        message(ws, rawMessage) {
          let envelope: Record<string, unknown>;
          try {
            envelope = JSON.parse(String(rawMessage)) as Record<string, unknown>;
          } catch {
            ws.send(JSON.stringify({
              v: 1, id: "", kind: "error", type: "invalid_json",
              payload: { code: "invalid_json", message: "Message must be valid JSON" },
            }));
            return;
          }
          if (envelope.type === "hello") {
            ws.send(JSON.stringify({
              v: 1, id: typeof envelope.id === "string" ? envelope.id : "", kind: "response", type: "hello",
              payload: { vault: config.vault, environment, port: server?.port ?? 0 },
            }));
            return;
          }
          ws.send(JSON.stringify({
            v: 1, id: typeof envelope.id === "string" ? envelope.id : "", kind: "response", type: typeof envelope.type === "string" ? envelope.type : "unknown", payload: { ok: true },
          }));
        },
      },
    });
  } catch (error) {
    database.close();
    await clearLock(configDir, process.pid);
    throw error;
  }

  const runningInfo: ServiceInfo = { ...initialInfo, port: server?.port ?? 0 };
  await writeLock(configDir, runningInfo);
  await logger.log("info", `Ascend Service listening on http://127.0.0.1:${server.port}`);
  if (environment === "development") console.log(`ASCEND_DEV_PORT=${server.port}`);

  return { server, config: { ...config, vault }, configDir, vault, cacheDirectory, logger, token, startedAt, stop };
}
