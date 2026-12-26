import { chmod, rename, rm, writeFile } from "node:fs/promises";
import { compareVersions } from "@ascend/shared";
import { CHECKSUMS_ASSET, parseChecksums, sha256Hex, targetFor } from "./release.js";

/**
 * `ascend update` (issue #165). It runs only when the user types it: nothing
 * in the Service polls the feed.
 *
 * The newest release is found without GitHub's API. The API allows only 60
 * unauthenticated requests an hour per IP address, so a shared network could
 * not even check (#174). Instead `releases/latest` on the website answers with
 * a redirect to `/releases/tag/vX.Y.Z`, and the files are fetched from
 * `releases/download/<tag>/`; neither is limited that way. Both addresses are
 * constants here so a test can point elsewhere and a fork can change them in
 * one place.
 */
export const UPDATE_LATEST_URL = "https://github.com/GooseGustin/Ascend-Realms/releases/latest";

/** Where a release's files live; the tag and the file name follow. */
export const UPDATE_DOWNLOAD_BASE = "https://github.com/GooseGustin/Ascend-Realms/releases/download";

/** What the update needs from the outside, so a test runs it without a network or a real binary. */
export interface UpdateDeps {
  /** `redirect: "manual"` returns a redirect as the answer instead of following it. */
  fetch: (url: string, options?: { redirect?: "manual" | "follow" }) => Promise<Response>;
  platform: string;
  arch: string;
  /** The binary to replace. */
  executable: string;
  currentVersion: string;
  /** Overrides {@link UPDATE_LATEST_URL}. */
  feedUrl?: string;
  /** Overrides {@link UPDATE_DOWNLOAD_BASE}. */
  downloadBase?: string;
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

/** A plain-words reason for a failed request, naming the limit when GitHub is applying one. */
export function describeFailure(response: Response, what: string): string {
  if (response.status === 403 || response.status === 429) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfter = Number(response.headers.get("retry-after"));
    const when = Number.isFinite(reset) && reset > 0
      ? ` Try again after ${new Date(reset * 1000).toLocaleTimeString()}.`
      : Number.isFinite(retryAfter) && retryAfter > 0
        ? ` Try again in ${Math.ceil(retryAfter / 60)} minute(s).`
        : " Try again in a little while.";
    return `GitHub is limiting requests from this address, so ${what} was refused (${response.status}).${when}`;
  }
  return `${what} failed (${response.status}).`;
}

async function request(
  deps: UpdateDeps,
  url: string,
  options?: { redirect?: "manual" | "follow" },
): Promise<Response> {
  try {
    return await deps.fetch(requireHttps(url), options);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Refusing")) throw error;
    throw new Error(
      `Could not reach ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}. Check the connection and try again.`,
    );
  }
}

/** The newest release's tag, read from where `releases/latest` redirects to. */
async function latestTag(deps: UpdateDeps): Promise<string> {
  const latest = deps.feedUrl ?? UPDATE_LATEST_URL;
  const response = await request(deps, latest, { redirect: "manual" });
  if (response.status === 404) throw new Error("No release has been published yet.");
  const location = response.headers.get("location");
  if (response.status < 300 || response.status >= 400 || !location) {
    throw new Error(describeFailure(response, "asking for the latest release"));
  }
  const match = /\/releases\/tag\/(v?\d+\.\d+\.\d+[^/?#]*)$/.exec(new URL(location, latest).pathname);
  if (!match) throw new Error(`The latest release address did not name a version (${location}).`);
  return decodeURIComponent(match[1] as string);
}

/**
 * Asks the website for the newest release and, if it is newer than this
 * binary, finds this machine's asset and its expected checksum. Changes nothing.
 */
export async function checkForUpdate(deps: UpdateDeps): Promise<UpdateCheck> {
  const target = targetFor(deps.platform, deps.arch);
  if (!target) throw new Error(`No release is published for ${deps.platform} ${deps.arch}`);
  const tag = await latestTag(deps);
  const version = tag.replace(/^v/, "");
  if (compareVersions(version, deps.currentVersion) <= 0) return { status: "up-to-date", version };

  const base = `${deps.downloadBase ?? UPDATE_DOWNLOAD_BASE}/${encodeURIComponent(tag)}`;
  const sumsResponse = await request(deps, `${base}/${CHECKSUMS_ASSET}`);
  if (sumsResponse.status === 404) throw new Error(`Release ${tag} has no ${CHECKSUMS_ASSET}`);
  if (!sumsResponse.ok) throw new Error(describeFailure(sumsResponse, "reading the checksums"));
  const checksum = parseChecksums(await sumsResponse.text()).get(target.asset);
  if (!checksum) throw new Error(`${CHECKSUMS_ASSET} has no entry for ${target.asset}`);
  return { status: "available", version, asset: target.asset, url: requireHttps(`${base}/${target.asset}`), checksum };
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
  const response = await request(deps, found.url);
  if (!response.ok) throw new Error(describeFailure(response, "the download"));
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
