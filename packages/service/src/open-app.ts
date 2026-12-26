/**
 * `ascend open` (issue #180): the way into the app. The Service refuses a page
 * load that carries no credential, and the port changes on every start, so
 * the app cannot be bookmarked. This asks the running Service for a one-time
 * handshake token, the same request the native host makes, and opens the app
 * with it. The token is spent by the first load and never printed.
 */

/** What opening the app needs from the outside, so a test runs it without a Service or a browser. */
export interface OpenAppDeps {
  readLock: () => Promise<{ port: number; pid?: number | undefined } | null | undefined>;
  isRunning: (pid: number) => boolean;
  readToken: () => Promise<string | null | undefined>;
  fetch: (url: string, init: { method: string; headers: Record<string, string> }) => Promise<Response>;
  /** Opens an address in the default browser; false when no browser could be started. */
  openUrl: (url: string) => Promise<boolean>;
  log: (line: string) => void;
}

/** Opens the app in the default browser. Returns whether a tab was opened; says why when not. */
export async function openApp(deps: OpenAppDeps): Promise<boolean> {
  const lock = await deps.readLock();
  if (!lock || (lock.pid !== undefined && !deps.isRunning(lock.pid))) {
    deps.log("Ascend is not running. Start it with `ascend start`, then run `ascend open`.");
    return false;
  }
  const token = await deps.readToken();
  if (!token) {
    deps.log("Could not read the Service's token, so the app cannot be opened from here. Run `ascend stop`, then `ascend start`.");
    return false;
  }
  let once: string;
  try {
    const response = await deps.fetch(`http://127.0.0.1:${lock.port}/api/handshake/token`, {
      method: "POST",
      headers: { "x-ascend-token": token },
    });
    if (!response.ok) throw new Error(`the Service answered ${response.status}`);
    once = ((await response.json()) as { token: string }).token;
  } catch (error) {
    deps.log(`Could not ask the Service for a way in: ${error instanceof Error ? error.message : String(error)}.`);
    return false;
  }
  const opened = await deps.openUrl(`http://127.0.0.1:${lock.port}/?handshake=${encodeURIComponent(once)}`);
  if (!opened) {
    deps.log("No browser could be started from here. Run `ascend open` from a terminal on the desktop.");
    return false;
  }
  deps.log(`Opened the app (Service on port ${lock.port}).`);
  return true;
}
