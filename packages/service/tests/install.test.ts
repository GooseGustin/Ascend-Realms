import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXTENSION_ID } from "@ascend/shared";
import {
  autostartEntry,
  chooseVault,
  type CommandRunner,
  type InstallDeps,
  installAscend,
  ensureDirectory,
  registerAutostart,
  uninstallAscend,
} from "../src/install";
import { installNativeHost, nativeHostManifestPath } from "../src/native-host-install";
import { readConfig } from "../src/config";

setDefaultTimeout(30_000);

// Every location install touches is a temporary directory and every command or
// registry write is recorded, never run: a test must not reach the developer's
// own startup folder, browsers, registry or login items.

interface Recorded {
  commands: string[][];
  registryWrites: Array<{ key: string; value: string }>;
  registryRemovals: string[];
  opened: string[];
  stops: number;
  starts: number;
  log: string[];
}

let root: string;
let configDir: string;
let recorded: Recorded;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-install-"));
  configDir = path.join(root, "config");
  recorded = { commands: [], registryWrites: [], registryRemovals: [], opened: [], stops: 0, starts: 0, log: [] };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function deps(overrides: Partial<InstallDeps> = {}): InstallDeps {
  const run: CommandRunner = async (command) => {
    recorded.commands.push(command);
    return { code: 0, stderr: "" };
  };
  return {
    platform: "linux",
    home: path.join(root, "home"),
    appData: path.join(root, "appdata"),
    xdgConfigHome: path.join(root, "xdg"),
    uid: 501,
    executable: path.join(root, "bin", "ascend"),
    compiled: true,
    nativeHost: { directories: [path.join(root, "browser", "NativeMessagingHosts")], registryKeys: [] },
    registry: async (key, value) => void recorded.registryWrites.push({ key, value }),
    removeRegistry: async (key) => void recorded.registryRemovals.push(key),
    run,
    autostart: true,
    startService: async () => {
      recorded.starts += 1;
      return 4242;
    },
    stopService: async () => void (recorded.stops += 1),
    openUrl: async (url) => void recorded.opened.push(url),
    log: (line) => void recorded.log.push(line),
    ...overrides,
  };
}

describe("start-at-login entries", () => {
  it("writes a hidden VBScript into the Windows Startup folder that runs `start`", () => {
    const entry = autostartEntry(deps({ platform: "win32", executable: "C:\\Ascend\\ascend.exe" }), "windows-startup");
    expect(entry.file).toBe(
      path.join(root, "appdata", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "Ascend Realms.vbs"),
    );
    expect(entry.content).toBe('CreateObject("WScript.Shell").Run """C:\\Ascend\\ascend.exe"" start", 0, False\r\n');
  });

  it("writes a LaunchAgent that runs the Service in the foreground at load", () => {
    const entry = autostartEntry(deps({ platform: "darwin" }), "launch-agent");
    expect(entry.file).toBe(path.join(root, "home", "Library", "LaunchAgents", "com.ascend.realms.plist"));
    expect(entry.content).toContain("<key>RunAtLoad</key><true/>");
    expect(entry.content).toContain("<string>foreground</string>");
  });

  it("registers a systemd user unit when systemd answers, and loads it through systemctl", async () => {
    const entry = await registerAutostart(deps());
    expect(entry.kind).toBe("systemd");
    expect(entry.file).toBe(path.join(root, "xdg", "systemd", "user", "ascend-realms.service"));
    expect(await readFile(entry.file, "utf8")).toContain(`ExecStart="${path.join(root, "bin", "ascend")}" foreground`);
    expect(recorded.commands).toContainEqual(["systemctl", "--user", "enable", "ascend-realms.service"]);
  });

  it("falls back to an XDG autostart entry when there is no systemd user session", async () => {
    const failing: CommandRunner = async (command) => {
      recorded.commands.push(command);
      return { code: 1, stderr: "no bus" };
    };
    const entry = await registerAutostart(deps({ run: failing }));
    expect(entry.kind).toBe("xdg-autostart");
    expect(await readFile(path.join(root, "xdg", "autostart", "ascend-realms.desktop"), "utf8")).toContain("Exec=");
  });

  it("bootstraps the macOS agent for the user's own id", async () => {
    await registerAutostart(deps({ platform: "darwin" }));
    expect(recorded.commands.at(-1)).toEqual([
      "launchctl",
      "bootstrap",
      "gui/501",
      path.join(root, "home", "Library", "LaunchAgents", "com.ascend.realms.plist"),
    ]);
  });
});

