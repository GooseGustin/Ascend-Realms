import type { ServiceConfig } from "@ascend/shared";
import { EXTENSION_ID, EXTENSION_ORIGIN, NATIVE_HOST_NAME } from "@ascend/shared";
import { homedir } from "node:os";
import path from "node:path";
import { access, mkdir, writeFile, chmod } from "node:fs/promises";
import {
  clearLock,
  isProcessRunning,
  readLock,
  readToken,
  ServiceAlreadyRunningError,
  startService,
} from "./internal.js";
import { getConfigDir, getEnvironment, readConfig, writeConfig } from "./config.js";
import { VERSION } from "./help.js";

interface ParsedArgs {
  command?: string;
  vault?: string;
  configDir?: string;
  environment?: "development" | "production";
  noBootstrap?: boolean;
  positional: string[];
}

function toEnvironment(value: string | undefined): "development" | "production" | undefined {
  if (value === "development" || value === "dev") return "development";
  if (value === "production" || value === "prod") return "production";
  return undefined;
}

function parseArgs(args: string[]): ParsedArgs {
  const parsed: ParsedArgs = { positional: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) continue;
    if (arg === "--dev") {
      parsed.environment = "development";
    } else if (arg.startsWith("--environment=")) {
      const value = toEnvironment(arg.slice("--environment=".length));
      if (!value) throw new Error("--environment expects development or production");
      parsed.environment = value;
    } else if (arg === "--environment") {
      const value = toEnvironment(args[index + 1]);
      if (!value) throw new Error("--environment expects development or production");
      parsed.environment = value;
      index += 1;
    } else if (arg === "--no-bootstrap") {
      parsed.noBootstrap = true;
    } else if (arg === "--config-dir") {
      const value = args[index + 1];
      if (value === undefined) throw new Error("Missing value for --config-dir");
      parsed.configDir = value;
      index += 1;
    } else if (arg.startsWith("--config-dir=")) {
      parsed.configDir = arg.slice("--config-dir=".length);
    } else if (arg === "--vault") {
      const value = args[index + 1];
      if (value === undefined) throw new Error("Missing value for --vault");
      parsed.vault = value;
      index += 1;
    } else if (arg.startsWith("--vault=")) {
      parsed.vault = arg.slice("--vault=".length);
    } else if (!arg.startsWith("-")) {
      parsed.positional.push(arg);
    }
  }
  const command = parsed.positional.shift();
  if (command !== undefined) parsed.command = command;
  return parsed;
}

function usage(): void {
  console.log(`
Ascend Realms

Usage:
  ascend                       Start the Service in the foreground
  ascend --vault <path>        Bootstrap a vault and start the Service
  ascend start                 Start the Service in the background
  ascend stop                  Stop the Service for the current config
  ascend status                Show Service status
  ascend config get <key>      Read one configuration value
  ascend config set <key> <v>  Write one configuration value
  ascend native-host           Register (or re-register) the extension's native messaging host

Options:
  --vault <path>               Use or create this vault
  --config-dir <path>          Override the application config directory
  --dev                        Use development config/cache directories
  --environment <name>         development or production
  --version                    Print version
`);
}

/**
 * Waits until the Service has bound its port. The lock is first written with
 * port 0 when the lock is taken, and a stale lock from a dead Service may remain,
 * so only the spawned child's own bound lock counts.
 */
async function waitForLock(configDir: string, pid: number, timeoutMs = 10_000): Promise<NonNullable<Awaited<ReturnType<typeof readLock>>>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lock = await readLock(configDir);
    if (lock && lock.pid === pid && lock.port > 0) return lock;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Service did not create its lock file in time");
}

async function stopByHttp(lock: NonNullable<Awaited<ReturnType<typeof readLock>>>, configDir: string): Promise<void> {
  const token = await readToken(configDir);
  if (!token) throw new Error("Service token not found");
  const response = await fetch(
    `http://127.0.0.1:${lock.port}/api/stop?token=${encodeURIComponent(token)}`,
    {
      method: "POST",
      signal: AbortSignal.timeout(3_000),
      headers: { "x-ascend-token": token },
    },
  );
  if (!response.ok) throw new Error(`Service stop request failed with ${response.status}`);
}

