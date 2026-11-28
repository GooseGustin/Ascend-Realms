# @ascend/extension

The MV3 extension for Chrome and Edge (Stage 2, `DESIGN.md` §15). So far it does three things.
The tracer from issue #10 finds the Service through native messaging (ADR-0019), opens the
WebSocket and sends a heartbeat every 20 seconds; the app's top bar shows
"Extension connected: Chrome, Edge". Issue #21 shows Reminders and "Dungeon ended" notices as
browser notifications (see "Notices" below). Issue #12 enforces a Dungeon's Hard Blocks (see
"Hard Blocks" below). The side panel comes in a later ticket and builds on this connection.

## Hard Blocks

While a Dungeon with a Preset runs, the Preset's Hard Blocks do not load in any browser that has
the extension.

1. When a run starts, moves its end time or ends, the Service pushes `blocking.rules` to every
   socket. The payload is the whole rule set, never a change. The rules are the ones the Dungeon
   fixed at start with the one resolver in `@ascend/shared`.
2. On every connection the extension also sends the `blocking.rules` command. A browser that was
   offline, suspended or restarted catches up without the event it missed.
3. `src/rules.ts` (`compileRules`) turns the rules and the time into `declarativeNetRequest`
   dynamic rules. `src/enforcer.ts` stores the last rules in `chrome.storage.local` and applies
   the compiler's output. `background.ts` only hands both of them the browser.
4. A Hard Block page load is redirected to `blocked.html`, which names the site and reports the
   load. The worker keeps the count in storage and sends it as `blocking.attempts { runId, count }`.
   The Service adds it to the run, and the Session records it as `Blocked attempts`.
5. Chrome keeps dynamic rules across worker suspension and browser restarts. If the Service goes
   away, the rules stay in force until the run's end time. An alarm at that time wakes the worker,
   and the compiler then returns no rules.

`requestDomains` also matches subdomains, so a Hard Block on `google.com` covers
`mail.google.com`. "Allowed now" is compiled as allow rules that outrank the run's blocks, so an
allowlisted `docs.google.com` still loads. Soft Blocks are not compiled yet (issue #13), so a Soft
Block site loads until then. If Chrome refuses the rules, the extension sends `blocking.failed`,
and the Service pushes it to the app as an event.

One dispatch in `src/connection.ts` serves both features: a reply settles the command it
answers, `notice.show` goes to the notice handler, and every other event goes to `onEvent`.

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
