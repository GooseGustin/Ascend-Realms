import { EXTENSION_ID, EXTENSION_ORIGIN, NATIVE_HOST_NAME } from "@ascend/shared";
import { homedir } from "node:os";
import path from "node:path";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { isCompiledRelease } from "./embedded.js";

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

export function defaultNativeHostTargets(): NativeHostTargets {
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

export const writeRegistryDefault: RegistryWriter = async (key, value) => {
  const child = Bun.spawn(["reg", "add", key, "/ve", "/t", "REG_SZ", "/d", value, "/f"], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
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

/** What a caller may change about the host install; tests set these so no real build or executable is involved. */
export interface NativeHostOptions {
  /** The program the launcher runs. Defaults to this process's executable. */
  executable?: string;
  /** Whether this is a compiled release (no script to bundle). Defaults to the real answer. */
  compiled?: boolean;
  /** The platform whose launcher style to write. Defaults to this machine's. */
  platform?: NodeJS.Platform;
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
  options: NativeHostOptions = {},
): Promise<string> {
  const hostDir = path.join(configDir, "native-host");
  await mkdir(hostDir, { recursive: true });
  const executable = options.executable ?? process.execPath;
  const compiled = options.compiled ?? isCompiledRelease();
  const windows = (options.platform ?? process.platform) === "win32";

  // A compiled release has no script to bundle and no `bun` to run it with:
  // the executable is the host, started as `ascend native-host-run`.
  if (!compiled) {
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
      { stdout: "ignore", stderr: "pipe", windowsHide: true },
    );
    if ((await build.exited) !== 0) {
      throw new Error(`Unable to bundle the native host: ${(await new Response(build.stderr).text()).trim()}`);
    }
  }

  const launcher = path.join(hostDir, windows ? "native-host.cmd" : "native-host.sh");
  // `@echo off` matters: anything cmd echoes lands on stdout, which belongs to
  // the native messaging frames.
  const windowsCommand = compiled
    ? `"${executable}" native-host-run %*`
    : `"${executable}" "%~dp0native-host.js" %*`;
  const posixCommand = compiled
    ? `exec "${executable}" native-host-run "$@"`
    : `exec "${executable}" "$(dirname "$0")/native-host.js" "$@"`;
  await writeFile(
    launcher,
    windows ? `@echo off\r\n${windowsCommand}\r\n` : `#!/bin/sh\n${posixCommand}\n`,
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

/** Deletes a registry key. A function so tests can record calls instead. */
export type RegistryRemover = (key: string) => Promise<void>;

/** Removes a key with `reg delete`. A key that is already gone counts as removed. */
export const removeRegistryKey: RegistryRemover = async (key) => {
  const child = Bun.spawn(["reg", "delete", key, "/f"], { stdout: "ignore", stderr: "pipe", windowsHide: true });
  const code = await child.exited;
  const stderr = (await new Response(child.stderr).text()).trim();
  // reg exits 1 with "unable to find" when there is nothing to delete.
  if (code !== 0 && !/unable to find|cannot find/i.test(stderr)) throw new Error(`reg delete failed: ${stderr}`);
};

/**
 * Reverses {@link installNativeHost}: deletes the manifest from every browser
 * directory, removes the registry keys, and removes the host folder under the
 * config directory. Returns what was removed. Never touches the vault. The
 * same rule as for the install applies to `targets`: tests pass temporary ones.
 */
export async function uninstallNativeHost(
  configDir: string,
  targets: NativeHostTargets = defaultNativeHostTargets(),
  remove: RegistryRemover = removeRegistryKey,
): Promise<string[]> {
  const removed: string[] = [];
  for (const directory of targets.directories) {
    const file = path.join(directory, MANIFEST_FILE);
    if (await Bun.file(file).exists()) {
      await rm(file, { force: true });
      removed.push(file);
    }
  }
  for (const key of targets.registryKeys) {
    await remove(key);
    removed.push(key);
  }
  await rm(path.join(configDir, "native-host"), { recursive: true, force: true });
  return removed;
}

