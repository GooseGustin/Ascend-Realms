import { homedir } from "node:os";
import path from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import type { Environment, ServiceConfig } from "@ascend/shared";

export const LOG_ROTATION_BYTES = 5 * 1024 * 1024;
export const LOG_ROTATIONS = 3;

function standardApplicationDirectory(product: string): string {
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA ?? path.join(homedir(), "AppData", "Roaming"), product);
  }
  if (process.platform === "darwin") {
    return path.join(homedir(), "Library", "Application Support", product);
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), product);
}

export function getEnvironment(explicitEnvironment?: string): Environment {
  const value = explicitEnvironment ?? process.env.ASCEND_ENV;
  return value === "dev" || value === "development" ? "development" : "production";
}

export function getConfigDir(
  environment: Environment = getEnvironment(),
  override: string | undefined = process.env.ASCEND_CONFIG_DIR,
): string {
  const product = environment === "development" ? "ascend-dev" : "ascend";
  return path.resolve(override ?? standardApplicationDirectory(product));
}

export function getConfigPath(configDir: string): string {
  return path.join(configDir, "config.json");
}

export async function ensureDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
}

async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, "utf8")) as T;
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function readConfig(configDir: string): Promise<ServiceConfig> {
  const config = await readJsonFile<ServiceConfig>(getConfigPath(configDir));
  if (!config) {
    return { environment: getEnvironment(), vault: "", portPreferences: [] };
  }

  const environment = config.environment === "development" ? "development" : "production";
  const vault = typeof config.vault === "string" ? path.resolve(config.vault) : "";
  const portPreferences = Array.isArray(config.portPreferences)
    ? config.portPreferences.filter(
        (port): port is number =>
          typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535,
      )
    : [];

  return { environment, vault, portPreferences };
}

export async function writeConfig(configDir: string, config: ServiceConfig): Promise<void> {
  await ensureDirectory(configDir);
  const filePath = getConfigPath(configDir);
  const temporaryPath = `${filePath}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await rename(temporaryPath, filePath);
}

export async function resolveVaultPath(
  explicitVault: string | undefined,
  config: ServiceConfig,
): Promise<string> {
  const candidate = explicitVault ?? process.env.ASCEND_VAULT ?? config.vault;
  if (!candidate) {
    throw new Error("No vault selected. Run `ascend --vault <path>` to establish one.");
  }
  return path.resolve(candidate);
}

export async function getConfigValue(configDir: string, keyPath: string): Promise<unknown> {
  const config = await readConfig(configDir);
  const segments = keyPath.split(".");
  let value: unknown = config;
  for (const segment of segments) {
    if (!segment || typeof value !== "object" || value === null || !(segment in value)) {
      throw new Error(`Configuration key not found: ${keyPath}`);
    }
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

export async function setConfigValue(
  configDir: string,
  keyPath: string,
  value: string,
): Promise<void> {
  const config = await readConfig(configDir);
  const segments = keyPath.split(".");
  const leaf = segments.pop();
  if (!leaf) throw new Error("Configuration key is required");

  const next = { ...config } as Record<string, unknown>;
  let cursor = next;
  for (const segment of segments) {
    const current = cursor[segment];
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      cursor[segment] = {};
    }
    cursor = cursor[segment] as Record<string, unknown>;
  }

  let parsed: unknown = value;
  try {
    parsed = JSON.parse(value);
  } catch {
    // Plain strings are the useful default for configuration values.
  }
  cursor[leaf] = parsed;

  await writeConfig(configDir, {
    environment: config.environment,
    vault: config.vault,
    portPreferences: config.portPreferences,
  } as ServiceConfig);
}

export function getCacheDirectory(configDir: string, environment: Environment): string {
  return path.join(configDir, environment === "development" ? ".ascend-dev" : ".ascend");
}

export function getDatabasePath(configDir: string, environment: Environment): string {
  return path.join(getCacheDirectory(configDir, environment), "ascend.sqlite");
}
