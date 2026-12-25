import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { compareVersions } from "@ascend/shared";
import { CHECKSUMS_ASSET, parseChecksums, sha256Hex, targetFor } from "./release.js";

/**
 * `ascend update` (issue #165). It runs only when the user types it: nothing
 * in the Service polls the feed. The feed is GitHub's "latest release"
 * endpoint for the repository, a constant here so a test can point elsewhere
 * and a fork can change it in one line.
 */
export const UPDATE_FEED_URL = "https://api.github.com/repos/GooseGustin/Ascend-Realms/releases/latest";

/** The parts of a GitHub Release this module reads. */
export interface ReleaseFeed {
  tag_name: string;
  assets: { name: string; browser_download_url: string }[];
}

/** What the update needs from the outside, so a test runs it without a network or a real binary. */
export interface UpdateDeps {
  fetch: (url: string) => Promise<Response>;
  platform: string;
  arch: string;
  /** The binary to replace. */
  executable: string;
  currentVersion: string;
  feedUrl?: string;
  log: (line: string) => void;
}

/** What a check found. */
export type UpdateCheck =
  | { status: "up-to-date"; version: string }
  | { status: "available"; version: string; asset: string; url: string; checksum: string };

function requireHttps(url: string): string {
  if (!url.startsWith("https://")) throw new Error(`Refusing to download from a non-HTTPS address: ${url}`);
  return url;
}

async function getJson(deps: UpdateDeps, url: string): Promise<unknown> {
  const response = await deps.fetch(requireHttps(url));
  if (!response.ok) throw new Error(`The release feed answered ${response.status}`);
  return response.json();
}

function readFeed(value: unknown): ReleaseFeed {
  const feed = value as Partial<ReleaseFeed> | null;
  if (!feed || typeof feed.tag_name !== "string" || !Array.isArray(feed.assets)) {
    throw new Error("The release feed was not in the expected shape");
  }
  const assets = feed.assets.filter(
    (asset): asset is ReleaseFeed["assets"][number] =>
      typeof asset?.name === "string" && typeof asset.browser_download_url === "string",
  );
  return { tag_name: feed.tag_name, assets };
}

/**
 * Asks the feed for the newest release and, if it is newer than this binary,
 * finds this machine's asset and its expected checksum. Changes nothing.
 */
export async function checkForUpdate(deps: UpdateDeps): Promise<UpdateCheck> {
  const target = targetFor(deps.platform, deps.arch);
  if (!target) throw new Error(`No release is published for ${deps.platform} ${deps.arch}`);
  const feed = readFeed(await getJson(deps, deps.feedUrl ?? UPDATE_FEED_URL));
  const version = feed.tag_name.replace(/^v/, "");
  if (compareVersions(version, deps.currentVersion) <= 0) return { status: "up-to-date", version };

  const asset = feed.assets.find((candidate) => candidate.name === target.asset);
  const sums = feed.assets.find((candidate) => candidate.name === CHECKSUMS_ASSET);
  if (!asset || !sums) throw new Error(`Release ${feed.tag_name} has no ${asset ? CHECKSUMS_ASSET : target.asset}`);
  const sumsResponse = await deps.fetch(requireHttps(sums.browser_download_url));
  if (!sumsResponse.ok) throw new Error(`Could not read the checksums (${sumsResponse.status})`);
  const checksum = parseChecksums(await sumsResponse.text()).get(target.asset);
  if (!checksum) throw new Error(`${CHECKSUMS_ASSET} has no entry for ${target.asset}`);
  return { status: "available", version, asset: target.asset, url: requireHttps(asset.browser_download_url), checksum };
}

/**
 * Downloads the new binary, checks it against the published checksum, and
 * swaps it in for `deps.executable`. The old binary is renamed aside first,
 * which also works for a running Windows executable that cannot be
 * overwritten, and is put back if the swap fails.
 */
export async function downloadAndReplace(
  deps: UpdateDeps,
  found: Extract<UpdateCheck, { status: "available" }>,
): Promise<void> {
  const response = await deps.fetch(found.url);
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const actual = sha256Hex(bytes);
  if (actual !== found.checksum) {
    throw new Error(`Checksum mismatch for ${found.asset}: expected ${found.checksum}, got ${actual}. Nothing was changed.`);
  }

  const staged = `${deps.executable}.new`;
  const parked = `${deps.executable}.old`;
  await writeFile(staged, bytes);
  await chmod(staged, 0o755);
  await rm(parked, { force: true }).catch(() => undefined);
  await rename(deps.executable, parked);
  try {
    await rename(staged, deps.executable);
  } catch (error) {
    await rename(parked, deps.executable);
    await rm(staged, { force: true }).catch(() => undefined);
    throw error;
  }
  // A running Windows executable keeps its file open, so this may fail; the
  // next update removes the leftover.
  await rm(parked, { force: true }).catch(() => undefined);
}
