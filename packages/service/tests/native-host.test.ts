import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  EXTENSION_ID,
  NATIVE_DISCOVER,
  NATIVE_DISCOVER_RESPONSE,
  NATIVE_HOST_NAME,
  NATIVE_HOST_NAME_RULE,
} from "@ascend/shared";
import { installNativeHost } from "../src/cli-commands";
import {
  answerNativeMessage,
  candidateConfigDirectories,
  decodeNativeMessages,
  encodeNativeMessage,
} from "../src/native-messaging";

// Bundling the host takes a moment under a loaded full-suite run.
setDefaultTimeout(30_000);

// Every browser looks the host up by filename, `<name>.json`, so the name is
// part of the contract rather than an implementation detail.
const MANIFEST_FILE = "ascend_realms.native_host.json";

describe("native host install", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "ascend-native-host-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  // The other tests run the host directly, so they would pass with a name the
  // browser refuses to look up. This one applies the browser's own rule.
  it("uses a host name Chromium accepts", () => {
    expect(NATIVE_HOST_NAME).toMatch(NATIVE_HOST_NAME_RULE);
    expect(NATIVE_HOST_NAME_RULE.test("ascend-realms-native-host")).toBe(false);
  });

  it("writes a Chromium manifest that allowlists only the extension's fixed ID", async () => {
    const configDir = path.join(root, "config");
    const browserDir = path.join(root, "browser", "NativeMessagingHosts");

    // The real browser directories and registry are never passed here: a test
    // must not write into the developer's own Chrome profile.
    await installNativeHost(configDir, { directories: [browserDir], registryKeys: [] }, async () => {});

    const manifest = JSON.parse(await readFile(path.join(browserDir, MANIFEST_FILE), "utf8"));
    expect(manifest.name).toBe("ascend_realms.native_host");
    expect(manifest.type).toBe("stdio");
    // Chromium reads `allowed_origins`; `allowed_extensions` is Firefox's key
    // and Chrome ignores it, which would leave the host unreachable.
    expect(manifest.allowed_origins).toEqual([`chrome-extension://${EXTENSION_ID}/`]);
    expect(path.isAbsolute(manifest.path)).toBe(true);
  });

  it("bundles a self-contained host beside an absolute-path launcher", async () => {
    const configDir = path.join(root, "config");
    await installNativeHost(configDir, { directories: [], registryKeys: [] }, async () => {});

    const hostDir = path.join(configDir, "native-host");
    const manifest = JSON.parse(await readFile(path.join(hostDir, MANIFEST_FILE), "utf8"));
    const launcher = await readFile(manifest.path, "utf8");
    // The browser's environment may not have bun on PATH.
    expect(launcher).toContain(process.execPath);
    expect(launcher).toContain("native-host.js");
    const bundle = await readFile(path.join(hostDir, "native-host.js"), "utf8");
    // A bundle, not a copy: nothing left to import from the Service's source.
    expect(bundle).not.toMatch(/from\s+["']\.\/(lock|config|native-messaging)\.js["']/);
  });

  it("registers the manifest path under every registry key, and again on request", async () => {
    const configDir = path.join(root, "config");
    const writes: Array<[string, string]> = [];
    const keys = ["HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\x", "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\x"];
    const record = async (key: string, value: string) => {
      writes.push([key, value]);
    };

    const manifestPath = await installNativeHost(configDir, { directories: [], registryKeys: keys }, record);
    await installNativeHost(configDir, { directories: [], registryKeys: keys }, record);

    expect(writes).toEqual([...keys, ...keys].map((key) => [key, manifestPath]));
  });

  it("fails when no browser could be registered", async () => {
    await expect(
      installNativeHost(path.join(root, "config"), { directories: [], registryKeys: ["k"] }, async () => {
        throw new Error("access denied");
      }),
    ).rejects.toThrow(/access denied/);
  });
});

describe("native messaging frames", () => {
  it("round-trips a message as a little-endian length and UTF-8 JSON", () => {
    const frame = encodeNativeMessage({ type: "ascend.discover", note: "é" });
    const body = new TextEncoder().encode(JSON.stringify({ type: "ascend.discover", note: "é" }));
    expect(new DataView(frame.buffer).getUint32(0, true)).toBe(body.length);
    expect(decodeNativeMessages(frame)).toEqual({
      messages: [{ type: "ascend.discover", note: "é" }],
      rest: new Uint8Array(0),
    });
  });

  it("keeps a partial frame for the next chunk", () => {
    const frame = encodeNativeMessage({ type: "x" });
    const first = decodeNativeMessages(frame.subarray(0, 6));
    expect(first.messages).toEqual([]);
    const joined = new Uint8Array([...first.rest, ...frame.subarray(6)]);
    expect(decodeNativeMessages(joined).messages).toEqual([{ type: "x" }]);
  });
});

describe("native host discovery", () => {
  it("looks in the dev config directory before the production one", () => {
    expect(candidateConfigDirectories({ APPDATA: "C:\\AppData" }, "win32", "C:\\Users\\me")).toEqual([
      path.join("C:\\AppData", "ascend-dev"),
      path.join("C:\\AppData", "ascend"),
    ]);
    expect(candidateConfigDirectories({ ASCEND_CONFIG_DIR: "/x" }, "linux", "/home/me")).toEqual(["/x"]);
  });

  it("refuses anything but a discover request, and a foreign caller", async () => {
    expect(await answerNativeMessage({ type: "other" }, { configDirs: [], callerOrigin: undefined })).toEqual({
      type: "error",
      error: "unsupported_message",
    });
    expect(
      await answerNativeMessage(
        { type: NATIVE_DISCOVER },
        { configDirs: [], callerOrigin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/" },
      ),
    ).toEqual({ type: "error", error: "forbidden_origin" });
  });

  it("reports a Service that is not running", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ascend-native-empty-"));
    try {
      expect(
        await answerNativeMessage(
          { type: NATIVE_DISCOVER },
          { configDirs: [root], callerOrigin: `chrome-extension://${EXTENSION_ID}/` },
        ),
      ).toEqual({ type: "error", error: "service_not_running" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("answers with the port and a minted token, never the CLI credential", async () => {
    const { startService } = await import("../src/server.js");
    const root = await mkdtemp(path.join(tmpdir(), "ascend-native-live-"));
    const service = await startService({
      vault: path.join(root, "vault"),
      configDir: path.join(root, "config"),
      environment: "development",
    });
    try {
      const reply = await answerNativeMessage(
        { type: NATIVE_DISCOVER },
        { configDirs: [path.join(root, "config")], callerOrigin: `chrome-extension://${EXTENSION_ID}/` },
      );
      expect(reply).toMatchObject({ type: NATIVE_DISCOVER_RESPONSE, port: service.server.port });
      expect((reply as { token: string }).token).not.toBe(service.token);
    } finally {
      await service.stop();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("the installed launcher answers a framed discover over stdio, as a browser runs it", async () => {
    const { startService } = await import("../src/server.js");
    const root = await mkdtemp(path.join(tmpdir(), "ascend-native-stdio-"));
    const configDir = path.join(root, "config");
    const service = await startService({ vault: path.join(root, "vault"), configDir, environment: "development" });
    try {
      const manifestPath = await installNativeHost(configDir, { directories: [], registryKeys: [] }, async () => {});
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { path: string };
      const origin = `chrome-extension://${EXTENSION_ID}/`;
      // Chrome on Windows starts a .cmd host through cmd.exe, origin first.
      const argv =
        process.platform === "win32"
          ? ["cmd", "/d", "/s", "/c", manifest.path, origin, "--parent-window=0"]
          : [manifest.path, origin];
      const child = Bun.spawn(argv, {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
        env: { ...process.env, ASCEND_CONFIG_DIR: configDir },
      });
      child.stdin.write(encodeNativeMessage({ type: NATIVE_DISCOVER }));
      await child.stdin.flush();
      const output = new Uint8Array(await new Response(child.stdout).arrayBuffer());

      const { messages, rest } = decodeNativeMessages(output);
      expect(messages).toEqual([{ type: NATIVE_DISCOVER_RESPONSE, port: service.server.port, token: expect.any(String) }]);
      // Nothing but the frame reached stdout.
      expect(rest.length).toBe(0);
      expect(await child.exited).toBe(0);
    } finally {
      await service.stop();
      await rm(root, { recursive: true, force: true });
    }
  });
});
