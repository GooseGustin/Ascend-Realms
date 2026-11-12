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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeLock(configDir: string, info: ServiceInfo): Promise<void> {
  await ensureDirectory(configDir);
  const lockPath = getLockPath(configDir);
  const temporaryPath = `${lockPath}.tmp`;
  const lockFile: LockFile = {
    ...info,
    tokenHash: hashToken(info.token),
  };
  await writeFile(temporaryPath, `${JSON.stringify(lockFile, null, 2)}\n`, "utf8");
  await rename(temporaryPath, lockPath);
  
  // Also store token in a separate file for CLI access (SEC-006: token not in lock file)
  const tokenPath = getTokenPath(configDir);
  const tokenTmpPath = `${tokenPath}.tmp`;
  await writeFile(tokenTmpPath, info.token, "utf8");
  await rename(tokenTmpPath, tokenPath);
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

export async function readToken(configDir: string): Promise<string | undefined> {
  const tokenPath = getTokenPath(configDir);
  try {
    return await readFile(tokenPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function verifyToken(configDir: string, token: string): Promise<boolean> {
  const lock = await readLock(configDir);
  if (!lock) return false;
  return hashToken(token) === lock.tokenHash;
}
