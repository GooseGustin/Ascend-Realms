import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Environment, ServiceInfo } from "@ascend/shared";
import { ensureDirectory } from "./config.js";

export class ServiceAlreadyRunningError extends Error {
  constructor(public readonly info: ServiceInfo) {
    super(`Ascend Service is already running on port ${info.port} for ${info.vault}`);
  }
}

export interface LockFile extends Omit<ServiceInfo, "token"> {
  tokenHash: string;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function readLock(configDir: string): Promise<LockFile | undefined> {
  const lockPath = getLockPath(configDir);
  try {
    const value = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockFile>;
    if (
      typeof value.pid !== "number" ||
      typeof value.port !== "number" ||
      typeof value.vault !== "string" ||
      typeof value.tokenHash !== "string"
    ) {
      return undefined;
    }
    return value as LockFile;
  } catch (error) {
    // A momentarily locked or half-written lock reads as absent, not as a crash.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || error instanceof SyntaxError || (code !== undefined && TRANSIENT_FILE_CODES.has(code))) {
      return undefined;
    }
    throw error;
  }
}

/** Error codes Windows raises while another process briefly holds a file we are renaming over or reading. */
const TRANSIENT_FILE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Renames `from` over `to`, retrying briefly on the transient errors Windows
 * raises while a reader holds the destination open (`ascend status`, the
 * native host). Other platforms succeed on the first attempt. On final
 * failure the temporary file is removed so no stale `.tmp` is left behind.
 */
async function renameWithRetry(from: string, to: string, attempts = 20, delayMs = 25): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= attempts || code === undefined || !TRANSIENT_FILE_CODES.has(code)) {
        await rm(from, { force: true }).catch(() => undefined);
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Writes `service.token` and then `service.lock`, each atomically. The lock
 * holds only the token's hash: a plaintext token beside its own hash would make
 * the hash pointless. Clients that need the token read `service.token`. The
 * token goes first so that a visible lock always implies a readable token.
 */
export async function writeLock(configDir: string, info: ServiceInfo): Promise<void> {
  await ensureDirectory(configDir);
  const { token, ...publicInfo } = info;
  const tokenPath = getTokenPath(configDir);
  await writeFile(`${tokenPath}.tmp`, token, "utf8");
  await renameWithRetry(`${tokenPath}.tmp`, tokenPath);

  const lockPath = getLockPath(configDir);
  const lockFile: LockFile = { ...publicInfo, tokenHash: hashToken(token) };
  await writeFile(`${lockPath}.tmp`, `${JSON.stringify(lockFile, null, 2)}\n`, "utf8");
  await renameWithRetry(`${lockPath}.tmp`, lockPath);
}

export async function clearLock(configDir: string, expectedPid?: number): Promise<void> {
  const lock = await readLock(configDir);
  if (!lock || expectedPid === undefined || lock.pid !== expectedPid) return;
  await rm(getLockPath(configDir), { force: true });
  await rm(getTokenPath(configDir), { force: true });
}

export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function acquireLock(configDir: string, info: ServiceInfo): Promise<void> {
  const existing = await readLock(configDir);
  if (existing && existing.pid !== undefined && isProcessRunning(existing.pid)) {
    throw new ServiceAlreadyRunningError({
      ...existing,
      token: "", // Don't expose token
    });
  }
  await writeLock(configDir, info);
}

export function getLockPath(configDir: string): string {
  return path.join(configDir, "service.lock");
}

function getTokenPath(configDir: string): string {
  return path.join(configDir, "service.token");
}

/**
 * Reads the CLI token. A missing, empty (half-written) or momentarily locked
 * file reads as `undefined` instead of throwing, so readers never race the
 * writer; callers already treat `undefined` as "Service not ready".
 */
export async function readToken(configDir: string): Promise<string | undefined> {
  const tokenPath = getTokenPath(configDir);
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const token = (await readFile(tokenPath, "utf8")).trim();
      return token === "" ? undefined : token;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return undefined;
      if (code === undefined || !TRANSIENT_FILE_CODES.has(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  return undefined;
}

export async function verifyToken(configDir: string, token: string): Promise<boolean> {
  const lock = await readLock(configDir);
  if (!lock) return false;
  return hashToken(token) === lock.tokenHash;
}
