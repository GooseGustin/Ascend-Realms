/**
 * Development launcher.
 *
 * Starts the Service in development mode, waits for it to report its random
 * loopback port, then starts Vite with that port in the environment so its
 * `/api` proxy targets the right place. See IMPLEMENTATION.md section 1.
 *
 * On Windows, killing the child is not enough: bun spawns through a shell, so
 * the Vite process is a grandchild and survives, keeps port 5173, and goes on
 * proxying to a Service that has already exited. The next run then fails with
 * "port in use" and the stale tab shows 502s. We kill the whole process tree.
 */
import { getConfigDir } from "../packages/service/src/config.ts";
import { readToken } from "../packages/service/src/lock.ts";

const vault =
  process.env.ASCEND_VAULT ??
  new URL("../dev-vault", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const service = Bun.spawn(
  ["bun", "run", "packages/service/src/cli.ts", "--dev", "--vault", vault],
  {
    env: { ...process.env, ASCEND_ENV: "dev" },
    stdout: "pipe",
    stderr: "inherit",
  },
);

let vite: Bun.Subprocess | undefined;

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    try {
      Bun.spawnSync(["taskkill", "/pid", String(pid), "/T", "/F"], { stdout: "ignore", stderr: "ignore" });
    } catch {
      // The process may already be gone; nothing to do.
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

let stopped = false;
const shutdown = async () => {
  if (stopped) return;
  stopped = true;
  killTree(vite?.pid);
  if (vite) await vite.exited;
  killTree(service.pid);
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

// Fail loudly rather than starting a Service that Vite will not reach.
const inUse = await fetch("http://127.0.0.1:5173/", { signal: AbortSignal.timeout(500) })
  .then(() => true)
  .catch(() => false);
if (inUse) {
  console.error("Port 5173 is already serving something. Stop it before running dev.");
  killTree(service.pid);
  process.exit(1);
}

const decoder = new TextDecoder();
let buffered = "";
let started = false;

for await (const chunk of service.stdout) {
  const text = decoder.decode(chunk);
  process.stdout.write(text);
  if (started) continue;

  buffered += text;
  const port =
    buffered.match(/ASCEND_DEV_PORT=(\d+)/)?.[1] ??
    buffered.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  if (!port) continue;

  started = true;
  // The Service wrote its CLI credential beside the lock file before it
  // printed the port. Vite's proxy presents it on the handshake alone, because
  // in development Vite serves the document and the app tab has no other way
  // to earn a session: an allowlisted Origin by itself is not a credential.
  const token = await readToken(getConfigDir("development"));
  if (!token) {
    console.error("The Service reported a port but no token was found beside its lock file.");
    killTree(service.pid);
    process.exit(1);
  }
  console.log(`\nService on ${port} — starting Vite on http://127.0.0.1:5173\n`);
  vite = Bun.spawn(["bun", "run", "--cwd", "packages/app", "dev"], {
    env: { ...process.env, ASCEND_DEV_PORT: port, ASCEND_DEV_TOKEN: token },
    stdout: "inherit",
    stderr: "inherit",
  });
}

if (!started) {
  console.error("Service exited before reporting a port.");
  process.exit(1);
}

await service.exited;
await shutdown();
