import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

let root: string;
let configDir: string;
let vault: string;

const cli = path.join(import.meta.dirname, "..", "src", "cli.ts");

function args(command: string): string[] {
  return [process.execPath, cli, command, `--config-dir=${configDir}`, "--environment=development", `--vault=${vault}`];
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ascend-cli-start-"));
  configDir = path.join(root, "config");
  vault = path.join(root, "vault");
});

afterEach(async () => {
  const stop = Bun.spawn(args("stop"), { stdout: "ignore", stderr: "ignore" });
  await stop.exited;
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

test("start returns promptly with a piped stdout, prints the bound port and never the token (#61)", async () => {
  // stdout is a pipe here, exactly like `bun run start | tail`.
  const proc = Bun.spawn(args("start"), { stdout: "pipe", stderr: "pipe" });
  const timeout = setTimeout(() => proc.kill(), 20_000);
  const [output] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  clearTimeout(timeout);

  const token = (await readFile(path.join(configDir, "service.token"), "utf8")).trim();
  expect(token.length).toBeGreaterThan(0);
  expect(output).not.toContain(token);
  expect(output).not.toContain("tokenHash");

  const json = output.slice(output.indexOf("{"));
  const printed = JSON.parse(json) as { port: number; pid: number };
  expect(printed.port).toBeGreaterThan(0);
  expect(printed).not.toHaveProperty("token");
}, 30_000);

test("a start with an explicit --config-dir never writes the browser's native host registry", async () => {
  const query = async (): Promise<string> => {
    const proc = Bun.spawn(
      ["reg", "query", "HKCU\Software\Google\Chrome\NativeMessagingHosts\ascend_realms.native_host", "/ve"],
      { stdout: "pipe", stderr: "ignore" },
    );
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    return text;
  };
  if (process.platform !== "win32") return;
  const before = await query();
  const proc = Bun.spawn(args("start"), { stdout: "pipe", stderr: "pipe" });
  const timeout = setTimeout(() => proc.kill(), 20_000);
  await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  clearTimeout(timeout);
  expect(await query()).toBe(before);
  expect(before).not.toContain(root);
}, 30_000);

test("stop ends the Service process, not just its port (#170)", async () => {
  const proc = Bun.spawn(args("start"), { stdout: "pipe", stderr: "pipe" });
  const [output] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  const { pid } = JSON.parse(output.slice(output.indexOf("{"))) as { pid: number };
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  expect(alive()).toBe(true);

  const stop = Bun.spawn(args("stop"), { stdout: "pipe", stderr: "pipe" });
  await stop.exited;

  // `stop` waits for the process, so it is gone by the time the command returns.
  expect(alive()).toBe(false);
}, 40_000);
