import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { ASCEND_VERSION, compareVersions, relateVersions, versionMessage } from "@ascend/shared";
import { applySchema, migrateDatabase } from "../src/migrate";
import { parseChecksums, RELEASE_TARGETS, sha256Hex, targetFor } from "../src/release";
import {
  checkForUpdate,
  downloadAndReplace,
  installStaged,
  stageUpdate,
  UPDATE_DOWNLOAD_BASE,
  UPDATE_LATEST_URL,
  type UpdateDeps,
} from "../src/update";
import { serviceStatus } from "../src/operations";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-update-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const NEW_BINARY = new TextEncoder().encode("new binary");

const DOWNLOADS = "https://example.test/dl";

function feedFetch(options: { tag?: string; checksum?: string; body?: Uint8Array; omitSums?: boolean } = {}) {
  const asset = targetFor("linux", "x64")?.asset ?? "";
  const tag = options.tag ?? "v9.0.0";
  const checksum = options.checksum ?? sha256Hex(options.body ?? NEW_BINARY);
  const requested: string[] = [];
  const fetcher = async (url: string): Promise<Response> => {
    requested.push(url);
    if (url === "https://example.test/latest") {
      return new Response(null, { status: 302, headers: { location: `https://example.test/releases/tag/${tag}` } });
    }
    if (url === `${DOWNLOADS}/${tag}/SHA256SUMS`) {
      return options.omitSums ? new Response("nope", { status: 404 }) : new Response(`${checksum}  ${asset}
`);
    }
    if (url === `${DOWNLOADS}/${tag}/${asset}`) return new Response((options.body ?? NEW_BINARY).slice().buffer as ArrayBuffer);
    return new Response("nope", { status: 404 });
  };
  return { fetcher, requested };
}

function updateDeps(fetcher: UpdateDeps["fetch"], executable = path.join(root, "ascend")): UpdateDeps {
  return {
    fetch: fetcher,
    platform: "linux",
    arch: "x64",
    executable,
    currentVersion: "0.1.0",
    feedUrl: "https://example.test/latest",
    downloadBase: DOWNLOADS,
    log: () => {},
  };
}

describe("the release's shape", () => {
  it("publishes the four targets the issue names", () => {
    expect(RELEASE_TARGETS.map((target) => `${target.platform}-${target.arch}`)).toEqual([
      "win32-x64",
      "darwin-arm64",
      "darwin-x64",
      "linux-x64",
    ]);
  });

  it("reads sha256sum output, with or without the binary marker", () => {
    const sums = parseChecksums(`${"a".repeat(64)}  one\n${"B".repeat(64)} *two\nnot a line\n`);
    expect(sums.get("one")).toBe("a".repeat(64));
    expect(sums.get("two")).toBe("b".repeat(64));
  });
});

