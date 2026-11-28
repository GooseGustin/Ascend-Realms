# @ascend/extension

The MV3 extension for Chrome and Edge (Stage 2, `DESIGN.md` §15). So far it does two things.
The tracer from issue #10 finds the Service through native messaging (ADR-0019), opens the
WebSocket and sends a heartbeat every 20 seconds; the app's top bar shows
"Extension connected: Chrome, Edge". Issue #21 shows Reminders and "Dungeon ended" notices as
browser notifications (see "Notices" below). Blocking and the side panel come in later tickets
and build on this connection.

## Notices

The Service sends each notice to **one** browser, never all of them, so Chrome and Edge both
connected do not ring twice:

- Every heartbeat says whether a window of this browser has the OS focus, and a window gaining
  focus sends one at once. The Service offers a notice to the browser focused most recently.
- The extension shows it with `chrome.notifications` and answers `notice.ack { id }`. With no
  answer within 10 seconds, or if the socket closes first, the Service offers it to the next
  browser. With no browser left, it waits for the next one to connect, for up to 15 minutes.
- The Service records each delivery in SQLite, so a reconnect or a restart never offers a
  delivered notice again. If the socket closes between the notification showing and the ack
  arriving, the Service offers it again. The extension remembers what it showed in
  `chrome.storage.session` and acknowledges a repeat without showing it twice.
- While the user is looking at an app tab (visible and focused), its toast is the delivery and no
  browser notification is shown. With the app tab in the background, the toast still appears
  there and one browser also shows the notification.

The logic is in `src/notices.ts` and `src/connection.ts`, tested under `bun test`.

## How the connection works

1. `background.ts` calls `chrome.runtime.sendNativeMessage("ascend_realms.native_host", { type: "ascend.discover" })`.
2. The browser starts the native host that `ascend native-host` registered. The host finds the
   running Service from its lock file and spends the CLI credential to mint a **one-time** token
   (`POST /api/handshake/token`). It replies `{ port, token }`. The CLI credential never leaves
   the host.
3. The extension opens `ws://127.0.0.1:<port>/api/ws?token=<token>`. The Service accepts the
   upgrade only when the `Origin` is this extension's fixed `chrome-extension://` origin and the
   token is unspent. Every other extension origin is refused.
4. `extension.heartbeat { browser, version, focused }` goes out on open and every 20 seconds. That traffic
   also keeps the MV3 service worker alive (Chrome 116+).
5. When the socket closes (for example, the Service restarts), the extension discovers again
   after a backoff of 1 s, 2 s, 5 s, 10 s, then 30 s. A 30-second alarm wakes a suspended worker
   to retry.

The logic is in `src/connection.ts` and runs under `bun test` with fakes. `src/background.ts` is
only the Chrome wiring around it.

## Stable ID

The `key` in `manifest.json` fixes the ID to `embmnmbijmnpmfnkjoiejfocimebhocn` in every Chromium
browser. It is `EXTENSION_ID` in `@ascend/shared`. `tests/identity.test.ts` derives the ID from the
key again, so the two cannot drift apart. Only the public key is committed. Nothing here needs
the private key, because the extension is loaded unpacked and never packed.

## Build and load

```sh
bun run --cwd packages/extension build    # writes packages/extension/dist
bun run ascend -- native-host             # (re-)registers the native host for Chrome and Edge
```

The Service also registers the native host on its first foreground run. On Windows that writes
`HKCU\Software\Google\Chrome\NativeMessagingHosts\ascend_realms.native_host` and the matching
`Microsoft\Edge` key. On macOS and Linux it writes a `<name>.json` into each browser's
`NativeMessagingHosts` directory.

Then go to `chrome://extensions` or `edge://extensions`, turn on Developer mode, choose
**Load unpacked** and pick `packages/extension/dist`. The ID shown must be
`embmnmbijmnpmfnkjoiejfocimebhocn`.
