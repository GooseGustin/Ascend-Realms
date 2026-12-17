# @ascend/extension

The MV3 extension for Chrome and Edge (Stage 2, `DESIGN.md` §15). So far it does three things.
The tracer from issue #10 finds the Service through native messaging (ADR-0019), opens the
WebSocket and sends a heartbeat every 20 seconds; the app's top bar shows
"Extension connected: Chrome, Edge". Issue #21 shows Reminders and "Dungeon ended" notices as
browser notifications (see "Notices" below). Issue #12 enforces a Dungeon's Hard Blocks (see
"Hard Blocks" below), and issue #13 its Soft Blocks (see "Soft Blocks"). Issue #15 blocks the
sites on the Always-Blocked List at all times (see "Always-Blocked List"), and issue #17 its
categories (see "Always-Blocked categories"). Issue #22 reports in
each heartbeat what the Service records as Protection Gaps (see "Protection Gaps" below). The
side panel comes in a later ticket and builds on this connection.

## Always-Blocked List

Sites listed in `Core/Blocklist.md` are blocked at all times, in or out of a Dungeon, and no
Preset or Realm allowlist reopens them (ADR-0032).

1. The Service keeps the sites it last enforced in SQLite. After every rescan and every write it
   compares `sites:` in the file with that list and enforces any site the file adds. A line
   deleted from the file stays enforced as a Pending Removal awaiting the Lock Passphrase.
   A removal from Focus settings (`blocklist.remove { site, passphrase }`) needs the
   passphrase and lands 24 hours later; until then the site stays in `alwaysBlocked.sites`.
   When it lands, the Service pushes `blocking.rules` without it. The extension does nothing
   new for this: it only ever enforces the list it is sent, and it can never loosen it.
2. Focus settings adds a site with `blocklist.add { site }` (or `POST /api/blocklist/add`), after
   an inline confirmation. The Service writes the file first, then enforces the site.
3. The list rides every `blocking.rules` as `alwaysBlocked.sites`, beside `dungeon`. It is
   pushed on every change and fetched on every connection, like the rest of the rules.
4. The compiler emits it at priority 300 whether or not a run is in force, and it has no end
   time. The enforcer stores it with the other rules, so it holds through worker suspension,
   browser restarts and a Service that is not running. A load is redirected to
   `blocked.html?host=<site>&list=always`, which says the site is always blocked.
5. A Soft Block that is added to the list mid-run can no longer be passed. The Service answers
   `always_blocked`, and counts no Override.

## Always-Blocked categories

`categories: [adult]` in `Core/Blocklist.md` blocks every hostname in a bundled list, so the user
need not list thousands of sites (issue #17, ADR-0033). A category is added and removed exactly
like a site: adding applies at once, removing needs the Lock Passphrase and waits 24 hours, and a
line deleted by hand waits for the passphrase. Only the Service decides that; the extension
enforces the names it is sent.

1. Each category is a **static** DNR ruleset, declared in `manifest.json` under
   `declarative_net_request.rule_resources` with `"enabled": false`. Static rules do not count
   against the 30,000 dynamic rules a Dungeon needs, and they block with no network and no
   Service.
2. The Service sends the enforced names as `alwaysBlocked.categories` in `blocking.rules`. The
   enforcer stores them with the other rules and, on every wake, switches on the rulesets they
   name and switches off the others (`updateEnabledRulesets`). A name this build has no ruleset
   for is skipped. The categories have no end time, so they stay on through worker suspension,
   browser restarts and a Service that is not running; the ruleset goes off only when the
   Service stops sending the name, 24 hours after an authorised removal.
3. If Chrome refuses to switch a ruleset on, for example at the static rule limit, the extension
   reports the `ruleset:<id>` fault in every heartbeat until it succeeds, and the Service records
   it as a Protection Gap. The site rules are unaffected.
4. The rules sit at priority 300, like the listed sites, so no allowlist reopens them. A page
   load goes to `blocked.html?list=always&category=adult`. One rule covers a thousand hostnames,
   so the page names the category rather than the site.

### The `adult` list

`rulesets/adult/` holds a pinned snapshot, never fetched at build or run time:

- `hosts`: StevenBlack/hosts `alternates/porn-only/hosts` at release 3.16.137, as fetched. The
  aggregate is MIT; its sources are MIT or CC BY 4.0. `THIRD_PARTY_NOTICES.md` credits each one
  and is copied into `dist/`.
- `exclude.txt`: hostnames the build drops, each with its reason. A hosts file means one exact
  hostname, but `requestDomains` matches every subdomain too, so a bare platform hostname would
  block the whole platform. It starts with `fc2.com`.
- `source.json`: the tag, URL, SHA-256 and counts. The build refuses a `hosts` file whose hash
  differs.

`build.ts` compiles the snapshot into `dist/rulesets/adult.json` (`src/categories.ts`): it keeps
the `0.0.0.0` and `127.0.0.1` lines, drops entries DNR would refuse, removes the exclusions,
folds a subdomain into a listed parent, and packs 1,000 hostnames per rule. Release 3.16.137 is
76,838 hostnames, 47,738 after folding, in 96 rules, far inside the 30,000 static rules every
extension is guaranteed.

To move to a newer release, run `bun run --cwd packages/extension update-adult-list <tag>`. It
refuses a list that shrank by more than 10%. Before committing, read the diff for bare
platform hostnames (ADR-0033), and add any to `exclude.txt`. Users get the new list when they
rebuild and reload the extension.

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
allowlisted `docs.google.com` still loads. If Chrome refuses the rules, the extension reports the
`dnr:dynamic` fault in every heartbeat until an update succeeds, and the Service records it as a
Protection Gap (see "Protection Gaps" below).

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

Rule priorities, highest first: Always-Blocked List 300, allowed now 200, Hard 100, an open pass
75, Soft 50. Because `requestDomains` matches subdomains, the order has to hold both ways. A pass
on `google.com` must not reopen a Hard `mail.google.com`, and a Soft `m.youtube.com` must not
soften a Hard `youtube.com`.

The worker-side logic is in `src/passes.ts`. The page is `src/challenge.ts`. Both run under
`bun test`. After a pass the tab opens the site's front page, because a DNR `extensionPath`
redirect does not keep the URL that was asked for.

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

- **No extension heartbeat.** No browser sent a heartbeat for longer than 60 seconds while the
  Service ran. The gap is dated from the last heartbeat and closes at the next one, from any
  browser. Time the Service itself was not running, or the machine was asleep, is not counted.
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
    `adult` hitting the static rule limit (ADR-0033). The enforcer raises it when
    `updateEnabledRulesets` rejects, and clears it once the rulesets are right.

## What the extension cannot stop

The extension blocks only inside a Chromium browser it is installed and allowed in. Ascend
records the gaps it can detect, but it cannot detect all of them:

- **Uninstalling or disabling it.** A removed extension sends nothing. While the Service runs,
  that shows as a "No extension heartbeat" gap, unless another browser still has the extension
  connected, because one heartbeat from any browser closes that gap.
- **Other browsers.** Firefox, Safari, or a Chromium browser without the extension never connect,
  so the Service cannot tell they are in use. Install the extension in every browser you use.
- **Incognito.** Ascend records a gap while Incognito access is off, but recording it does not
  block anything. Allow the extension in Incognito in every browser.
- **Other devices.** A phone, a tablet or another computer is outside Ascend altogether.
- **Ascend itself not running.** While the Service is stopped there are no heartbeats and no
  records. The extension fails closed: it keeps enforcing the last rules it received until the
  run's end time.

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
