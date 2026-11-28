import { homedir } from "node:os";
import path from "node:path";
import {
  EXTENSION_ORIGIN,
  NATIVE_DISCOVER,
  NATIVE_DISCOVER_RESPONSE,
  type DiscoveryResponse,
} from "@ascend/shared";
import { isProcessRunning, readLock, readToken } from "./lock.js";

/**
 * The native messaging host's logic, kept apart from its stdin/stdout loop in
 * `native-host.ts` so tests can drive it (ADR-0019).
 *
 * Chromium speaks to a native host in frames: a 32-bit length in native byte
 * order (little-endian on every platform Ascend runs on), then that many bytes
 * of UTF-8 JSON. It is not newline-delimited; a host that reads lines never
 * sees a message.
 */

/** Encodes one message as a native messaging frame. */
export function encodeNativeMessage(message: unknown): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify(message));
  const frame = new Uint8Array(4 + body.length);
  new DataView(frame.buffer).setUint32(0, body.length, true);
  frame.set(body, 4);
  return frame;
}

/**
 * Splits the complete frames off the front of `buffer`. `rest` holds a partial
 * frame still arriving, to be prefixed to the next chunk. A frame whose body is
 * not JSON decodes to `undefined` rather than throwing, so the host can answer
 * it with an error instead of dying silently.
 */
export function decodeNativeMessages(buffer: Uint8Array): { messages: unknown[]; rest: Uint8Array } {
  const messages: unknown[] = [];
  let offset = 0;
  while (buffer.length - offset >= 4) {
    const length = new DataView(buffer.buffer, buffer.byteOffset + offset, 4).getUint32(0, true);
    if (buffer.length - offset - 4 < length) break;
    const body = new TextDecoder().decode(buffer.subarray(offset + 4, offset + 4 + length));
    try {
      messages.push(JSON.parse(body));
    } catch {
      messages.push(undefined);
    }
    offset += 4 + length;
  }
  return { messages, rest: buffer.slice(offset) };
}

/** An answer the extension can branch on; `error` codes are stable. */
export type NativeHostReply =
  | DiscoveryResponse
  | { type: "error"; error: "unsupported_message" | "service_not_running" | "forbidden_origin" | "handshake_failed" };

/**
 * Where a Service's lock may be: the dev config directory first, because a
 * developer running both wants the extension on the one they are working on.
 * `ASCEND_CONFIG_DIR` overrides the search, for a Service started with
 * `--config-dir`.
 */
export function candidateConfigDirectories(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string[] {
  if (env.ASCEND_CONFIG_DIR) return [env.ASCEND_CONFIG_DIR];
  if (platform === "win32") {
    const appData = env.APPDATA ?? path.join(home, "AppData", "Roaming");
    return [path.join(appData, "ascend-dev"), path.join(appData, "ascend")];
  }
  if (platform === "darwin") {
    const support = path.join(home, "Library", "Application Support");
    return [path.join(support, "ascend-dev"), path.join(support, "ascend")];
  }
  return [path.join(home, ".config", "ascend-dev"), path.join(home, ".config", "ascend")];
}

/** What the host needs from the outside world, passed in so tests can supply it. */
export interface DiscoverOptions {
  configDirs: string[];
  /** The caller's origin, which Chromium passes as the host's first argument. */
  callerOrigin: string | undefined;
  fetch?: typeof fetch;
}

/**
 * Answers one message from the extension. For `ascend.discover` it finds the
 * running Service from its lock, then asks that Service, with the CLI
 * credential, to mint a one-time handshake token. The extension receives the
 * port and that token; the long-lived CLI credential never leaves this process.
 *
 * The operating system already refuses any extension the host manifest does
 * not list, so the origin check is a second lock on the same door, not the
 * only one.
 */
export async function answerNativeMessage(message: unknown, options: DiscoverOptions): Promise<NativeHostReply> {
  const type = typeof message === "object" && message !== null ? (message as { type?: unknown }).type : undefined;
  if (type !== NATIVE_DISCOVER) return { type: "error", error: "unsupported_message" };
  if (options.callerOrigin !== undefined && options.callerOrigin.replace(/\/$/, "") !== EXTENSION_ORIGIN) {
    return { type: "error", error: "forbidden_origin" };
  }
  for (const configDir of options.configDirs) {
    const lock = await readLock(configDir).catch(() => undefined);
    if (!lock || (lock.pid !== undefined && !isProcessRunning(lock.pid))) continue;
    const cliToken = await readToken(configDir).catch(() => undefined);
    if (!cliToken) continue;
    try {
      const response = await (options.fetch ?? fetch)(`http://127.0.0.1:${lock.port}/api/handshake/token`, {
        method: "POST",
        headers: { "x-ascend-token": cliToken },
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok) return { type: "error", error: "handshake_failed" };
      const body = (await response.json()) as { token?: unknown };
      if (typeof body.token !== "string") return { type: "error", error: "handshake_failed" };
      return { type: NATIVE_DISCOVER_RESPONSE, port: lock.port, token: body.token };
    } catch {
      // A lock left by a Service that died without clearing it: try the next.
      continue;
    }
  }
  return { type: "error", error: "service_not_running" };
}
