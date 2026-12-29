import type { ServiceConfig } from "@ascend/shared";
import { homedir } from "node:os";
import path from "node:path";
import { access } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { isCompiledRelease } from "./embedded.js";
import { installAscend, uninstallAscend, type InstallDeps } from "./install.js";
import {
  defaultNativeHostTargets,
  installNativeHost,
  nativeHostManifestPath,
  removeRegistryKey,
  writeRegistryDefault,
} from "./native-host-install.js";
import { openApp } from "./open-app.js";
import { checkForUpdate, installStaged, stageUpdate } from "./update.js";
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

export { installNativeHost, nativeHostManifestPath };
export type { NativeHostTargets, RegistryWriter } from "./native-host-install.js";

interface ParsedArgs {
  command?: string;
  vault?: string;
  /** `ascend install --clone <url>`: fetch an existing vault's repository for a second machine. */
  clone?: string;
  /** `ascend update --check`: report, change nothing. */
  check?: boolean;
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
    } else if (arg === "--check") {
      parsed.check = true;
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
    } else if (arg === "--clone") {
      const value = args[index + 1];
      if (value === undefined) throw new Error("Missing value for --clone");
      parsed.clone = value;
      index += 1;
    } else if (arg.startsWith("--clone=")) {
      parsed.clone = arg.slice("--clone=".length);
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
  ascend install               Start at login, register the native host, pick a vault, open the app
  ascend install --clone <url> Same, after cloning your vault's repository (a second computer)
  ascend uninstall             Undo install and remove this binary; your vault is never touched
  ascend update [--check]      Check the release feed and replace this binary (only when you run it)
  ascend open                  Open the app in your browser (the address changes on every start)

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
export async function waitForLock(
  configDir: string,
  child: { pid: number; exited: Promise<number> },
  timeoutMs = 10_000,
): Promise<NonNullable<Awaited<ReturnType<typeof readLock>>>> {
  // Watching the child as well as the lock is what separates "still starting"
  // from "will never start". A child that loses the race for the lock exits at
  // once, and waiting out the timeout for a lock that can never be its own made
  // a second start fail with a stack trace (#169).
  let exitCode: number | undefined;
  void child.exited.then((code) => {
    exitCode = code;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const lock = await readLock(configDir);
    if (lock && lock.pid === child.pid && lock.port > 0) return lock;
    if (exitCode !== undefined) {
      // Another Service took the lock first: that is "already running", not a failure.
      if (lock && lock.pid !== child.pid && lock.port > 0 && lock.pid !== undefined && isProcessRunning(lock.pid)) {
        throw new ServiceAlreadyRunningError({ ...lock, token: "" });
      }
      throw new Error(
        `The Service exited before it was ready (exit code ${exitCode}). ` +
          "Run `ascend foreground` to see why.",
      );
    }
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
    onStopped: () => process.exit(0),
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
  let lock: NonNullable<Awaited<ReturnType<typeof readLock>>>;
  try {
    lock = await spawnBackground(configDir, environment, resolved);
  } catch (error) {
    // Starting what is already running is not an error: say where it is and
    // succeed, so a login script or a second `ascend start` does not look broken.
    if (error instanceof ServiceAlreadyRunningError) {
      console.log(`Ascend is already running on port ${error.info.port} (vault ${error.info.vault})`);
      return;
    }
    throw error;
  }
  // Print only non-secret fields; the token stays in `service.token`.
  console.log(
    JSON.stringify({ pid: lock.pid, port: lock.port, vault: lock.vault, environment: lock.environment }, null, 2),
  );
}

/**
 * Starts the Service as a detached child and waits for its port. Refuses when
 * one is already running, so `start` reports it. The child bootstraps and
 * saves the config itself, after taking the lock.
 */
async function spawnBackground(
  configDir: string,
  environment: "development" | "production",
  vault: string,
): Promise<NonNullable<Awaited<ReturnType<typeof readLock>>>> {
  const running = await readLock(configDir);
  if (running?.pid !== undefined && isProcessRunning(running.pid)) {
    throw new ServiceAlreadyRunningError({ ...running, token: "" });
  }
  // A checkout runs `bun cli.ts`; cli-commands.ts has no import.meta.main
  // block, so spawning this module would exit immediately and never take the
  // lock. A compiled release is its own entry point, so it runs itself.
  const entry = isCompiledRelease() ? [] : [path.join(import.meta.dirname, "cli.ts")];
  const child = Bun.spawn(
    [
      process.execPath,
      ...entry,
      "foreground",
      `--config-dir=${configDir}`,
      `--environment=${environment}`,
      `--vault=${vault}`,
    ],
    // Every stdio stream is ignored explicitly so the child never inherits the
    // parent's pipe: a piped `start` would otherwise wait for the child to close it.
    { detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
  // Without unref the parent waits on the detached child and never returns the
  // shell, which is the opposite of what `start` is for.
  child.unref();
  console.log(`Ascend Service starting (pid ${child.pid})`);
  return waitForLock(configDir, child);
}

/** Asks one question on the terminal. Resolves `undefined`-like empty when there is no terminal. */
async function askOnTerminal(question: string, fallback: string): Promise<string> {
  if (!process.stdin.isTTY) return "";
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await readline.question(`${question} [${fallback}] `);
  } finally {
    readline.close();
  }
}

/**
 * Opens a URL in the default browser and says whether it worked. The opener is
 * waited for: the first real install spawned it without waiting, and no tab
 * appeared, so the command could not tell success from failure (#180).
 */
async function openInBrowser(url: string): Promise<boolean> {
  const command =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  try {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const code = await Promise.race([
      child.exited,
      new Promise<number>((resolve) => setTimeout(() => resolve(0), 8_000)),
    ]);
    return code === 0;
  } catch {
    return false;
  }
}

/** Opens the app tab through `openApp`, which asks the running Service for a one-time way in. */
async function openAppTab(configDir: string): Promise<boolean> {
  return openApp({
    readLock: () => readLock(configDir),
    isRunning: isProcessRunning,
    readToken: () => readToken(configDir),
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(3_000) }),
    openUrl: openInBrowser,
    log: (line) => console.log(line),
  });
}

/**
 * The real machine for install, uninstall and update. A run with an explicit
 * `--config-dir` is a sandbox (a test, a trial): it writes the host files into
 * that directory but registers nothing in the browsers, the registry or the
 * login items, for the reason given at {@link ensureNativeHost}.
 */
function realInstallDeps(configDir: string, environment: "development" | "production", sandboxed: boolean): InstallDeps {
  return {
    platform: process.platform,
    home: homedir(),
    appData: process.env.APPDATA,
    xdgConfigHome: process.env.XDG_CONFIG_HOME,
    uid: process.getuid?.(),
    executable: process.execPath,
    compiled: isCompiledRelease(),
    nativeHost: sandboxed ? { directories: [], registryKeys: [] } : defaultNativeHostTargets(),
    registry: writeRegistryDefault,
    removeRegistry: removeRegistryKey,
    run: async (command) => {
      const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "pipe", windowsHide: true });
      const code = await child.exited;
      return { code, stderr: await new Response(child.stderr).text() };
    },
    autostart: !sandboxed,
    startService: async () => {
      const config = await readConfig(configDir);
      try {
        return (await spawnBackground(configDir, environment, config.vault)).port;
      } catch (error) {
        // Already running is a fine place to be: report its port.
        if (error instanceof ServiceAlreadyRunningError) return (await readLock(configDir))?.port;
        throw error;
      }
    },
    stopService: () => stopCommand(configDir),
    openUrl: sandboxed ? async () => undefined : async () => void (await openAppTab(configDir)),
    ask: process.stdin.isTTY ? askOnTerminal : undefined,
    log: (line) => console.log(line),
  };
}

