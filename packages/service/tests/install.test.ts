import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXTENSION_ID } from "@ascend/shared";
import {
  autostartEntry,
  checkCloneUrl,
  chooseVault,
  cloneVault,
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

  describe("choosing the vault (#171)", () => {
    const kept = () => path.join(root, "kept");
    const asking = (...replies: string[]) => {
      const questions: string[] = [];
      const ask = async (question: string, fallback: string) => {
        questions.push(question);
        return replies.shift() ?? fallback;
      };
      return { questions, ask };
    };

    it("never asks about a vault given with --vault", async () => {
      const { questions, ask } = asking();
      expect(await chooseVault({ home: root, ask }, path.join(root, "given"), kept())).toBe(path.join(root, "given"));
      expect(questions).toEqual([]);
    });

    it("shows a configured vault and keeps it on Enter, y or yes", async () => {
      for (const reply of ["", "y", "Y", "yes"]) {
        const { questions, ask } = asking(reply);
        expect(await chooseVault({ home: root, ask }, undefined, kept())).toBe(kept());
        expect(questions).toHaveLength(1);
        expect(questions[0]).toContain(kept());
      }
    });

    it("asks for a new vault when the answer is n, and uses the default on Enter", async () => {
      const typed = asking("n", path.join(root, "typed"));
      expect(await chooseVault({ home: root, ask: typed.ask }, undefined, kept())).toBe(path.join(root, "typed"));
      expect(typed.questions).toHaveLength(2);
      const plain = asking("no", "");
      expect(await chooseVault({ home: root, ask: plain.ask }, undefined, kept())).toBe(
        path.join(root, "Documents", "Ascend"),
      );
    });

    it("takes a path typed in place of an answer", async () => {
      const { questions, ask } = asking(path.join(root, "elsewhere"));
      expect(await chooseVault({ home: root, ask }, undefined, kept())).toBe(path.join(root, "elsewhere"));
      expect(questions).toHaveLength(1);
    });

    it("keeps a configured vault without a terminal, and asks only when there is none", async () => {
      expect(await chooseVault({ home: root }, undefined, kept())).toBe(kept());
      const { questions, ask } = asking();
      expect(await chooseVault({ home: root, ask }, undefined, "")).toBe(path.join(root, "Documents", "Ascend"));
      expect(questions).toEqual(["Where should your vault live?"]);
    });

    it("prints the vault it keeps on the first line of a non-interactive install", async () => {
      await installAscend(configDir, "production", path.join(root, "old"), deps());
      recorded.log = [];
      const result = await installAscend(configDir, "production", undefined, deps(), { compiled: true });
      expect(result.vault).toBe(path.join(root, "old"));
      expect(recorded.log[0]).toBe(`Vault: ${path.join(root, "old")}`);
    });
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

describe("ascend install --clone (#196)", () => {
  const url = "https://github.com/someone/vault.git";

  it("refuses an address with a password, a leading dash or nothing at all", () => {
    expect(() => checkCloneUrl("https://me:secret@github.com/me/vault.git")).toThrow("password");
    expect(() => checkCloneUrl("--upload-pack=evil")).toThrow("dash");
    expect(() => checkCloneUrl("  ")).toThrow("address");
    expect(() => checkCloneUrl("https://github.com/me/vault.git")).not.toThrow();
    expect(() => checkCloneUrl("git@github.com:me/vault.git")).not.toThrow();
  });

  it("clones with autocrlf off, saves the setting, and passes the address after `--`", async () => {
    const target = path.join(root, "vault");
    await cloneVault(deps(), url, target);
    expect(recorded.commands).toEqual([
      ["git", "-c", "core.autocrlf=false", "clone", "--", url, target],
      ["git", "-C", target, "config", "core.autocrlf", "false"],
    ]);
  });

  it("never clones into a folder that has files in it", async () => {
    const target = path.join(root, "vault");
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "Note.md"), "# mine\n", "utf8");
    await expect(cloneVault(deps(), url, target)).rejects.toThrow("already has files");
    expect(recorded.commands).toEqual([]);
    expect(await readFile(path.join(target, "Note.md"), "utf8")).toBe("# mine\n");
  });

  it("accepts an empty folder", async () => {
    const target = path.join(root, "vault");
    await mkdir(target, { recursive: true });
    await cloneVault(deps(), url, target);
    expect(recorded.commands).toHaveLength(2);
  });

  it("reports a failed clone and a missing git", async () => {
    const failing = deps({ run: async () => ({ code: 128, stderr: "fatal: repository not found\n" }) });
    await expect(cloneVault(failing, url, path.join(root, "v1"))).rejects.toThrow("repository not found");
    const missing = deps({
      run: async () => {
        throw new Error("spawn git ENOENT");
      },
    });
    await expect(cloneVault(missing, url, path.join(root, "v2"))).rejects.toThrow("Install git");
  });

  it("installs into the cloned folder, ignoring the configured vault, and saves it", async () => {
    await installAscend(configDir, "production", path.join(root, "old"), deps());
    recorded.commands = [];
    const target = path.join(root, "second-pc");
    const result = await installAscend(configDir, "production", target, deps(), { compiled: true }, { clone: url });
    expect(result.vault).toBe(target);
    expect((await readConfig(configDir)).vault).toBe(target);
    expect(recorded.commands[0]).toEqual(["git", "-c", "core.autocrlf=false", "clone", "--", url, target]);
    expect(recorded.log).toContain(`Cloned your vault into ${target}`);
  });

  it("leaves the configuration untouched when the clone fails", async () => {
    await installAscend(configDir, "production", path.join(root, "old"), deps());
    const failing = deps({ run: async () => ({ code: 128, stderr: "fatal: nope" }) });
    await expect(
      installAscend(configDir, "production", path.join(root, "new"), failing, { compiled: true }, { clone: url }),
    ).rejects.toThrow("git clone failed");
    expect((await readConfig(configDir)).vault).toBe(path.join(root, "old"));
  });

  it("really clones a local repository, with LF files and autocrlf saved off", async () => {
    const run: CommandRunner = async (command) => {
      const proc = Bun.spawnSync(command, { stdout: "ignore", stderr: "pipe" });
      return { code: proc.exitCode ?? -1, stderr: new TextDecoder().decode(proc.stderr) };
    };
    const git = (cwd: string, ...args: string[]): string =>
      new TextDecoder().decode(
        Bun.spawnSync(["git", "-c", "user.name=T", "-c", "user.email=t@localhost", ...args], { cwd }).stdout,
      ).trim();
    const remote = path.join(root, "remote.git");
    const seed = path.join(root, "seed");
    await mkdir(seed, { recursive: true });
    git(root, "init", "--bare", "-b", "main", remote);
    git(seed, "init", "-b", "main");
    await writeFile(path.join(seed, "Daily.md"), "base\n");
    git(seed, "add", "-A");
    git(seed, "commit", "-m", "base");
    git(seed, "push", remote, "main");

    const target = path.join(root, "second-pc");
    await cloneVault(deps({ run }), remote, target);

    expect(await readFile(path.join(target, "Daily.md"), "utf8")).toBe("base\n");
    expect(git(target, "config", "--local", "core.autocrlf")).toBe("false");
    expect(git(target, "status", "--porcelain")).toBe("");
  });
});