describe("ascend update", () => {
  it("reports up to date when the feed is not newer", async () => {
    const { fetcher } = feedFetch({ tag: "v0.1.0" });
    expect(await checkForUpdate(updateDeps(fetcher))).toEqual({ status: "up-to-date", version: "0.1.0" });
  });

  it("finds the asset and checksum for this machine when the feed is newer", async () => {
    const { fetcher } = feedFetch();
    const found = await checkForUpdate(updateDeps(fetcher));
    expect(found).toMatchObject({ status: "available", version: "9.0.0", asset: "ascend-linux-x64" });
  });

  it("refuses a release that has no checksum file", async () => {
    const { fetcher } = feedFetch({ omitSums: true });
    await expect(checkForUpdate(updateDeps(fetcher))).rejects.toThrow("SHA256SUMS");
  });

  it("replaces the binary when the checksum matches", async () => {
    const executable = path.join(root, "ascend");
    await writeFile(executable, "old binary");
    const { fetcher } = feedFetch();
    const deps = updateDeps(fetcher, executable);
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");

    await downloadAndReplace(deps, found);

    expect(await readFile(executable, "utf8")).toBe("new binary");
  });

  it("changes nothing when the checksum does not match", async () => {
    const executable = path.join(root, "ascend");
    await writeFile(executable, "old binary");
    const { fetcher } = feedFetch({ checksum: "0".repeat(64) });
    const deps = updateDeps(fetcher, executable);
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");

    await expect(downloadAndReplace(deps, found)).rejects.toThrow("Checksum mismatch");

    expect(await readFile(executable, "utf8")).toBe("old binary");
    expect(await Bun.file(`${executable}.new`).exists()).toBe(false);
  });

  it("refuses to download over plain HTTP", async () => {
    const { fetcher } = feedFetch();
    const deps = { ...updateDeps(fetcher), downloadBase: "http://example.test/dl" };
    await expect(checkForUpdate(deps)).rejects.toThrow("non-HTTPS");
  });

  it("never calls the rate-limited API, and the real addresses are on the website", async () => {
    const { fetcher, requested } = feedFetch();
    await checkForUpdate(updateDeps(fetcher));
    expect(requested.some((url) => url.includes("api.github.com"))).toBe(false);
    expect(UPDATE_LATEST_URL.startsWith("https://github.com/")).toBe(true);
    expect(UPDATE_DOWNLOAD_BASE.startsWith("https://github.com/")).toBe(true);
  });

  it("asks for the redirect without following it", async () => {
    const seen: (string | undefined)[] = [];
    const { fetcher } = feedFetch();
    await checkForUpdate(updateDeps(async (url, options) => {
      seen.push(options?.redirect);
      return fetcher(url);
    }));
    expect(seen[0]).toBe("manual");
  });

  it("reads the version from a relative redirect too", async () => {
    const { fetcher } = feedFetch();
    const relative: UpdateDeps["fetch"] = async (url) =>
      url === "https://example.test/latest"
        ? new Response(null, { status: 302, headers: { location: "/releases/tag/v9.1.0" } })
        : fetcher(url.replace("/v9.1.0/", "/v9.0.0/"));
    expect(await checkForUpdate(updateDeps(relative))).toMatchObject({ status: "available", version: "9.1.0" });
  });

  it("is an error, in plain words, when the redirect does not name a version", async () => {
    const elsewhere: UpdateDeps["fetch"] = async () =>
      new Response(null, { status: 302, headers: { location: "https://example.test/login" } });
    await expect(checkForUpdate(updateDeps(elsewhere))).rejects.toThrow("did not name a version");
  });

  it("says no release exists when the address is a 404", async () => {
    const none: UpdateDeps["fetch"] = async () => new Response("", { status: 404 });
    await expect(checkForUpdate(updateDeps(none))).rejects.toThrow("No release has been published yet");
  });

  it("names the rate limit, and when to retry, on a 403", async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    const limited: UpdateDeps["fetch"] = async () =>
      new Response("", { status: 403, headers: { "x-ratelimit-reset": String(reset) } });
    const error = await checkForUpdate(updateDeps(limited)).catch((caught: Error) => caught);
    expect((error as Error).message).toContain("GitHub is limiting requests");
    expect((error as Error).message).toContain("Try again after");
  });

  it("names the limit on a 429 with Retry-After", async () => {
    const limited: UpdateDeps["fetch"] = async () => new Response("", { status: 429, headers: { "retry-after": "120" } });
    await expect(checkForUpdate(updateDeps(limited))).rejects.toThrow("Try again in 2 minute(s)");
  });

  it("says the address could not be reached when the network fails", async () => {
    const offline: UpdateDeps["fetch"] = async () => {
      throw new Error("ENOTFOUND");
    };
    await expect(checkForUpdate(updateDeps(offline))).rejects.toThrow("Could not reach example.test");
  });
});

describe("versions", () => {
  it("compares releases numerically", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
  });

  it("says to update the Service when a client is newer, and ignores patch drift", () => {
    expect(relateVersions("0.1.0", "0.2.0")).toBe("client-newer");
    expect(relateVersions("0.2.0", "0.1.0")).toBe("client-older");
    expect(relateVersions("0.1.0", "0.1.7")).toBe("same");
    expect(versionMessage("0.1.0", "0.2.0", "extension")).toStartWith("Update the Service.");
    expect(versionMessage("0.1.0", "0.2.0", "app")).toStartWith("Update the Service.");
    expect(versionMessage("0.2.0", "0.1.0", "extension")).toStartWith("Update the extension.");
    expect(versionMessage("0.1.0", "0.1.0", "app")).toBeUndefined();
    expect(versionMessage("0.1.0", "garbage", "app")).toBeUndefined();
  });

  it("carries the Service version in the status the app reads", async () => {
    const database = new Database(":memory:");
    await migrateDatabase(database, path.join(import.meta.dirname, "..", "src", "db", "schema"));
    const status = serviceStatus(
      { vault: root, database } as never,
      { port: 1, environment: "production", startedAt: Date.now(), git: undefined } as never,
    );
    database.close();
    expect(status.version).toBe(ASCEND_VERSION);
  });

  it("applies schema files held in memory, as a compiled release does", () => {
    const database = new Database(":memory:");
    const rebuilt = applySchema(database, [
      { name: "002_b.sql", sql: "CREATE TABLE IF NOT EXISTS b(x);" },
      { name: "001_a.sql", sql: "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE IF NOT EXISTS a(x);" },
    ]);
    expect(rebuilt).toBe(true);
    expect(database.query("SELECT value FROM meta WHERE key='schema_version'").get()).toEqual({ value: "002_b.sql" });
    database.close();
  });
});

