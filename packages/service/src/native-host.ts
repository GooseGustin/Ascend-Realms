import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { getConfigDir, getEnvironment } from "./config.js";
import { readLock, readToken } from "./lock.js";

function candidateConfigDirectories(): string[] {
  const home = homedir();
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  const candidates = process.env.ASCEND_CONFIG_DIR
    ? [process.env.ASCEND_CONFIG_DIR]
    : process.platform === "win32"
      ? [
          path.join(appData, "ascend-dev"),
          path.join(appData, "ascend"),
          path.join(home, ".config", "ascend-dev"),
          path.join(home, ".config", "ascend"),
        ]
      : process.platform === "darwin"
        ? [
            path.join(home, "Library", "Application Support", "ascend-dev"),
            path.join(home, "Library", "Application Support", "ascend"),
          ]
        : [path.join(home, ".config", "ascend-dev"), path.join(home, ".config", "ascend")];
  return [...new Set(candidates)];
}

async function findConfigDir(): Promise<string> {
  for (const candidate of candidateConfigDirectories()) {
    if (await readLock(candidate)) return candidate;
  }
  return getConfigDir(getEnvironment());
}

const configDir = await findConfigDir();

function respond(response: unknown): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const request = JSON.parse(trimmed) as { type?: string };
      if (request.type !== "ascend.discover" && request.type !== "discover") {
        respond({ type: "error", error: "unsupported_message" });
        continue;
      }
      const lock = await readLock(configDir);
      if (!lock) {
        respond({ type: "error", error: "service_not_running" });
        continue;
      }
      respond({
        type: "ascend.discover.response",
        port: lock.port,
        token: await readToken(configDir) ?? '',
        vault: lock.vault,
      });
      return;
    } catch (error) {
      respond({ type: "error", error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
}

void main();