describe("the compiled native host", () => {
  it("launches the executable itself, so no bundled script or bun is needed", async () => {
    const executable = path.join(root, "bin", "ascend");
    const manifestPath = await installNativeHost(
      configDir,
      { directories: [], registryKeys: [] },
      async () => {},
      { executable, compiled: true, platform: "linux" },
    );
    const launcher = await readFile(path.join(configDir, "native-host", "native-host.sh"), "utf8");
    expect(launcher).toContain(`exec "${executable}" native-host-run "$@"`);
    expect(manifestPath).toBe(nativeHostManifestPath(configDir));
    expect(await Bun.file(path.join(configDir, "native-host", "native-host.js")).exists()).toBe(false);
  });

  it("writes a quiet .cmd launcher on Windows", async () => {
    await installNativeHost(configDir, { directories: [], registryKeys: [] }, async () => {}, {
      executable: "C:\\Ascend\\ascend.exe",
      compiled: true,
      platform: "win32",
    });
    const launcher = await readFile(path.join(configDir, "native-host", "native-host.cmd"), "utf8");
    expect(launcher).toBe('@echo off\r\n"C:\\Ascend\\ascend.exe" native-host-run %*\r\n');
  });

  // The store ID has to be the ID the host allows. The manifest's key is the
  // only source of the ID, so derive it again from there and compare with what
  // the install writes into the browsers' host manifest.
  it("allows exactly the ID the extension manifest's key derives", async () => {
    const extensionManifest = JSON.parse(
      await readFile(path.join(import.meta.dirname, "..", "..", "extension", "manifest.json"), "utf8"),
    ) as { key: string };
    const hex = createHash("sha256").update(Buffer.from(extensionManifest.key, "base64")).digest("hex").slice(0, 32);
    const derived = [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");

    const browserDir = path.join(root, "browser");
    await installNativeHost(configDir, { directories: [browserDir], registryKeys: [] }, async () => {}, {
      executable: "ascend",
      compiled: true,
    });
    const hostManifest = JSON.parse(
      await readFile(path.join(browserDir, "ascend_realms.native_host.json"), "utf8"),
    ) as { allowed_origins: string[] };
    expect(derived).toBe(EXTENSION_ID);
    expect(hostManifest.allowed_origins).toEqual([`chrome-extension://${derived}/`]);
  });
});

describe("ascend install", () => {
  it("saves the vault, registers the host and start-at-login, starts the Service and opens the tab", async () => {
    const vault = path.join(root, "my vault");
    const result = await installAscend(configDir, "production", vault, deps(), { compiled: true });

    expect((await readConfig(configDir)).vault).toBe(vault);
    expect(await Bun.file(path.join(root, "browser", "NativeMessagingHosts", "ascend_realms.native_host.json")).exists()).toBe(true);
    expect(result.autostart?.kind).toBe("systemd");
    expect(await Bun.file(result.autostart?.file ?? "").exists()).toBe(true);
    expect(recorded.starts).toBe(1);
    expect(recorded.opened).toEqual(["http://127.0.0.1:4242/"]);
  });

  it("writes the Windows registry keys through the stand-in, not the real registry", async () => {
    const keys = ["HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\x", "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\x"];
    await installAscend(configDir, "production", path.join(root, "vault"), deps({
      platform: "win32",
      nativeHost: { directories: [], registryKeys: keys },
    }));
    expect(recorded.registryWrites.map((write) => write.key)).toEqual(keys);
    expect(recorded.registryWrites[0]?.value).toBe(nativeHostManifestPath(configDir));
  });

  it("registers nothing at login in a sandboxed run", async () => {
    const result = await installAscend(configDir, "production", path.join(root, "vault"), deps({ autostart: false }));
    expect(result.autostart).toBeUndefined();
    expect(recorded.commands).toEqual([]);
  });

  it("keeps a vault already chosen, and asks only when there is none", async () => {
    const asked: string[] = [];
    const ask = async (question: string, fallback: string) => {
      asked.push(question);
      return fallback;
    };
    expect(await chooseVault({ home: root, ask }, undefined, path.join(root, "kept"))).toBe(path.join(root, "kept"));
    expect(asked).toEqual([]);
    expect(await chooseVault({ home: root, ask }, undefined, "")).toBe(path.join(root, "Documents", "Ascend"));
    expect(asked.length).toBe(1);
  });
});

describe("ascend uninstall", () => {
  it("removes the startup entry, the host registration and the binary, and leaves the vault alone", async () => {
    const vault = path.join(root, "vault");
    await mkdir(vault, { recursive: true });
    await writeFile(path.join(vault, "Note.md"), "# mine\n", "utf8");
    const binary = path.join(root, "bin", "ascend");
    await mkdir(path.dirname(binary), { recursive: true });
    await writeFile(binary, "binary", "utf8");

    const setup = deps({
      platform: "win32",
      executable: binary,
      nativeHost: { directories: [path.join(root, "browser")], registryKeys: ["HKCU\\fake\\key"] },
    });
    await installAscend(configDir, "production", vault, setup);
    const startup = autostartEntry(setup, "windows-startup").file;
    expect(await Bun.file(startup).exists()).toBe(true);

    const result = await uninstallAscend(configDir, setup, true);

    expect(await Bun.file(startup).exists()).toBe(false);
    expect(await Bun.file(path.join(root, "browser", "ascend_realms.native_host.json")).exists()).toBe(false);
    expect(recorded.registryRemovals).toEqual(["HKCU\\fake\\key"]);
    expect(await Bun.file(path.join(configDir, "native-host", "native-host.cmd")).exists()).toBe(false);
    expect(await Bun.file(binary).exists()).toBe(false);
    expect(result.binary).toBe(binary);
    expect(recorded.stops).toBe(1);
    expect(await readFile(path.join(vault, "Note.md"), "utf8")).toBe("# mine\n");
  });

  it("disables the systemd unit before deleting it", async () => {
    const setup = deps();
    await installAscend(configDir, "production", path.join(root, "vault"), setup);
    recorded.commands.length = 0;
    await uninstallAscend(configDir, setup, false);
    expect(recorded.commands[0]).toEqual(["systemctl", "--user", "disable", "ascend-realms.service"]);
    expect(await Bun.file(path.join(root, "xdg", "systemd", "user", "ascend-realms.service")).exists()).toBe(false);
  });

  it("does not remove an uncompiled runtime even when asked", async () => {
    const result = await uninstallAscend(configDir, deps({ compiled: false, executable: process.execPath }), true);
    expect(result.binary).toBeUndefined();
  });
});

describe("ensureDirectory", () => {
  const eexist = Object.assign(new Error("EEXIST: file already exists, mkdir"), { code: "EEXIST" });

  it("accepts a folder that is already there even when mkdir refuses it (the Windows Startup folder)", async () => {
    const existing = path.join(root, "Startup");
    await mkdir(existing, { recursive: true });
    await writeFile(path.join(existing, "desktop.ini"), "[.ShellClassInfo]", "utf8");
    await ensureDirectory(existing, async () => {
      throw eexist;
    });
  });

  it("still creates a missing folder, and a folder with its parents", async () => {
    const nested = path.join(root, "a", "b", "c");
    await ensureDirectory(nested);
    await writeFile(path.join(nested, "x"), "x", "utf8");
  });

  it("rethrows when the path is a file, not a folder", async () => {
    const file = path.join(root, "not-a-folder");
    await writeFile(file, "x", "utf8");
    await expect(
      ensureDirectory(file, async () => {
        throw eexist;
      }),
    ).rejects.toThrow("EEXIST");
  });

  it("rethrows when the folder is missing and mkdir failed for another reason", async () => {
    await expect(
      ensureDirectory(path.join(root, "never"), async () => {
        throw new Error("EPERM");
      }),
    ).rejects.toThrow("EPERM");
  });
});
