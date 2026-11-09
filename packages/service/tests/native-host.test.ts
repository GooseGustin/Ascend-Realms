import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installNativeHost } from "../src/cli-commands";

// ADR-0019: there is no default extension ID, because a fabricated one would
// install a manifest that silently matches nothing. The test supplies one for
// the same reason an install does.
const EXTENSION_ID = "kikcfgpbidjdmidaflbafhdeadbcfggm";

// Every browser looks the host up by filename, `<name>.json`, so the name is
// part of the contract rather than an implementation detail.
const MANIFEST_FILE = "ascend-realms-native-host.json";

describe("native-host", () => {
  let root: string;
  let previousId: string | undefined;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ascend-native-host-"));
    previousId = process.env.ASCEND_EXTENSION_ID;
    process.env.ASCEND_EXTENSION_ID = EXTENSION_ID;
  });

  afterEach(async () => {
    if (previousId === undefined) delete process.env.ASCEND_EXTENSION_ID;
    else process.env.ASCEND_EXTENSION_ID = previousId;
    await rm(root, { recursive: true, force: true });
  });

  it("writes a manifest the browser can find, allowlisting the extension", async () => {
    const configDir = path.join(root, "config");
    const browserDir = path.join(root, "browser", "NativeMessagingHosts");

    // The real browser directories are never passed here: a test must not write
    // into the developer's own Chrome profile.
    await installNativeHost(configDir, [browserDir]);

    const manifest = JSON.parse(await readFile(path.join(browserDir, MANIFEST_FILE), "utf8"));
    expect(manifest.name).toBe("ascend-realms-native-host");
    expect(manifest.type).toBe("stdio");
    expect(manifest.allowed_extensions).toEqual([EXTENSION_ID]);
  });

  it("installs the host bundle beside the manifest", async () => {
    const configDir = path.join(root, "config");
    const browserDir = path.join(root, "browser", "NativeMessagingHosts");
    const executable = process.platform === "win32" ? "native-host.cmd" : "native-host.sh";

    await installNativeHost(configDir, [browserDir]);

    const manifest = JSON.parse(await readFile(path.join(browserDir, MANIFEST_FILE), "utf8"));
    // The launcher runs `native-host.ts` from its own directory, so both files
    // have to land in whichever directory the manifest's `path` resolves against.
    expect(manifest.path).toBe(executable);
    expect(await readFile(path.join(browserDir, executable), "utf8")).toContain("native-host.ts");
    expect(await readFile(path.join(browserDir, "native-host.ts"), "utf8")).not.toBe("");
  });

  it("refuses to install without a valid extension ID", async () => {
    process.env.ASCEND_EXTENSION_ID = "not-an-extension-id";
    await expect(
      installNativeHost(path.join(root, "config"), [path.join(root, "browser")]),
    ).rejects.toThrow(/ASCEND_EXTENSION_ID/);
  });
});
