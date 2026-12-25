import {
  answerNativeMessage,
  candidateConfigDirectories,
  decodeNativeMessages,
  encodeNativeMessage,
} from "./native-messaging.js";

/**
 * The native messaging host process (ADR-0019). A browser starts it when the
 * extension calls `chrome.runtime.sendNativeMessage`, writes one framed
 * request to its stdin, and waits for one framed reply on stdout. The host
 * answers and exits; it holds no state of its own.
 *
 * `ascend native-host` bundles this file into a single script beside the host
 * manifest, so it may import freely from the Service's source.
 *
 * Nothing but frames may reach stdout: one stray log line and the browser
 * drops the connection. Diagnostics go nowhere.
 */

/**
 * Serves one request from the browser and returns. A checkout bundles this
 * file and runs it directly; a compiled release has no separate script, so its
 * launcher runs `ascend native-host-run`, which calls this.
 */
export async function runNativeHost(args: string[] = process.argv.slice(2)): Promise<void> {
  // Chromium passes the caller's origin first; on Windows a --parent-window
  // flag follows it.
  const callerOrigin = args.find((arg) => arg.startsWith("chrome-extension://"));

  let pending: Uint8Array = new Uint8Array(0);
  for await (const chunk of Bun.stdin.stream()) {
    const joined = new Uint8Array(pending.length + chunk.length);
    joined.set(pending);
    joined.set(chunk, pending.length);
    const { messages, rest } = decodeNativeMessages(joined);
    pending = rest;
    if (messages.length === 0) continue;
    const reply = await answerNativeMessage(messages[0], {
      configDirs: candidateConfigDirectories(),
      callerOrigin,
    });
    // Awaited, because exiting with the frame still buffered sends the browser
    // half a reply.
    await Bun.write(Bun.stdout, encodeNativeMessage(reply));
    return;
  }
}

if (import.meta.main) {
  await runNativeHost();
  process.exit(0);
}
