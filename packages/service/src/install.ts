import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ServiceConfig } from "@ascend/shared";
import { readConfig, writeConfig } from "./config.js";
import {
  installNativeHost,
  type NativeHostOptions,
  type NativeHostTargets,
  type RegistryRemover,
  type RegistryWriter,
  uninstallNativeHost,
} from "./native-host-install.js";

/**
 * `ascend install` and `ascend uninstall` (issue #165, ADR-0017, ADR-0019).
 *
 * Every place these touch outside the config directory is a field of
 * {@link InstallDeps}: the startup entry's directory, the browsers' host
 * locations, the registry, the process runner, the browser opener. The CLI
 * fills them with the real ones; a test fills them with a temporary directory
 * and recorders. Nothing in this file reaches for the real home directory or
 * registry by itself, because an earlier test did exactly that and pointed
 * the user's Chrome at a deleted folder.
 */

/** Runs an external command. A function so tests record the calls instead of running them. */
export type CommandRunner = (command: string[]) => Promise<{ code: number; stderr: string }>;

/** Everything install and uninstall reach outside the config directory through. */
export interface InstallDeps {
  platform: NodeJS.Platform;
  /** The user's home directory (`~`). */
  home: string;
  /** `%APPDATA%` on Windows, where the Startup folder lives. */
  appData?: string | undefined;
  /** `$XDG_CONFIG_HOME` on Linux; defaults to `~/.config`. */
  xdgConfigHome?: string | undefined;
  /** The numeric user id, which `launchctl` addresses a user's agents by. */
  uid?: number | undefined;
  /** The program that starts at login and the browser's host launcher runs. */
  executable: string;
  /** Whether `executable` is a compiled release rather than `bun` running a script. */
  compiled: boolean;
  /** Where the browsers look for the native host. */
  nativeHost: NativeHostTargets;
  registry: RegistryWriter;
  removeRegistry: RegistryRemover;
  run: CommandRunner;
  /**
   * Whether to register start-at-login. A sandboxed run (one with an explicit
   * `--config-dir`) turns this off, so it can never plant a startup entry
   * that points at a temporary directory.
   */
  autostart: boolean;
  /** Starts the Service in the background and resolves with its port, or `undefined` if it did not start. */
  startService: () => Promise<number | undefined>;
  /** Stops the running Service, if any. */
  stopService: () => Promise<void>;
  /** Opens the app tab. */
  openUrl: (url: string) => Promise<void>;
  /** Asks the user a question on the terminal; `undefined` when there is no terminal to ask. */
  ask?: ((question: string, fallback: string) => Promise<string>) | undefined;
  log: (line: string) => void;
}

/** The label that names the start-at-login entry on every OS. */
export const AUTOSTART_NAME = "ascend-realms";
const LAUNCH_AGENT_LABEL = "com.ascend.realms";

/** How start-at-login is registered on this machine. */
export type AutostartKind = "windows-startup" | "launch-agent" | "systemd" | "xdg-autostart";

