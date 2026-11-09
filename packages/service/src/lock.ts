import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Environment, ServiceInfo } from "@ascend/shared";
import { ensureDirectory } from "./config.js";

export class ServiceAlreadyRunningError extends Error {
  constructor(public readonly info: ServiceInfo) {
    super(`Ascend Service is already running on port ${info.port} for ${info.vault}`);
  }
}

export interface LockFile extends ServiceInfo {}

export async function readLock(configDir: string): Promise<LockFile | undefined> {
  const lockPath = getLockPath(configDir);
  try {
    const value = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockFile>;
    if (
      typeof value.pid !== "number" ||
      typeof value.port !== "number" ||
      typeof value.vault !== "string"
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
  await writeFile(temporaryPath, `${JSON.stringify(info, null, 2)}\n`, "utf8");
  await rename(temporaryPath, lockPath);
}

export async function clearLock(configDir: string, expectedPid?: number): Promise<void> {
  const lock = await readLock(configDir);
  if (!lock || expectedPid === undefined || lock.pid !== expectedPid) return;
  await rm(getLockPath(configDir), { force: true });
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
    throw new ServiceAlreadyRunningError(existing);
  }
  await writeLock(configDir, info);
}

export function getLockPath(configDir: string): string {
  return path.join(configDir, "service.lock");
}
