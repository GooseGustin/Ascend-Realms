# @ascend/extension

The MV3 extension for Chrome and Edge (Stage 2, `DESIGN.md` §15). So far it does three things.
The tracer from issue #10 finds the Service through native messaging (ADR-0019), opens the
WebSocket and sends a heartbeat every 20 seconds; the app's top bar shows
"Extension connected: Chrome, Edge". Issue #21 shows Reminders and "Dungeon ended" notices as
browser notifications (see "Notices" below). Issue #12 enforces a Dungeon's Hard Blocks (see
"Hard Blocks" below), and issue #13 its Soft Blocks (see "Soft Blocks"). Issue #22 reports in
each heartbeat what the Service records as Protection Gaps (see "Protection Gaps" below). The
side panel comes in a later ticket and builds on this connection.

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
allowlisted `docs.google.com` still loads. When the rules change, including when a run starts,
the worker reloads every tab that was open and is now blocked. DNR acts only on new page loads,
so without the reload a YouTube tab open at the start would play for the whole run. If Chrome refuses the rules, the extension reports the
`dnr:dynamic` fault in every heartbeat until an update succeeds, and the Service records it as a
Protection Gap (see "Protection Gaps" below).

### The extension pages and frames

`blocked.html` and `challenge.html` are web-accessible so a redirect can reach them, which means
any web page could also embed them. The worker therefore counts a blocked attempt, and answers the
challenge, only for a message from a tab's top-level document (`sender.tab` present and
`frameId === 0`), and both pages do nothing when `top !== self`. Making the pages' address
per session with `use_dynamic_url: true` was left out on purpose: whether Chrome's rule redirect
(`extensionPath`) still reaches a page served that way has not been tested in a browser, and a
failed redirect would switch blocking off. Try it in Chrome and Edge before adding it.

## Soft Blocks

While a Dungeon runs, a Soft Block page load goes to `challenge.html` instead. The page names the
site and the Dungeon (its Realm and Preset) and asks for the Preset's phrase. A Preset with no
phrase gets a button and no field. The load counts as a blocked attempt, as on `blocked.html`.

1. The page hands the phrase to the worker, which sends `blocking.pass { host, phrase }`. The
   extension never holds the phrase, so the Service checks it. A wrong phrase is answered with
   `wrong_phrase` and opens nothing. With no connection there is no pass, and the page says so.
2. A right phrase adds `{ host, until }` (10 minutes on the Service clock) to the run and counts
   one Override. The Session's `Overrides` line includes it. Asking again while the site is open
   grants nothing new and counts nothing.
3. The pass is part of `blocking.rules` (`dungeon.passes`), so the Service pushes it to every
   socket: a pass typed in Chrome opens the site in Edge too. The reply carries the same rules,
   and the asking worker applies them before the page opens `https://<host>/`.