async function killProcess(pid: number): Promise<void> {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline && isProcessRunning(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (isProcessRunning(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process may have exited between checks.
    }
  }
}

/**
 * Where browsers look for a native messaging host (ADR-0019). On Windows,
 * Chrome and Edge read a registry key whose default value is the manifest's
 * path and never scan a directory; on macOS and Linux they scan a per-browser
 * directory for `<name>.json`. Firefox is out of scope until Stage 3, and its
 * manifest format differs (`allowed_extensions`, not `allowed_origins`).
 */
export interface NativeHostTargets {
  /** Directories the browser scans for `<name>.json` (macOS, Linux). */
  directories: string[];
  /** Registry keys under HKCU whose default value names the manifest (Windows). */
  registryKeys: string[];
}

function defaultNativeHostTargets(): NativeHostTargets {
  const home = homedir();
  if (process.platform === "win32") {
    return {
      directories: [],
      registryKeys: [
        `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
        `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      ],
    };
  }
  if (process.platform === "darwin") {
    const support = path.join(home, "Library", "Application Support");
    return {
      directories: [
        path.join(support, "Google", "Chrome", "NativeMessagingHosts"),
        path.join(support, "Microsoft Edge", "NativeMessagingHosts"),
        path.join(support, "Chromium", "NativeMessagingHosts"),
      ],
      registryKeys: [],
    };
  }
  return {
    directories: [
      path.join(home, ".config", "google-chrome", "NativeMessagingHosts"),
      path.join(home, ".config", "microsoft-edge", "NativeMessagingHosts"),
      path.join(home, ".config", "chromium", "NativeMessagingHosts"),
    ],
    registryKeys: [],
  };
}

/** Sets a registry key's default value. A function so tests can record calls instead. */
export type RegistryWriter = (key: string, value: string) => Promise<void>;

const writeRegistryDefault: RegistryWriter = async (key, value) => {
  const child = Bun.spawn(["reg", "add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"], {
    stdout: "ignore",
    stderr: "pipe",
  });
  if ((await child.exited) !== 0) {
    throw new Error(`reg add failed: ${(await new Response(child.stderr).text()).trim()}`);
  }
};

const MANIFEST_FILE = `${NATIVE_HOST_NAME}.json`;

/** The host manifest's path for a config directory; its presence means "installed". */
export function nativeHostManifestPath(configDir: string): string {
  return path.join(configDir, "native-host", MANIFEST_FILE);
}

/**
 * Installs the native messaging host for the extension's fixed ID, and
 * reinstalls it over whatever is there when run again.
 *
 * The host is bundled into one script, `native-host.js`, because it imports
 * from the rest of the Service; copying `native-host.ts` alone once installed a
 * host that crashed on its first import. The launcher names this `bun` by its
 * absolute path, because a browser starts the host with its own environment,
 * where `bun` may not be on PATH. The manifest's `path` is absolute too: macOS
 * and Linux require it, and the per-browser copies sit far from the launcher.
 *
 * `targets` and `registry` exist so a test can install into a temporary
 * directory and record registry writes; a test must never write into the
 * developer's own browser profile or registry.
 */
export async function installNativeHost(
  configDir: string,
  targets: NativeHostTargets = defaultNativeHostTargets(),
  registry: RegistryWriter = writeRegistryDefault,
): Promise<string> {
  const hostDir = path.join(configDir, "native-host");
  await mkdir(hostDir, { recursive: true });

  // `bun build` in a child process rather than `Bun.build()` in this one: on
  // Windows a second in-process build fails with "Unexpected reading file" on
  // a module the first build already read.
  const build = Bun.spawn(
    [
      process.execPath,
      "build",
      path.join(import.meta.dirname, "native-host.ts"),
      "--target=bun",
      `--outfile=${path.join(hostDir, "native-host.js")}`,
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  if ((await build.exited) !== 0) {
    throw new Error(`Unable to bundle the native host: ${(await new Response(build.stderr).text()).trim()}`);
  }

  const windows = process.platform === "win32";
  const launcher = path.join(hostDir, windows ? "native-host.cmd" : "native-host.sh");
  // `@echo off` matters: anything cmd echoes lands on stdout, which belongs to
  // the native messaging frames.
  await writeFile(
    launcher,
    windows
      ? `@echo off\r\n"${process.execPath}" "%~dp0native-host.js" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/native-host.js" "$@"\n`,
    "utf8",
  );
  if (!windows) await chmod(launcher, 0o755);

  const manifest = {
    name: NATIVE_HOST_NAME,
    description: "Ascend Realms Service discovery",
    type: "stdio",
    path: launcher,
    // Chromium wants the origin with its trailing slash.
    allowed_origins: [`${EXTENSION_ORIGIN}/`],
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestPath = nativeHostManifestPath(configDir);
  await writeFile(manifestPath, manifestText, "utf8");

  const installed: string[] = [];
  const failures: string[] = [];
  for (const directory of targets.directories) {
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, MANIFEST_FILE), manifestText, "utf8");
      installed.push(path.join(directory, MANIFEST_FILE));
    } catch (error) {
      failures.push(`${directory}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const key of targets.registryKeys) {
    try {
      await registry(key, manifestPath);
      installed.push(key);
    } catch (error) {
      failures.push(`${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (!installed.length && (targets.directories.length || targets.registryKeys.length)) {
    throw new Error(`Unable to register the native host. ${failures.join("; ")}`);
  }

  console.log(`Native host registered for extension ${EXTENSION_ID}`);
  for (const place of installed) console.log(`  ${place}`);
  for (const failure of failures) console.log(`  failed: ${failure}`);
  console.log(`Host manifest: ${manifestPath}`);
  return manifestPath;
}

/**
 * The first run registers the native host (ADR-0019), so the extension finds
 * the Service without the user knowing a host exists. Later runs leave it
 * alone; `ascend native-host` re-registers on request. A failure here must not
 * stop the Service, which is useful without the extension.
 *
 * A Service started with an explicit `--config-dir` is a sandbox, such as a
 * test run, so it writes the host files there but never touches the browser
 * registry. Registering it once pointed Chrome and Edge at a deleted temporary
 * folder and left the extension unable to find the real Service.
 */
async function ensureNativeHost(configDir: string, sandboxed: boolean): Promise<void> {
  try {
    await access(nativeHostManifestPath(configDir));
  } catch {
    try {
      await installNativeHost(configDir, sandboxed ? { directories: [], registryKeys: [] } : undefined);
    } catch (error) {
      console.error(
        `Native host not registered (${error instanceof Error ? error.message : String(error)}). ` +
          "Run `ascend native-host` to retry.",
      );
    }
  }
}

async function foreground(parsed: ParsedArgs): Promise<void> {
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = parsed.vault ?? config.vault;
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  const resolved = path.resolve(vault);
  // startService takes the lock before it bootstraps. Bootstrapping or saving
  // the config here first let a second start move files in another vault and
  // point the config at it, and only then find a Service already running.
  const service = await startService({
    configDir,
    environment,
    vault: resolved,
    bootstrap: !parsed.noBootstrap,
  });
  await writeConfig(configDir, { ...config, environment, vault: resolved });
  await ensureNativeHost(configDir, parsed.configDir !== undefined);
  console.log(`Ascend Service listening on http://127.0.0.1:${service.server.port}`);
  console.log(`Vault: ${service.vault}`);
  console.log(`Config: ${configDir}`);
  const shutdown = async () => {
    await service.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  await new Promise<void>(() => {});
}

async function backgroundStart(parsed: ParsedArgs): Promise<void> {
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = parsed.vault ?? config.vault;
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  const resolved = path.resolve(vault);
  // Refuse before the child starts, so `start` reports the running Service.
  // The child bootstraps and saves the config itself, after taking the lock.
  const running = await readLock(configDir);
  if (running?.pid !== undefined && isProcessRunning(running.pid)) {
    throw new ServiceAlreadyRunningError({ ...running, token: "" });
  }
  // cli.ts is the entry point; cli-commands.ts has no import.meta.main block,
  // so spawning this module would exit immediately and never take the lock.
  const child = Bun.spawn(
    [
      process.execPath,
      path.join(import.meta.dirname, "cli.ts"),
      "foreground",
      `--config-dir=${configDir}`,
      `--environment=${environment}`,
      `--vault=${resolved}`,
    ],
    // Every stdio stream is ignored explicitly so the child never inherits the
    // parent's pipe: a piped `start` would otherwise wait for the child to close it.
    { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
  // Without unref the parent waits on the detached child and never returns the
  // shell, which is the opposite of what `start` is for.
  child.unref();
  console.log(`Ascend Service starting (pid ${child.pid})`);
  const lock = await waitForLock(configDir, child.pid);
  // Print only non-secret fields; the token stays in `service.token`.
  console.log(
    JSON.stringify({ pid: lock.pid, port: lock.port, vault: lock.vault, environment: lock.environment }, null, 2),
  );
}

async function configCommand(configDir: string, args: string[]): Promise<void> {
  const key = args[0];
  if (!key) throw new Error("config requires a key");
  const config = await readConfig(configDir);
  if (args.length === 1) {
    let current: unknown = config;
    for (const segment of key.split(".")) {
      if (typeof current !== "object" || current === null || !(segment in current)) {
        throw new Error(`Configuration key not found: ${key}`);
      }
      current = (current as Record<string, unknown>)[segment];
    }
    console.log(typeof current === "string" ? current : JSON.stringify(current, null, 2));
    return;
  }
  const value = args.slice(1).join(" ");
  let parsedValue: unknown = value;
  try {
    parsedValue = JSON.parse(value);
  } catch {
    /* keep plain strings */
  }
  const next = { ...config } as Record<string, unknown>;
  const segments = key.split(".");
  let cursor = next;
  for (const segment of segments.slice(0, -1)) {
    const current = cursor[segment];
    cursor[segment] =
      typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[segments.at(-1) ?? ""] = parsedValue;
  await writeConfig(configDir, next as unknown as ServiceConfig);
  console.log(`Updated ${key}`);
}

async function stopCommand(configDir: string): Promise<void> {
  const lock = await readLock(configDir);
  if (!lock) {
    console.log("Service is not running");
    return;
  }
  const pid = lock.pid;
  if (typeof pid !== "number") {
    await clearLock(configDir);
    console.log("Service lock has no process id; removed stale lock");
    return;
  }
  if (!isProcessRunning(pid)) {
    await clearLock(configDir, pid);
    console.log("Service is not running; removed stale lock");
    return;
  }
  try {
    await stopByHttp(lock, configDir);
    await clearLock(configDir, pid);
    console.log(`Stopped Service on port ${lock.port}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await killProcess(pid);
    await clearLock(configDir, pid);
    console.log(`Stopped Service process ${pid}`);
  }
}

async function statusCommand(configDir: string): Promise<void> {
  const lock = await readLock(configDir);
  if (!lock) {
    console.log(JSON.stringify({ running: false, lock: null }));
    return;
  }
  const token = await readToken(configDir);
  if (!token) {
    console.log(JSON.stringify({ running: false, lock, error: "Service token not found" }, null, 2));
    return;
  }
  try {
    const response = await fetch(
      `http://127.0.0.1:${lock.port}/api/status?token=${encodeURIComponent(token)}`,
      {
        headers: { "x-ascend-token": token },
        signal: AbortSignal.timeout(3_000),
      },
    );
    const body = await response.json();
    console.log(JSON.stringify({ running: response.ok, ...body, lock }, null, 2));
  } catch (error) {
    console.log(
      JSON.stringify(
        { running: false, lock, error: error instanceof Error ? error.message : String(error) },
        null,
        2,
      ),
    );
  }
}

export async function runCli(args = process.argv.slice(2)): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    usage();
    return;
  }
  if (args.includes("--version")) {
    console.log(VERSION);
    return;
  }
  const parsed = parseArgs(args);
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);

  if (parsed.command === "config") {
    if (parsed.positional.length < 2) {
      console.error("Usage: ascend config get <key> | ascend config set <key> <value>");
      process.exitCode = 1;
      return;
    }
    await configCommand(configDir, parsed.positional.slice(1));
    return;
  }
  if (parsed.command === "native-host") {
    await installNativeHost(configDir);
    return;
  }
  if (parsed.command === "stop") {
    await stopCommand(configDir);
    return;
  }
  if (parsed.command === "status") {
    await statusCommand(configDir);
    return;
  }

  // No --vault is fine: foreground() and backgroundStart() fall back to the
  // configured vault and report a usable error when there is none.
  if (parsed.command === "start") {
    await backgroundStart(parsed);
    return;
  }

  await foreground(parsed);
}
