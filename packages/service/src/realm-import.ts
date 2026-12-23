import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_FILES,
  IMPORT_WARN_BYTES,
  IMPORT_WARN_FILES,
  paletteForName,
  type ImportSkip,
  type RealmImportProgress,
  type RealmImportScan,
} from "@ascend/shared";
import { getConsent, gitCommitAll, type GitContext } from "./git.js";
import { scanVault } from "./indexer.js";
import { OperationError, type OperationContext } from "./operations.js";
import { assertPlainName, vaultNameProblem } from "./vault-path.js";
import { listRealms, realmConfigText, sanitizeName, seedNote, writeFileAtomic } from "./vault.js";


/**
 * Copying a folder from elsewhere on the computer into a new Realm (#113).
 *
 * The source is by design outside the vault, so none of it goes through
 * `vault-path.ts`, which exists to keep requests inside the vault. This module
 * does its own explicit checks on the source (absolute, an existing folder,
 * not the vault or anything around it) and reads it with plain `fs`, never
 * opening it for writing. Every name it would write into the vault is held to
 * the guard's lexical rules by {@link vaultNameProblem}, so a file the guard
 * would refuse later is skipped now, with a reason, rather than created.
 *
 * It is a copy, never a link: nothing here remembers where the folder came
 * from. The copy is built in a temporary folder in the cache directory (which
 * git ignores, and which is on the vault's volume so the final rename is
 * atomic) and renamed into place only when every file arrived, so a failure
 * or a cancel leaves no half-built Realm.
 */

/** Most skipped items the preview lists; the rest are summed in one last row. */
const MAX_LISTED_SKIPS = 1000;
/** Files copied between yields to the event loop, which also drives the Dungeon clock. */
const FILES_PER_CHUNK = 16;
/** Bytes copied between yields, so a few huge files cannot hold the loop either. */
const BYTES_PER_CHUNK = 8 * 1024 * 1024;
/** How many finished jobs stay readable. */
const KEPT_JOBS = 20;
const TEMP_PREFIX = "import-";

/** What an import needs: the vault and its index, plus where temporary copies live and git. */
export interface ImportContext extends OperationContext {
  /** The cache directory; temporary copies are built here, never in the visible vault. */
  cacheDirectory: string;
  git?: GitContext | undefined;
  /** Overrides the size limits; tests lower them so a ceiling can be reached with a few files. */
  limits?: ImportLimits | undefined;
  /** Overrides the file copy; tests use it to make a copy fail or pause. */
  copyFile?: ((source: string, destination: string, mode: number) => Promise<void>) | undefined;
}

/** The soft and hard size limits of an import. */
export interface ImportLimits {
  warnFiles: number;
  warnBytes: number;
  maxFiles: number;
  maxBytes: number;
}

const DEFAULT_LIMITS: ImportLimits = {
  warnFiles: IMPORT_WARN_FILES,
  warnBytes: IMPORT_WARN_BYTES,
  maxFiles: IMPORT_MAX_FILES,
  maxBytes: IMPORT_MAX_BYTES,
};

interface PlannedFile {
  source: string;
  relative: string;
  size: number;
}

/** The result of walking a source folder: the preview, and what a copy would do. */
interface ImportPlan {
  scan: RealmImportScan;
  root: string;
  directories: string[];
  files: PlannedFile[];
}

function refuseSource(message: string): never {
  throw new OperationError("invalid_source", message, 400);
}

const isDrivePath = (value: string) =>
  process.platform !== "win32" || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");