4. When the pass runs out, the Service's one-second tick drops it and pushes the rules again.
   The compiler also stops emitting a pass at its `until`, and the enforcer's alarm is set for
   the next pass to close (or the run's end, if that is sooner). The pass therefore closes even
   if the Service went away.
5. When a pass closes while its challenge stays, the worker reloads every tab on that site, so
   the challenge meets it again. Without that, a page left open would outlast its ten minutes.
   This is the same reload as at a run's start (`newlyShut` in `src/rules.ts`).

Rule priorities, highest first: Always-Blocked List 300, allowed now 200, Hard 100, an open pass
75, Soft 50. Because `requestDomains` matches subdomains, the order has to hold both ways. A pass
on `google.com` must not reopen a Hard `mail.google.com`, and a Soft `m.youtube.com` must not
soften a Hard `youtube.com`.

Priority settles only two tiers that name the very same host (issue #49). Between a parent and
its subdomain, the most specific entry decides. The resolver in `@ascend/shared` settles this, and
the compiler enforces it. Every rule except the Always-Blocked List's lists the hosts beneath it
that another tier names in `excludedRequestDomains`. So an allowed `google.com` leaves a Hard
`news.google.com` blocked. A Soft Block whose nearest listed parent is Hard, or that sits under an
always-blocked site, is resolved as Hard, because the phrase could never open it.

Every host goes through `normaliseHost`, the only normaliser. It drops a scheme, path, port,
trailing dot and leading `www.`, so a pasted `https://www.reddit.com/r/all` blocks `reddit.com`.
The resolver, the compiler, passes and the Preset reader all use it.

### Manual checks DNR needs a browser for

Run these in Chrome and in Edge during a Dungeon that Hard-blocks `youtube.com`:

- A trailing-dot host: open `https://youtube.com./`. It should reach the blocked page.
- An IP literal: add a blocked IP address (for example a LAN device) to a Preset, then open
  `http://<ip>/`. Hostname rules do not cover a site reached by its IP, so note what happens.
- A PWA or service-worker page: install YouTube as an app, or open it after a visit has cached
  it. Then start a run and open it. It should reach the blocked page, not a cached copy.
- A tab open at the start: leave a video playing and start a run. The tab should reload into the
  blocked page.

The worker-side logic is in `src/passes.ts`. The page is `src/challenge.ts`. Both run under
`bun test`. After a pass the tab opens the site's front page, because a DNR `extensionPath`
redirect does not keep the URL that was asked for.

One dispatch in `src/connection.ts` serves both features: a reply settles the command it
answers, `notice.show` goes to the notice handler, and every other event goes to `onEvent`.

## Capture to the Inbox

Issue #112. The right-click menu has three items: **Send selection**, **Send link** and **Send image
to Ascend Inbox**, shown over a selection, a link and an image.

1. `src/capture.ts` turns a click into a `Capture` (`@ascend/shared`). Chrome's click data has no
   link text and no `alt`, so a link is labelled with the selection when its text is selected and
   otherwise by its address, and an image has no alt. Reading them would need the `scripting`
   permission. An image inside a link saves the link only.
2. `src/outbox.ts` sends `capture.add` over the existing socket. The Service accepts it only from
   the extension's socket, which the upgrade identified by `Origin`, and appends one block to
   `Core/Inbox.md` with the page title and URL. An image is saved as `![alt](url)` and is not
   downloaded.
3. With the Service away, up to 50 captures wait in `chrome.storage.local` under `outbox`. They are
   sent in order when the socket opens, and each is removed as it is saved. The 51st is refused with
   a notification. The queued capture's id is the command id, so a resend after a lost reply is
   answered by the Service from memory and saves once.
4. Notifications say "Saved to Inbox" or "Ascend is not running, queued".

The side panel lists the queued captures (issue #19, "Side panel" below).

## Side panel

Issue #18. The toolbar icon opens a side panel that shows the running Dungeon's countdown with
Pause (Resume while paused) and End early, so the run follows the user to any tab. It needs the
`sidePanel` permission, the manifest's `action` and `side_panel` keys, and no framework: the page
is `panel.html` plus `src/panel.ts`, plain DOM.

1. The worker owns the socket. The panel opens a port named `ascend-panel` to it; only the
   extension's own `panel.html` is accepted. `src/panel-bridge.ts` pushes a snapshot on every
   `dungeon.state` event and on each connect or disconnect, and runs the three commands the panel
   may send: `dungeon.pause`, `dungeon.resume` and `dungeon.end` (with the phrase when the Preset
   has one). The panel cannot extend, shorten, start or dismiss.
2. The countdown is the Service's clock. The panel draws `endsAt` minus the Service's `now` from
   the last report, carried forward by the local time since it arrived. When that reaches zero it
   shows `00:00` and waits for the Service to say the run ended. A closed socket hides the run
   and shows "Service not running" with `ascend start`; the extension never launches the Service.
3. End early asks for the phrase inline, in the panel. A wrong phrase keeps the form open.
4. The panel is off on every Ascend app tab (`chrome.sidePanel.setOptions({ tabId, enabled: false })`):
   the loopback tab on the Service's port, and the Vite dev server on `:5173` (`src/panel-model.ts`,
   `isAppTab`). It is on everywhere else.
5. The app's "Keep the timer beside other tabs" link shows a hint to click the toolbar icon. Whether
   a click in the page can open the panel is the open spike #8; `background.ts` marks where that
   would go.

Issue #19 fills `#slots`. The panel never names a Service command or builds a payload: it sends a
request kind and `src/panel-bridge.ts` maps it, so the panel cannot send anything else.

- **Quick-start.** With no run going the panel shows one button, `Start <Realm> · <Preset> · <n> min`,
  and the effective allowlist in one line (ADR-0018). The Service remembers the last start's Realm,
  Preset and duration in `meta` (`dungeon.last_start`) and answers `dungeon.quick`; the button runs
  `dungeon.quick.start`. "Open Ascend to change" focuses the loopback tab on the Service's port, or
  opens `http://127.0.0.1:<port>`. A Realm or Preset that has since gone hides the button.
- **Today's Tasks.** `daily.tasks` lists the open lines of today's Daily Note for the Realm the
  app has in front (the Service decides, from the view state; the panel names no Realm) and counts
  the others, shown as "+N in other Realms". "+ Add Task" sends `daily.task.add { text }`: the
  Service creates the Task in that Realm's `Tasks.md` and commits it to today's Daily Note. The
  dock's Today button shows the count of unticked Tasks. A tick runs `task.complete` (the
  completion cascade), only for a `Core/Daily/YYYY-MM-DD.md` path.
- **Quick-capture.** The text goes through the same outbox and `capture.add` as the right-click
  menu, as `{ kind: "text" }`, so the Inbox entry has one format. With the Service away it joins the
  outbox (50 at most) and the panel lists what is queued. The panel shows its own result line, so the
  outbox raises no notification for it.

Issues #127 to #132 turn the panel into a notes companion for one Realm (ADR-0036).

- **Realm and colours.** `panel.context` returns the Realm in front in the app and its `--wash`, `--accent`
  and font. The panel re-tints live and shows a neutral palette when offline.
- **Files.** The panel-only commands `panel.note.list`, `panel.note.search`, `panel.note.read`,
  `panel.note.save` and `panel.note.create`, plus `panel.folder.list` (the Realm's folder tree for "+ New note"), are answered only on the extension's socket, and the Service
  keeps every path inside the Realm and refuses Private notes. The editor is a plain `<textarea>`,
  autosaved with `baseVersion`.
- **Conflicts and offline.** A refused save shows a Reload / Keep mine banner; an untouched panel
  refreshes on `index.changed`; offline typing is held and flushed on reconnect.

The panel's request allowlist, in the worker: `pause`, `resume`, `end` (timer); `quick-start`,
`tick`, `add-task`, `capture`, `open-app`. The logic is under `bun test`; the Chrome wiring is checked in the
dogfood checklist (#24).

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
4. `extension.heartbeat { browser, version, focused, incognitoAllowed, faults }` goes out on open
   and every 20 seconds, and again at once when focus, Incognito access or a fault changes. That traffic
   also keeps the MV3 service worker alive (Chrome 116+).
5. When the socket closes (for example, the Service restarts), the extension discovers again
   after a backoff of 1 s, 2 s, 5 s, 10 s, then 30 s. A 30-second alarm wakes a suspended worker
   to retry.

The logic is in `src/connection.ts` and runs under `bun test` with fakes. `src/background.ts` is
only the Chrome wiring around it.

## Protection Gaps

A Protection Gap is a period the Service could detect when blocking was not in force. The
Service records three kinds, keeps them in its SQLite cache (never in the vault), and lists them
under **Protection Gaps** on the Focus settings page:

- **No extension heartbeat.** Gaps are kept per browser. A browser the Service has heard from
  during this run that then sends no heartbeat for longer than 60 seconds opens its own gap,
  even while another browser keeps beating. The gap is dated from that browser's last heartbeat
  and closes at that browser's next one. Before any browser has been heard, silence opens one
  gap that covers every browser, and the first heartbeat from any browser closes it. A browser
  the Service has not heard from since it started cannot be named, so it has no gap of its own.
  Time the Service itself was not running, or the machine was asleep, is not counted.
- **Incognito without extension access.** Every heartbeat carries
  `chrome.extension.isAllowedIncognitoAccess()`. While it is `false`, private windows in that
  browser are unblocked. Turn on **Allow in Incognito** on the extension's details page.
- **A fault the extension reports.** Blocking code calls `connection.reportFault(code, detail)`
  when part of its enforcement fails, and `connection.clearFault(code)` once it is fixed. The
  fault rides every heartbeat until it is cleared, so a reconnect does not lose it. Two codes
  exist:
  - `dnr:dynamic` (`DYNAMIC_RULES_FAULT`): Chrome refused the dynamic rules
    (`updateDynamicRules` rejected). The enforcer raises it and clears it on the next update that
    succeeds, or when the rules Chrome holds are already right.
  - `ruleset:<id>` (`rulesetFaultCode(id)`): a static ruleset that will not enable, such as
    `adult` hitting the static rule limit (ADR-0033). Nothing raises it until category rulesets
    ship.

## What the extension cannot stop

The extension blocks only inside a Chromium browser it is installed and allowed in. Ascend
records the gaps it can detect, but it cannot detect all of them:

- **Uninstalling or disabling it.** A removed extension sends nothing. While the Service runs,
  that shows as a "No extension heartbeat" gap for that browser, as long as the Service had heard
  from it since the Service started. Another browser's heartbeats do not hide it.
- **Other browsers.** Firefox, Safari, or a Chromium browser without the extension never connect,
  so the Service cannot tell they are in use. Install the extension in every browser you use.
- **Incognito.** Ascend records a gap while Incognito access is off, but recording it does not
  block anything. Allow the extension in Incognito in every browser.
- **Other devices.** A phone, a tablet or another computer is outside Ascend altogether.
- **Ascend itself not running.** While the Service is stopped there are no heartbeats and no
  records. The extension fails closed: it keeps enforcing the last rules it received until the
  run's end time.

- **A browser that is offline when a run is extended.** Blocking fails open at the run's end
  time. If you press +5 min while a browser cannot reach the Service, that browser never hears
  the new end time and stops enforcing at the original one. It catches up on the next
  connection, but the extra minutes are not enforced there. Online browsers, which get the new
  rules at once, are not affected.

For a stronger layer, use a **filtering DNS resolver** that blocks adult content and the sites
you choose on your router or on each device. Examples are Cloudflare for Families
(`1.1.1.3`), CleanBrowsing, or NextDNS. A resolver set on the router covers every browser and
every device on that network, which is what the extension cannot do. Set the same resolver on
mobile devices for when they are off that network. A resolver is not part of Ascend and Ascend
does not configure it (Stage 2 does no OS-level blocking).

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