/** One start-at-login entry: where it lives and what it says. */
export interface AutostartEntry {
  kind: AutostartKind;
  file: string;
  content: string;
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The start-at-login entry for a platform. Windows runs `ascend start` from a
 * hidden script, since `start` detaches and a plain `.cmd` would flash a
 * console. launchd and systemd supervise the Service themselves, so they run
 * `foreground` and a detaching `start` would make them think it had exited.
 * An XDG autostart entry has no supervisor, so it uses `start`.
 */
export function autostartEntry(deps: InstallDeps, kind: AutostartKind): AutostartEntry {
  const exe = deps.executable;
  if (kind === "windows-startup") {
    const startup = path.join(
      deps.appData ?? path.join(deps.home, "AppData", "Roaming"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      "Startup",
    );
    // In VBScript a double quote inside a string is written twice, so the
    // command `"C:\path\ascend.exe" start` becomes `"""C:\path\ascend.exe"" start"`.
    // The window style 0 hides the console, and False does not wait for it.
    return {
      kind,
      file: path.join(startup, "Ascend Realms.vbs"),
      content: `CreateObject("WScript.Shell").Run """${exe}"" start", 0, False\r\n`,
    };
  }
  if (kind === "launch-agent") {
    return {
      kind,
      file: path.join(deps.home, "Library", "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`),
      content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xmlEscape(exe)}</string><string>foreground</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
</dict>
</plist>
`,
    };
  }
  const config = deps.xdgConfigHome ?? path.join(deps.home, ".config");
  if (kind === "systemd") {
    return {
      kind,
      file: path.join(config, "systemd", "user", `${AUTOSTART_NAME}.service`),
      content: `[Unit]
Description=Ascend Realms Service

[Service]
ExecStart="${exe}" foreground
Restart=on-failure

[Install]
WantedBy=default.target
`,
    };
  }
  return {
    kind,
    file: path.join(config, "autostart", `${AUTOSTART_NAME}.desktop`),
    content: `[Desktop Entry]
Type=Application
Name=Ascend Realms
Exec="${exe}" start
Terminal=false
X-GNOME-Autostart-enabled=true
`,
  };
}

/** The kind this platform uses; Linux prefers systemd and falls back to XDG autostart. */
async function chooseAutostart(deps: InstallDeps): Promise<AutostartKind> {
  if (deps.platform === "win32") return "windows-startup";
  if (deps.platform === "darwin") return "launch-agent";
  const probe = await deps.run(["systemctl", "--user", "show-environment"]).catch(() => ({ code: 1, stderr: "" }));
  return probe.code === 0 ? "systemd" : "xdg-autostart";
}

/** The kinds that may exist on this platform, for uninstall to look for each. */
function possibleKinds(platform: NodeJS.Platform): AutostartKind[] {
  if (platform === "win32") return ["windows-startup"];
  if (platform === "darwin") return ["launch-agent"];
  return ["systemd", "xdg-autostart"];
}

/**
 * Makes sure `directory` exists. A recursive `mkdir` should accept a folder
 * that is already there, but on Windows it throws EEXIST for system folders
 * such as the Startup folder, which holds a `desktop.ini`. The first real
 * install failed on exactly that and left no start-at-login entry. So a failed
 * `mkdir` is accepted when the path turns out to be a directory, and rethrown
 * when it is not (a file in the way is a real error).
 */
export async function ensureDirectory(
  directory: string,
  create: (target: string, options: { recursive: true }) => Promise<unknown> = mkdir,
): Promise<void> {
  try {
    await create(directory, { recursive: true });
  } catch (error) {
    const isDirectory = await stat(directory).then((info) => info.isDirectory(), () => false);
    if (!isDirectory) throw error;
  }
}

async function writeEntry(entry: AutostartEntry): Promise<void> {
  await ensureDirectory(path.dirname(entry.file));
  await writeFile(entry.file, entry.content, "utf8");
}

/** Registers start-at-login and returns the entry written. Run again, it rewrites the same entry. */
export async function registerAutostart(deps: InstallDeps): Promise<AutostartEntry> {
  const kind = await chooseAutostart(deps);
  const entry = autostartEntry(deps, kind);
  await writeEntry(entry);
  if (kind === "launch-agent") {
    const target = `gui/${deps.uid ?? 0}`;
    // Unload first: bootstrapping an agent that is already loaded fails.
    await deps.run(["launchctl", "bootout", `${target}/${LAUNCH_AGENT_LABEL}`]).catch(() => undefined);
    const result = await deps.run(["launchctl", "bootstrap", target, entry.file]);
    if (result.code !== 0) deps.log(`  launchctl did not load the agent (${result.stderr.trim()}); it will start at next login.`);
  } else if (kind === "systemd") {
    await deps.run(["systemctl", "--user", "daemon-reload"]);
    const result = await deps.run(["systemctl", "--user", "enable", `${AUTOSTART_NAME}.service`]);
    if (result.code !== 0) deps.log(`  systemctl enable failed: ${result.stderr.trim()}`);
  }
  return entry;
}

/** Removes every start-at-login entry this platform could have. Returns the files removed. */
export async function unregisterAutostart(deps: InstallDeps): Promise<string[]> {
  const removed: string[] = [];
  for (const kind of possibleKinds(deps.platform)) {
    const entry = autostartEntry(deps, kind);
    if (!(await Bun.file(entry.file).exists())) continue;
    if (kind === "launch-agent") {
      await deps.run(["launchctl", "bootout", `gui/${deps.uid ?? 0}/${LAUNCH_AGENT_LABEL}`]).catch(() => undefined);
    } else if (kind === "systemd") {
      await deps.run(["systemctl", "--user", "disable", `${AUTOSTART_NAME}.service`]).catch(() => undefined);
    }
    await rm(entry.file, { force: true });
    if (kind === "systemd") await deps.run(["systemctl", "--user", "daemon-reload"]).catch(() => undefined);
    removed.push(entry.file);
  }
  return removed;
}

/** Where a new vault goes when the user names none and there is no terminal to ask. */
export function defaultVaultPath(home: string): string {
  return path.join(home, "Documents", "Ascend");
}

/**
 * Picks the vault: the one given with `--vault`, which is never asked about;
 * else the one already configured, which a person at a terminal is asked to
 * confirm (#171); else the answer to a question on the terminal, else a
 * default. With no terminal to ask, a configured vault is kept, and
 * `installAscend` prints it. Never moves or deletes anything; the Service
 * creates a missing vault when it starts.
 *
 * The confirmation exists because a vault saved by an earlier run can be one
 * the person forgot: the first real install silently reused a development
 * vault. Answering "n" asks for a new path; any other text that is not a plain
 * yes is taken as the path itself.
 */
export async function chooseVault(
  deps: Pick<InstallDeps, "home" | "ask">,
  given: string | undefined,
  configured: string,
): Promise<string> {
  if (given) return path.resolve(given);
  const fallback = defaultVaultPath(deps.home);
  if (configured) {
    const kept = path.resolve(configured);
    if (!deps.ask) return kept;
    const reply = (await deps.ask(`Use the vault ${kept}? Type y to keep it, n to choose another, or a path`, "y")).trim();
    const lowered = reply.toLowerCase();
    if (lowered === "" || lowered === "y" || lowered === "yes") return kept;
    if (lowered !== "n" && lowered !== "no") return path.resolve(reply);
  }
  const answer = deps.ask ? (await deps.ask("Where should your vault live?", fallback)).trim() : "";
  return path.resolve(answer || fallback);
}

/**
 * Refuses a clone address that would put a credential where it should not go.
 * A password in the address ends up in `.git/config` inside the vault, which is
 * then committed, pushed and read by every tool that touches the vault
 * (ADR-0016). A leading dash would be read by git as an option.
 */
export function checkCloneUrl(url: string): void {
  if (!url.trim()) throw new Error("--clone needs the address of your vault's repository.");
  if (url.startsWith("-")) throw new Error("The repository address may not start with a dash.");
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@\s]*:[^/@\s]*@/i.test(url)) {
    throw new Error(
      "The repository address contains a password. Remove it and sign in through git's credential helper instead " +
        "(for GitHub: `gh auth login` and `gh auth setup-git`).",
    );
  }
}

/** Whether `directory` is missing or holds nothing, which is the only place a clone may go. */
async function isEmptyOrMissing(directory: string): Promise<boolean> {
  try {
    return (await readdir(directory)).length === 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/**
 * Clones an existing vault's repository into `target` for a second machine
 * (#196). It never writes into a folder that has anything in it, so it cannot
 * overwrite a vault. The clone runs with `core.autocrlf=false`, and the setting
 * is saved in the new repository: a Windows machine's global `autocrlf=true`
 * would otherwise check every file out with CRLF, make the whole vault look
 * modified, and have the next auto-save commit the line endings of every note.
 * Cloning does not turn auto-commit on; that is still the user's choice in
 * Settings (ADR-0014).
 */
export async function cloneVault(deps: Pick<InstallDeps, "run" | "log">, url: string, target: string): Promise<void> {
  checkCloneUrl(url);
  if (!(await isEmptyOrMissing(target))) {
    throw new Error(
      `${target} already has files in it, so the vault was not cloned there. Choose an empty folder with --vault, or leave out --clone to use the folder as it is.`,
    );
  }
  const cloned = await deps
    .run(["git", "-c", "core.autocrlf=false", "clone", "--", url, target])
    .catch(() => ({ code: -1, stderr: "git could not be started. Install git and try again." }));
  if (cloned.code !== 0) throw new Error(`git clone failed: ${cloned.stderr.trim() || "no message"}`);
  const configured = await deps.run(["git", "-C", target, "config", "core.autocrlf", "false"]);
  if (configured.code !== 0) throw new Error(`git config failed: ${configured.stderr.trim() || "no message"}`);
  deps.log(`Cloned your vault into ${target}`);
}

/** What `ascend install` did, so a caller (and a test) can see each step. */
export interface InstallResult {
  vault: string;
  nativeHostManifest: string;
  autostart: AutostartEntry | undefined;
  port: number | undefined;
}

/**
 * Installs Ascend for this user: chooses the vault and saves it to the
 * config, registers the native host, registers start-at-login, starts the
 * Service and opens the app tab. Each step is repeatable, so running it again
 * repairs a half-finished install.
 *
 * With `options.clone`, the vault is first cloned from that repository into
 * the folder named by `--vault`, or the default folder. This happens before
 * anything is saved, so a failed clone leaves the configuration untouched. The
 * already-configured vault is not used here: a clone always needs a folder
 * chosen for it.
 */
export async function installAscend(
  configDir: string,
  environment: ServiceConfig["environment"],
  vaultArgument: string | undefined,
  deps: InstallDeps,
  hostOptions: NativeHostOptions = {},
  options: { clone?: string | undefined } = {},
): Promise<InstallResult> {
  const config = await readConfig(configDir);
  let vault: string;
  if (options.clone !== undefined) {
    vault = path.resolve(vaultArgument || defaultVaultPath(deps.home));
    await cloneVault(deps, options.clone, vault);
  } else {
    vault = await chooseVault(deps, vaultArgument, config.vault);
  }
  await writeConfig(configDir, { ...config, environment, vault });
  deps.log(`Vault: ${vault}`);

  const nativeHostManifest = await installNativeHost(configDir, deps.nativeHost, deps.registry, {
    executable: deps.executable,
    compiled: deps.compiled,
    platform: deps.platform,
    ...hostOptions,
  });

  let autostart: AutostartEntry | undefined;
  if (deps.autostart) {
    try {
      autostart = await registerAutostart(deps);
    } catch (error) {
      // The native host is already registered by now; say so, so a retry is
      // understood to be safe and the person knows what is and is not done.
      throw new Error(
        `Start at login was not registered: ${error instanceof Error ? error.message : String(error)}. ` +
          "The vault and the native host are set; fix the cause and run `ascend install` again.",
      );
    }
    deps.log(`Start at login: ${autostart.file}`);
  } else {
    deps.log("Start at login: skipped (sandboxed run)");
  }

  const port = await deps.startService();
  if (port !== undefined) {
    // No address is printed: the plain one is refused without a credential, and
    // the port changes on every start. `ascend open` is the way in (#180).
    deps.log(`Ascend is running (Service on port ${port}).`);
    await deps.openUrl(`http://127.0.0.1:${port}/`).catch(() => deps.log("Run `ascend open` to open the app."));
    deps.log("Open the app any time with: ascend open");
  } else {
    deps.log("The Service did not report a port; run `ascend status` to check.");
  }
  return { vault, nativeHostManifest, autostart, port };
}

/** What `ascend uninstall` removed. */
export interface UninstallResult {
  autostart: string[];
  nativeHost: string[];
  binary: string | undefined;
}

/**
 * Reverses {@link installAscend}: stops the Service, removes the startup
 * entry and the native host registration, and removes the binary when this
 * process is a compiled release. The vault is never touched, and neither is
 * the config directory, which holds the Service's token and logs rather than
 * anything the user wrote.
 *
 * A running Windows executable cannot be deleted, but it can be renamed, so
 * the binary is moved to `<name>.old` and removed on the next opportunity.
 */
export async function uninstallAscend(
  configDir: string,
  deps: InstallDeps,
  removeBinary: boolean,
): Promise<UninstallResult> {
  await deps.stopService().catch(() => undefined);
  const autostart = deps.autostart ? await unregisterAutostart(deps) : [];
  const nativeHost = await uninstallNativeHost(configDir, deps.nativeHost, deps.removeRegistry);
  for (const file of autostart) deps.log(`Removed ${file}`);
  for (const place of nativeHost) deps.log(`Removed ${place}`);

  let binary: string | undefined;
  if (removeBinary && deps.compiled) {
    try {
      await rm(deps.executable, { force: true });
      binary = deps.executable;
    } catch {
      const parked = `${deps.executable}.old`;
      await rm(parked, { force: true }).catch(() => undefined);
      await rename(deps.executable, parked);
      binary = parked;
    }
    deps.log(`Removed ${binary}`);
  }
  deps.log("Your vault was left exactly as it was.");
  return { autostart, nativeHost, binary };
}
