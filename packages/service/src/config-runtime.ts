import path from "node:path";
import type { ServiceConfig } from "@ascend/shared";
import { getConfigPath, readConfig, resolveVaultPath, writeConfig } from "./config.js";

export async function loadOrCreateConfig(
  explicitVault: string | undefined,
  environment: "development" | "production",
): Promise<{ configDir: string; config: ServiceConfig; vault: string }> {
  const { getConfigDir } = await import("./config.js");
  const configDir = getConfigDir(environment);
  const config = await readConfig(configDir);
  const vault = await resolveVaultPath(explicitVault, config);
  return { configDir, config: { ...config, vault }, vault };
}

export async function getConfigDirForEnvironment(
  environment: "development" | "production",
): Promise<string> {
  const { getConfigDir } = await import("./config.js");
  return getConfigDir(environment);
}

export async function getOrCreateConfig(
  explicitVault: string | undefined,
  environment: "development" | "production",
): Promise<{ configDir: string; config: ServiceConfig; vault: string }> {
  const result = await loadOrCreateConfig(explicitVault, environment);
  await writeConfig(result.configDir, result.config);
  return result;
}
