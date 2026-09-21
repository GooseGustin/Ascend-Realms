/**
 * Development launcher.
 *
 * Starts the Service in development mode, waits for it to report its random
 * loopback port, then starts Vite with that port in the environment so its
 * `/api` proxy targets the right place. See IMPLEMENTATION.md section 1.
 */
const vault = process.env.ASCEND_VAULT ?? new URL("../dev-vault", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const service = Bun.spawn(["bun", "run", "packages/service/src/cli.ts", "--dev", "--vault", vault], {
  env: { ...process.env, ASCEND_ENV: "dev" },
  stdout: "pipe",
  stderr: "inherit",
});

let vite: Bun.Subprocess | undefined;

const shutdown = () => {
  vite?.kill();
  service.kill();
  process.exit(0);
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

const decoder = new TextDecoder();
let buffered = "";
let started = false;

for await (const chunk of service.stdout) {
  const text = decoder.decode(chunk);
  process.stdout.write(text);
  if (started) continue;

  buffered += text;
  const port = buffered.match(/ASCEND_DEV_PORT=(\d+)/)?.[1]
    ?? buffered.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  if (!port) continue;

  started = true;
  console.log(`\nService on ${port} — starting Vite on http://127.0.0.1:5173\n`);
  vite = Bun.spawn(["bun", "run", "--cwd", "packages/app", "dev"], {
    env: { ...process.env, ASCEND_DEV_PORT: port },
    stdout: "inherit",
    stderr: "inherit",
  });
}

if (!started) {
  console.error("Service exited before reporting a port.");
  process.exit(1);
}

await service.exited;
shutdown();