function comparable(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" || process.platform === "darwin" ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(parent: string, child: string): boolean {
  const relative = path.relative(comparable(parent), comparable(child));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Checks the source folder a request names and returns its real path, or
 * throws. It must be absolute, an existing directory, and unrelated to the
 * vault: not the vault, not inside it, and not an ancestor of it (a drive root
 * is an ancestor of every vault on that drive). Links are resolved first, so a
 * shortcut into the vault does not get past a lexical comparison.
 */
export async function resolveImportSource(vault: string, value: unknown): Promise<string> {
  if (typeof value !== "string" || value.trim() === "") refuseSource("Enter the full path of a folder.");
  const given = value.trim();
  if (given.includes("\u0000") || !path.isAbsolute(given) || !isDrivePath(given)) {
    refuseSource("Enter the full path of a folder, starting from the drive or the root, for example C:\\Users\\you\\Notes.");
  }
  const resolved = await realpath(given).catch(() => refuseSource("That folder does not exist."));
  // On Windows a drive root can come back as a bare `C:`, which means "the
  // current folder on drive C" to every later path call. Put the separator back.
  const real = /^[a-zA-Z]:$/.test(resolved) ? `${resolved}${path.sep}` : resolved;
  const info = await stat(real).catch(() => refuseSource("That folder does not exist."));
  if (!info.isDirectory()) refuseSource("That path is a file. Choose a folder.");
  const realVault = await realpath(vault);
  if (isSameOrInside(realVault, real)) {
    refuseSource("That folder is your vault, or inside it. Move or copy it within the app instead.");
  }
  if (isSameOrInside(real, realVault)) {
    refuseSource("That folder contains your vault. Choose a folder that does not.");
  }
  return real;
}

/**
 * Walks the source and decides, file by file, what a copy would bring and what
 * it would leave behind. Nothing is written. The walk stops once it is past
 * the hard ceiling, since the answer is already no, and it yields to the event
 * loop as it goes so a large folder cannot stall the Service.
 */
async function planImport(root: string, limits: ImportLimits = DEFAULT_LIMITS): Promise<ImportPlan> {
  const skipped: ImportSkip[] = [];
  let skippedMore = 0;
  const skip = (relative: string, reason: string) => {
    if (skipped.length < MAX_LISTED_SKIPS) skipped.push({ path: relative, reason });
    else skippedMore += 1;
  };
  const directories: string[] = [];
  const files: PlannedFile[] = [];
  let bytes = 0;
  let refusal: string | undefined;
  let visited = 0;

  const walk = async (directory: string, relativeBase: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (refusal) return;
      visited += 1;
      if (visited % 200 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
      const relative = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      if (entry.name.startsWith(".")) {
        skip(relative, entry.isDirectory() ? "hidden folder (starts with a dot)" : "hidden file (starts with a dot)");
        continue;
      }
      const problem = vaultNameProblem(entry.name);
      if (problem) {
        skip(relative, problem);
        continue;
      }
      // `isSymbolicLink` is also true for a Windows junction. A link is left
      // alone whatever it points at: following one is how a copy escapes the
      // folder the user chose, or loops.
      if (entry.isSymbolicLink()) {
        skip(relative, "shortcut or symbolic link");
        continue;
      }
      if (entry.isDirectory()) {
        directories.push(relative);
        await walk(absolute, relative);
        continue;
      }
      if (!entry.isFile()) {
        skip(relative, "not a regular file");
        continue;
      }
      let size: number;
      try {
        size = (await lstat(absolute)).size;
      } catch {
        skip(relative, "could not be read");
        continue;
      }
      files.push({ source: absolute, relative, size });
      bytes += size;
      if (files.length > limits.maxFiles) {
        refusal = `That folder holds more than ${limits.maxFiles.toLocaleString("en-US")} files, which is more than a Realm can import.`;
      } else if (bytes > limits.maxBytes) {
        refusal = "That folder holds more than 5 GB, which is more than a Realm can import.";
      }
    }
  };
  await walk(root, "");
  if (skippedMore > 0) skipped.push({ path: `…and ${skippedMore} more`, reason: "skipped for the same kinds of reason" });

  const warnings: string[] = [];
  if (!refusal) {
    if (files.length > limits.warnFiles) {
      warnings.push(`This folder holds ${files.length.toLocaleString("en-US")} files. Copying may take a while and make the vault slower.`);
    }
    if (bytes > limits.warnBytes) {
      warnings.push(`This folder is ${Math.round(bytes / 1024 / 1024).toLocaleString("en-US")} MB. Copying may take a while and fill the disk.`);
    }
  }
  const name = path.basename(root) || "Imported folder";
  return {
    scan: { name, files: files.length, bytes, skipped, warnings, refusal, nameError: undefined },
    root,
    directories,
    files,
  };
}

/**
 * Checks the name a new Realm will take, returning it, or throwing. A name
 * already in use is refused rather than suffixed: there is no merge, and a
 * silent "Notes 2" would hide that the user already has a Notes.
 */
async function checkRealmName(vault: string, name: string, busy: Iterable<string> = []): Promise<string> {
  let realm: string;
  try {
    realm = assertPlainName(sanitizeName(name), "Realm");
  } catch {
    throw new OperationError("invalid_name", "That name cannot be used for a Realm. Avoid slashes, colons and a leading dot.", 400);
  }
  const taken = new Set((await readdir(vault)).map((entry) => entry.toLowerCase()));
  for (const reserved of ["core", "projects"]) taken.add(reserved);
  for (const other of busy) taken.add(other.toLowerCase());
  if (taken.has(realm.toLowerCase())) {
    throw new OperationError("realm_exists", `There is already something called "${realm}" in the vault. Choose another name.`, 409);
  }
  return realm;
}

/**
 * The preview: how many files and bytes, what is skipped and why, and any
 * warning, with nothing copied. `name` is the Realm name the user typed, if
 * they have; the answer says whether it is usable so the confirmation screen
 * can refuse it before the button is pressed.
 */
export async function scanImportSource(
  context: ImportContext,
  source: unknown,
  name?: unknown,
): Promise<RealmImportScan> {
  const root = await resolveImportSource(context.vault, source);
  const plan = await planImport(root, context.limits);
  const candidate = typeof name === "string" && name.trim() !== "" ? name : plan.scan.name;
  const nameError = await checkRealmName(context.vault, candidate).then(
    () => undefined,
    (error: unknown) => (error instanceof OperationError ? error.message : "That name cannot be used."),
  );
  return { ...plan.scan, nameError };
}

interface ImportJob {
  progress: RealmImportProgress;
  realm: string;
  cancelled: boolean;
  temp: string;
  /** Settles when the job is over, however it ended. Never rejects. */
  finished: Promise<void>;
}

/** The imports this Service run knows about. Held by the server, passed to the routes. */
export interface ImportRegistry {
  jobs: Map<string, ImportJob>;
}

/** Makes an empty registry. */
export function createImportRegistry(): ImportRegistry {
  return { jobs: new Map() };
}

function snapshot(job: ImportJob): RealmImportProgress {
  return { ...job.progress, notes: [...job.progress.notes] };
}

/** Deletes temporary copies that no running job owns: what a crashed Service left behind. */
export async function sweepImportLeftovers(cacheDirectory: string, registry: ImportRegistry): Promise<void> {
  const live = new Set([...registry.jobs.values()].filter((job) => job.progress.state === "running").map((job) => job.temp));
  const entries = await readdir(cacheDirectory).catch(() => [] as string[]);
  for (const entry of entries) {
    if (!entry.startsWith(TEMP_PREFIX)) continue;
    const full = path.join(cacheDirectory, entry);
    if (!live.has(full)) await rm(full, { recursive: true, force: true }).catch(() => undefined);
  }
}

function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function failureText(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const cause =
    code === "EPERM" || code === "EACCES" ? "permission was denied"
    : code === "EBUSY" ? "a file was in use by another program"
    : code === "ENOSPC" ? "the disk is full"
    : code === "EXDEV" ? "the vault's cache is on another drive"
    : "a file could not be copied";
  return `The copy stopped because ${cause}. Nothing was added to your vault.`;
}

/**
 * Starts copying a folder into a new Realm and returns at once with the job's
 * first progress; poll {@link importProgress} for the rest. The folder is
 * scanned again here rather than trusting the preview, so the ceilings and the
 * path rules hold however the route is called.
 */
export async function startRealmImport(
  context: ImportContext,
  registry: ImportRegistry,
  request: { source: unknown; name?: unknown; purpose?: unknown },
): Promise<RealmImportProgress> {
  const root = await resolveImportSource(context.vault, request.source);
  const running = [...registry.jobs.values()].filter((job) => job.progress.state === "running");
  const plan = await planImport(root, context.limits);
  if (plan.scan.refusal) throw new OperationError("import_too_large", plan.scan.refusal, 413);
  const requested = typeof request.name === "string" && request.name.trim() !== "" ? request.name : plan.scan.name;
  const realm = await checkRealmName(context.vault, requested, running.map((job) => job.realm));
  const purpose = typeof request.purpose === "string" ? request.purpose.trim() : "";

  await mkdir(context.cacheDirectory, { recursive: true });
  await sweepImportLeftovers(context.cacheDirectory, registry);
  const id = randomUUID();
  const temp = path.join(context.cacheDirectory, `${TEMP_PREFIX}${id}`);
  const job: ImportJob = {
    realm,
    cancelled: false,
    temp,
    progress: {
      id,
      state: "running",
      filesCopied: 0,
      filesTotal: plan.files.length,
      bytesCopied: 0,
      bytesTotal: plan.scan.bytes,
      realm: undefined,
      error: undefined,
      notes: [],
    },
    finished: Promise.resolve(),
  };
  registry.jobs.set(id, job);
  job.finished = runImport(context, job, plan, realm, purpose).then(
    () => undefined,
    (error: unknown) => {
      job.progress.state = "failed";
      job.progress.error = error instanceof OperationError ? error.message : failureText(error);
    },
  ).then(async () => {
    // A failed or cancelled copy must leave nothing behind, whatever stopped it.
    if (job.progress.state !== "done") await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    const finished = [...registry.jobs.entries()].filter(([, other]) => other.progress.state !== "running");
    for (const [oldId] of finished.slice(0, Math.max(0, finished.length - KEPT_JOBS))) registry.jobs.delete(oldId);
  });
  return snapshot(job);
}

async function runImport(
  context: ImportContext,
  job: ImportJob,
  plan: ImportPlan,
  realm: string,
  purpose: string,
): Promise<void> {
  const { temp } = job;
  await mkdir(temp, { recursive: true });
  for (const directory of plan.directories) await mkdir(path.join(temp, ...directory.split("/")), { recursive: true });

  let sinceYield = 0;
  let bytesSinceYield = 0;
  for (const file of plan.files) {
    if (job.cancelled) return cancelJob(job);
    const destination = path.join(temp, ...file.relative.split("/"));
    try {
      // `COPYFILE_EXCL` so a name that arrived twice (two spellings of one name
      // on a case-insensitive disk) is not silently overwritten. The source is
      // only ever read.
      await (context.copyFile ?? copyFile)(file.source, destination, constants.COPYFILE_EXCL);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        job.progress.notes.push(`${file.relative} disappeared before it could be copied and was left out.`);
        job.progress.filesTotal -= 1;
        job.progress.bytesTotal -= file.size;
        continue;
      }
      throw error;
    }
    job.progress.filesCopied += 1;
    job.progress.bytesCopied += file.size;
    sinceYield += 1;
    bytesSinceYield += file.size;
    if (sinceYield >= FILES_PER_CHUNK || bytesSinceYield >= BYTES_PER_CHUNK) {
      sinceYield = 0;
      bytesSinceYield = 0;
      await yieldToLoop();
    }
  }
  if (job.cancelled) return cancelJob(job);

  // The Realm's own files. `.realm.md` is always fresh: a copied config would
  // carry another vault's number, theme and widgets. `Tasks.md` is the folder's
  // own when it brought one, and the usual seed otherwise.
  const number = (await listRealms(context.vault)).length + 1;
  await writeFileAtomic(path.join(temp, ".realm.md"), realmConfigText(realm, number, purpose, paletteForName(realm)));
  await seedNote(path.join(temp, "Tasks.md"), "- [ ] Add tasks here.\n");
  await mkdir(path.join(temp, "Projects"), { recursive: true });

  // Checked again at the last moment: the name was free when the copy began,
  // and a copy can take a while. The check and the rename follow each other
  // with nothing awaited between them but the rename itself.
  if (job.cancelled) return cancelJob(job);
  const final = path.join(context.vault, realm);
  const present = await stat(final).then(() => true, () => false);
  if (present) throw new OperationError("realm_exists", `"${realm}" appeared in the vault while the copy ran. Nothing was added.`, 409);
  await rename(temp, final);

  // From here the Realm exists, so nothing below may turn the job into a
  // failure: a problem is reported as a note and the import still counts as done.
  job.progress.realm = realm;
  try {
    await scanVault(context.database, context.vault);
    context.onChange?.([realm]);
    // With git consent the import is one commit of its own; without it nothing
    // extra happens and the next scheduled save carries it, as any edit would.
    const git = context.git;
    if (git && getConsent(git.database) === "granted") {
      const message = `ascend: import Realm ${realm} (${job.progress.filesCopied} files)`;
      const committed = await gitCommitAll(git, message);
      if (!committed.ok) job.progress.notes.push(`The Realm was added, but it was not committed: ${committed.message}`);
    }
  } catch (error) {
    job.progress.notes.push(`The Realm was added, but finishing up failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  job.progress.state = "done";
}

function cancelJob(job: ImportJob): void {
  job.progress.state = "cancelled";
}

/** The progress of an import, or a 404 for one this Service run does not know. */
export function importProgress(registry: ImportRegistry, id: string): RealmImportProgress {
  const job = registry.jobs.get(id);
  if (!job) throw new OperationError("unknown_import", "No such import.", 404);
  return snapshot(job);
}

/**
 * Asks a running import to stop. It stops at the next file, removes the
 * temporary folder and ends as `cancelled`; a copy that already finished is
 * left alone. Resolves once the job is over, so the caller sees the final state.
 */
export async function cancelImport(registry: ImportRegistry, id: string): Promise<RealmImportProgress> {
  const job = registry.jobs.get(id);
  if (!job) throw new OperationError("unknown_import", "No such import.", 404);
  if (job.progress.state === "running") job.cancelled = true;
  await job.finished;
  return snapshot(job);
}

/** Waits for an import to end; for callers that cannot poll. Never rejects. */
export async function importFinished(registry: ImportRegistry, id: string): Promise<RealmImportProgress> {
  const job = registry.jobs.get(id);
  if (!job) throw new OperationError("unknown_import", "No such import.", 404);
  await job.finished;
  return snapshot(job);
}

