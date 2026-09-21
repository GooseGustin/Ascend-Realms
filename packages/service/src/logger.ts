import { appendFile, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { ensureDirectory, LOG_ROTATION_BYTES, LOG_ROTATIONS } from "./config.js";

function safeMessage(message: string): string {
  return message.replace(/token=[^\s&]+/gi, "token=[redacted]").replace(/\b\d{8,}\b/g, "[number]");
}

export class ServiceLogger {
  private readonly logPath: string;

  constructor(configDir: string) {
    this.logPath = path.join(configDir, "logs", "service.log");
  }

  async log(level: "info" | "warn" | "error", message: string): Promise<void> {
    await ensureDirectory(path.dirname(this.logPath));
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${safeMessage(message)}\n`;
    await appendFile(this.logPath, line, "utf8");
    await this.rotateIfNeeded();
  }

  async tail(lineCount: number): Promise<string> {
    try {
      const contents = await readFile(this.logPath, "utf8");
      return contents.split(/\r?\n/).slice(-Math.max(1, lineCount)).join("\n");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  private async rotateIfNeeded(): Promise<void> {
    try {
      const size = (await stat(this.logPath)).size;
      if (size < LOG_ROTATION_BYTES) return;
      await rename(this.logPath, `${this.logPath}.1`);
      for (let index = LOG_ROTATIONS - 1; index >= 1; index -= 1) {
        const source = `${this.logPath}.${index}`;
        const destination = `${this.logPath}.${index + 1}`;
        try {
          await rename(source, destination);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      await rm(`${this.logPath}.1`, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
