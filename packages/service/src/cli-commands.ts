import type { ServiceConfig } from "@ascend/shared";
import { homedir } from "node:os";
import path from "node:path";
import { mkdir, writeFile, chmod, copyFile } from "node:fs/promises";
import { clearLock, isProcessRunning, readLock, readToken, startService } from "./internal.js";
import { getConfigDir, getEnvironment, readConfig, writeConfig } from "./config.js";
import { bootstrapVault } from "./vault.js";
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
  ascend native-host           Install the Chrome Native Messaging host manifest

Options:
  --vault <path>               Use or create this vault
  --config-dir <path>          Override the application config directory
  --dev                        Use development config/cache directories
  --environment <name>         development or production
  --version                    Print version
`);
}

async function waitForLock(configDir: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await readLock(configDir)) return;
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

// The extension does not exist until Stage 2, so there is no ID to default to.
// A fabricated one would install a manifest that silently matches nothing.
function requireExtensionId(): string {
  const extensionId = process.env.ASCEND_EXTENSION_ID;
  if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) {
    throw new Error(
      "Set ASCEND_EXTENSION_ID to the extension's 32-character ID before installing the native host.",
    );
  }
  return extensionId;
}

function nativeMessagingHostDirectories(): string[] {
  const home = homedir();
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  if (process.platform === "win32") {
    return [
      path.join(appData, "Google", "Chrome", "NativeMessagingHosts"),
      path.join(appData, "Microsoft", "Edge", "User Data", "NativeMessagingHosts"),
      path.join(appData, "Mozilla", "Firefox", "NativeMessagingHosts"),
    ];
  }
  if (process.platform === "darwin") {
    return [
      path.join(home, "Library", "Application Support", "Google", "Chrome", "NativeMessagingHosts"),
      path.join(home, "Library", "Application Support", "Microsoft Edge", "NativeMessagingHosts"),
      path.join(home, "Library", "Application Support", "Firefox", "NativeMessagingHosts"),
    ];
  }
  return [
    path.join(home, ".config", "google-chrome", "NativeMessagingHosts"),
    path.join(home, ".config", "microsoft-edge", "NativeMessagingHosts"),
    path.join(home, ".mozilla", "native-messaging-hosts"),
  ];
}

/**
 * Every browser looks the host up by filename: `<name>.json` in its
 * NativeMessagingHosts directory, where `name` is the manifest's own `name`
 * field. A file called `manifest.json` is never found.
 */
const HOST_NAME = "ascend-realms-native-host";
const MANIFEST_FILE = `${HOST_NAME}.json`;

async function installNativeHostIntoDirectory(
  sourceDir: string,
  targetDir: string,
  executable: string,
  manifest: Record<string, unknown>,
): Promise<void> {
  if (path.resolve(sourceDir) === path.resolve(targetDir)) return;
  await mkdir(targetDir, { recursive: true });
  for (const file of [executable, "native-host.ts"]) {
    await copyFile(path.join(sourceDir, file), path.join(targetDir, file));
  }
  if (process.platform !== "win32") {
    await chmod(path.join(targetDir, executable), 0o755);
  }
  await writeFile(
    path.join(targetDir, MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

/**
 * `targets` exists so a test can install into a temporary directory. Production
 * never passes it; the alternative was mocking `node:fs/promises`, and Bun's
 * module mocks are process-global and permanent, which broke every other test
 * file in the same run.
 */
export async function installNativeHost(
  configDir: string,
  targets: string[] = nativeMessagingHostDirectories(),
): Promise<void> {
  const extensionId = requireExtensionId();
  const hostDir = path.join(configDir, "native-host");
  await mkdir(hostDir, { recursive: true });
  const executable = process.platform === "win32" ? "native-host.cmd" : "native-host.sh";
  await copyFile(path.join(import.meta.dirname, "..", executable), path.join(hostDir, executable));
  // The launcher scripts live at the package root; the host itself lives in src/
  // beside this file. Copying both from ".." installed a .cmd next to nothing.
  await copyFile(
    path.join(import.meta.dirname, "native-host.ts"),
    path.join(hostDir, "native-host.ts"),
  );
  if (process.platform !== "win32") {
    await chmod(path.join(hostDir, executable), 0o755);
  }
  const manifest = {
    name: HOST_NAME,
    description: "Ascend Realms Service discovery",
    type: "stdio",
    path: executable,
    max_message_size: "4194304b",
    allowed_extensions: [extensionId],
  };
  const manifestPath = path.join(hostDir, MANIFEST_FILE);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const installed: string[] = [];
  const failures: string[] = [];
  for (const targetDir of targets) {
    try {
      await installNativeHostIntoDirectory(hostDir, targetDir, executable, manifest);
      installed.push(targetDir);
    } catch (error) {
      failures.push(`${targetDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (!installed.length) {
    throw new Error(`Unable to install native host. ${failures.join("; ")}`);
  }

  console.log(`Native host installed for ${installed.length} browser directory(ies)`);
  for (const targetDir of installed) {
    console.log(`  ${path.join(targetDir, MANIFEST_FILE)}`);
  }
  console.log(`Host bundle: ${manifestPath}`);
  console.log(`Extension ID: ${extensionId}`);
}

async function foreground(parsed: ParsedArgs): Promise<void> {
  const environment = parsed.environment ?? getEnvironment();
  const configDir = parsed.configDir ?? getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = parsed.vault ?? config.vault;
  if (!vault) throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  const resolved = path.resolve(vault);
  if (!parsed.noBootstrap) await bootstrapVault(resolved, environment);
  await writeConfig(configDir, { ...config, environment, vault: resolved });
  const service = await startService({ configDir, environment, vault: resolved, bootstrap: false });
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
  await bootstrapVault(resolved, environment);
  await writeConfig(configDir, { ...config, environment, vault: resolved });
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
      "--no-bootstrap",
    ],
    { detached: true, stdout: "ignore", stderr: "ignore" },
  );
  // Without unref the parent waits on the detached child and never returns the
  // shell, which is the opposite of what `start` is for.
  child.unref();
  console.log(`Ascend Service starting (pid ${child.pid})`);
  await waitForLock(configDir);
  const lock = await readLock(configDir);
  console.log(JSON.stringify(lock ?? { pid: child.pid }, null, 2));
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