async function installCommand(parsed: ParsedArgs): Promise<void> {
  if (!isCompiledRelease() && parsed.configDir === undefined) {
    throw new Error(
      "`ascend install` is for the compiled release. From a checkout, use `bun run start`, or " +
        "download a release from https://github.com/GooseGustin/Ascend-Realms/releases.",
    );
  }
  const environment = parsed.environment ?? getEnvironment();
  if (environment === "development" && parsed.configDir === undefined) {
    throw new Error("`ascend install` registers the production Service; it does not take --dev.");
  }
  const configDir = parsed.configDir ?? getConfigDir(environment);
  await installAscend(
    configDir,
    environment,
    parsed.vault,
    realInstallDeps(configDir, environment, parsed.configDir !== undefined),
    {},
    { clone: parsed.clone },
  );
}

async function uninstallCommand(parsed: ParsedArgs): Promise<void> {
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);
  await uninstallAscend(configDir, realInstallDeps(configDir, environment, parsed.configDir !== undefined), true);
}

async function updateCommand(parsed: ParsedArgs): Promise<void> {
  if (!isCompiledRelease()) {
    throw new Error("`ascend update` replaces the compiled release. A checkout updates with `git pull`.");
  }
  const deps = {
    // The limit covers connecting and the response headers only. A large body
    // is allowed as long as it keeps arriving; `stageUpdate` fails a stalled
    // one. A 60 second limit on the whole request failed every slow download.
    fetch: async (url: string, options?: { redirect?: "manual" | "follow" }) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        return await fetch(url, {
          headers: { "user-agent": "ascend-realms-updater" },
          redirect: options?.redirect ?? "follow",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    },
    platform: process.platform,
    arch: process.arch,
    executable: process.execPath,
    currentVersion: VERSION,
    log: (line: string) => console.log(line),
  };
  const found = await checkForUpdate(deps);
  if (found.status === "up-to-date") {
    console.log(`Ascend ${VERSION} is the latest release.`);
    return;
  }
  console.log(`Ascend ${found.version} is available (this is ${VERSION}).`);
  if (parsed.check) return;
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);
  // The running Service is the old binary; stop it so the file can be replaced
  // everywhere, and start the new one if one was running.
  // Download and check first, with the Service still running: a slow, stalled
  // or corrupt download then changes nothing (#177).
  const staged = await stageUpdate(deps, found);
  const lock = await readLock(configDir);
  const wasRunning = lock?.pid !== undefined && isProcessRunning(lock.pid);
  if (wasRunning) await stopCommand(configDir);
  try {
    await installStaged(deps, staged);
  } catch (error) {
    // The old binary is back (installStaged restores it); bring its Service back too.
    if (wasRunning) {
      const config = await readConfig(configDir);
      Bun.spawn([deps.executable, "start", `--config-dir=${configDir}`, `--vault=${config.vault}`], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
    }
    throw new Error(
      `The update could not be installed: ${error instanceof Error ? error.message : String(error)}. ` +
        `This is still ${VERSION}${wasRunning ? ", and its Service was started again" : ""}.`,
    );
  }
  console.log(`Updated to ${found.version}.`);
  if (wasRunning) {
    const config = await readConfig(configDir);
    // The new binary starts the new Service; this process is still the old one.
    // `deps.executable` was read before the swap: on Linux `process.execPath`
    // follows the renamed file and would name the old binary.
    const child = Bun.spawn([deps.executable, "start", `--config-dir=${configDir}`, `--vault=${config.vault}`], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    await child.exited;
    console.log("Service restarted.");
  } else {
    console.log("Run `ascend start` to start the new version.");
  }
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
    // The port closing is not the process ending. Wait for the process, and
    // end it if it stays, so "stopped" is true (#170).
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && isProcessRunning(pid)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (isProcessRunning(pid)) {
      await killProcess(pid);
      await clearLock(configDir, pid);
      console.log(`Stopped Service on port ${lock.port} (its process did not exit by itself, so it was ended)`);
      return;
    }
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
  // What a compiled release's host launcher runs. Not for people: it speaks
  // the browser's framed protocol on stdin and stdout.
  if (parsed.command === "native-host-run") {
    const { runNativeHost } = await import("./native-host.js");
    await runNativeHost(args.slice(1));
    process.exit(0);
  }
  if (parsed.command === "install") {
    await installCommand(parsed);
    return;
  }
  if (parsed.command === "uninstall") {
    await uninstallCommand(parsed);
    return;
  }
  if (parsed.command === "update") {
    await updateCommand(parsed);
    return;
  }
  if (parsed.command === "open") {
    const environment = parsed.environment ?? getEnvironment();
    if (!(await openAppTab(parsed.configDir ?? getConfigDir(environment)))) process.exitCode = 1;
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