describe("staging a download (#177)", () => {
  /** A body that delivers `chunks` with `gap` milliseconds between them, then ends or hangs. */
  function body(chunks: Uint8Array[], gap: number, hang = false): ReadableStream<Uint8Array> {
    let index = 0;
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index >= chunks.length) {
          if (hang) await new Promise(() => {});
          controller.close();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, gap));
        controller.enqueue(chunks[index++] as Uint8Array);
      },
    });
  }

  function fetcherFor(stream: () => ReadableStream<Uint8Array>, length?: number): UpdateDeps["fetch"] {
    const asset = targetFor("linux", "x64")?.asset ?? "";
    return async (url) => {
      if (url === "https://example.test/latest") {
        return new Response(null, { status: 302, headers: { location: "https://example.test/releases/tag/v9.0.0" } });
      }
      if (url === `${DOWNLOADS}/v9.0.0/SHA256SUMS`) return new Response(`${sha256Hex(NEW_BINARY)}  ${asset}
`);
      if (url === `${DOWNLOADS}/v9.0.0/${asset}`) {
        return new Response(stream(), length ? { headers: { "content-length": String(length) } } : {});
      }
      return new Response("nope", { status: 404 });
    };
  }

  const halves = (): Uint8Array[] => [NEW_BINARY.slice(0, 4), NEW_BINARY.slice(4)];

  it("finishes a download that takes longer than the stall limit in total but keeps arriving", async () => {
    const executable = path.join(root, "ascend");
    await writeFile(executable, "old binary");
    const deps = { ...updateDeps(fetcherFor(() => body(halves(), 60)), executable), stallMs: 150 };
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");
    const started = Date.now();
    const staged = await stageUpdate(deps, found);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(await readFile(staged, "utf8")).toBe("new binary");
    // Staging alone leaves the installed binary as it was.
    expect(await readFile(executable, "utf8")).toBe("old binary");
    await installStaged(deps, staged);
    expect(await readFile(executable, "utf8")).toBe("new binary");
  });

  it("fails a download that stalls, and changes nothing", async () => {
    const executable = path.join(root, "ascend");
    await writeFile(executable, "old binary");
    const deps = { ...updateDeps(fetcherFor(() => body([NEW_BINARY.slice(0, 4)], 5, true)), executable), stallMs: 80 };
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");
    await expect(stageUpdate(deps, found)).rejects.toThrow("stalled");
    expect(await readFile(executable, "utf8")).toBe("old binary");
    expect(await Bun.file(`${executable}.new`).exists()).toBe(false);
  });

  it("reports progress while it downloads when the size is known", async () => {
    const lines: string[] = [];
    const many = Array.from({ length: 10 }, (_, i) => NEW_BINARY.slice(i, i + 1)).concat([NEW_BINARY.slice(10)]);
    const deps = { ...updateDeps(fetcherFor(() => body(many, 1), NEW_BINARY.length), path.join(root, "ascend")), log: (line: string) => lines.push(line) };
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");
    await stageUpdate(deps, found);
    expect(lines.some((line) => /Downloading .*%/.test(line))).toBe(true);
  });

  it("changes nothing when the staged file does not match the checksum", async () => {
    const executable = path.join(root, "ascend");
    await writeFile(executable, "old binary");
    const { fetcher } = feedFetch({ checksum: "0".repeat(64) });
    const deps = updateDeps(fetcher, executable);
    const found = await checkForUpdate(deps);
    if (found.status !== "available") throw new Error("expected an update");
    await expect(stageUpdate(deps, found)).rejects.toThrow("Checksum mismatch");
    expect(await readFile(executable, "utf8")).toBe("old binary");
    expect(await Bun.file(`${executable}.new`).exists()).toBe(false);
  });
});
