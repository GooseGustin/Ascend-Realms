/**
 * The extension's identity and the shapes the Service and app share about it.
 *
 * The ID is not chosen: a Chromium browser derives it from the `key` in
 * `packages/extension/manifest.json` (the first 32 hex digits of the SHA-256
 * of the public key, each digit mapped 0–f to a–p). Fixing the key fixes the ID
 * in every Chromium browser and on every reinstall, which is what lets the
 * native host manifest and the Service's `Origin` allowlist name it in advance
 * (ADR-0019). `packages/extension/tests/identity.test.ts` re-derives it from
 * the manifest, so the two cannot drift apart unnoticed.
 */
export const EXTENSION_ID = "embmnmbijmnpmfnkjoiejfocimebhocn";

/** The `Origin` a browser sends for every request the extension makes. */
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/**
 * The name browsers look the native host up by. It is the manifest's `name`,
 * the manifest's file name (`<name>.json`) and the Windows registry key, and the
 * extension passes it to `chrome.runtime.sendNativeMessage`.
 */
export const NATIVE_HOST_NAME = "ascend-realms-native-host";

/** One message type in each direction between the extension and the native host. */
export const NATIVE_DISCOVER = "ascend.discover";
/** The native host's answer to {@link NATIVE_DISCOVER}. */
export const NATIVE_DISCOVER_RESPONSE = "ascend.discover.response";

/**
 * What the native host hands the extension. `token` is a one-time handshake
 * token, spent by the WebSocket upgrade; the CLI credential never leaves the
 * native host.
 */
export interface DiscoveryResponse {
  type: typeof NATIVE_DISCOVER_RESPONSE;
  port: number;
  token: string;
}

/** How often the extension sends `extension.heartbeat`, in milliseconds. */
export const HEARTBEAT_INTERVAL_MS = 20_000;

/**
 * One browser whose extension is connected and has sent a heartbeat recently.
 * Times are ISO strings so the app can show them without knowing the clock.
 */
export interface ExtensionConnection {
  browser: string;
  version: string;
  connectedAt: string;
  lastHeartbeatAt: string;
}
