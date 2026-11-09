# The workspace is a browser tab served by a local Service

Ascend Realms is not a desktop application window. A background Service runs on the machine, owning SQLite, the vault and its git repo, plugins, reminders and the WebSocket; it serves the React UI at `http://127.0.0.1:<port>`, which the user opens as a **pinned browser tab**. The browser extension enforces blocking, forwards Captures, hosts the Dungeon timer in a side panel, and fires Reminder notifications. An always-on-top native pill window remains available from the Service but is deferred.

Most of the user's work is browser-based, and app switching is the friction the whole redesign exists to remove — so the workspace has to be a tab. But a tab cannot run `git`, spawn a plugin process, or write the vault when it is closed, which is why the state and the work move behind it into a process the user never looks at. This is the shape Jupyter, Syncthing and Plex use.

## Considered Options

**A desktop window (ADR-0003, and the plan until now)** was rejected: it satisfies every technical need and fails the primary one. It was chosen on a bad inference — the user codes in VS Code, from which it was wrongly concluded that most of their work sits outside the browser.

**A pure browser extension**, which is what ascend-v3 already is, was rejected because it takes back four things explicitly asked for: the git-backed vault, the `plugins.json` escape hatch, the repo-status widget, and Capture that works with no tab open.

## Consequences

**A localhost server is reachable by every page the user visits.** Loopback-only binding, native messaging for Service discovery, a per-session token and an `Origin` allowlist covering the app's own origin plus known `chrome-extension://` IDs are therefore requirements, not hardening. Native messaging is the approved discovery path: the extension asks the OS-mediated host for `{ port, token }`; there is no fixed discovery port, file read, or port scan.

**The Service owns the clock.** Browsers throttle timers in background tabs, so the tab and the side panel only display a countdown the Service keeps. A Dungeon survives the tab being closed.

**UI updates stop being store-gated.** The UI ships with the Service, so only the blocking limb goes through Chrome Web Store review — which shrinks, but does not remove, the problem that the two halves update on different cadences. The WebSocket protocol must still be versioned and tolerant of skew in both directions, and must say so out loud rather than silently failing to block.

**Footprint is the measured Bun footprint.** With the tab closed, the Service is ~105–120 MB, not a small tray process. Tauri was dropped altogether; the extension provides notifications and the optional pill remains deferred.

*(Superseded in part by [ADR-0006](0006-the-service-runs-on-bun.md): Tauri was dropped altogether. The Service is a single binary from `bun build --compile`, notifications moved to the extension, and the pill stays deferred. The footprint figure above was later measured at ~105–120 MB rather than 5–15 MB — see ADR-0006.)*