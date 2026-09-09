# The Service runs on Bun

The Service — the tray program that owns SQLite, the vault, git, plugins and the WebSocket — is
written in TypeScript and runs on Bun, not Rust/Tauri.

Once ADR-0005 moved the workspace into a browser tab, Tauri's reason for existing went with it.
It had been chosen for a desktop window; with no window, it was being retained for a tray icon,
an installer, and a pill that is deferred and may never be built. That is a thin justification
for a second language and a multi-gigabyte toolchain (Rust plus the Visual Studio C++ build
tools).

Bun gives the whole stack one language, `Bun.serve()` with WebSocket support built in,
`bun:sqlite` with no native module to compile, and no Rust at all.

## Verified, not assumed

`spike/bun/spike.ts` exercises every hard requirement on this machine — Bun 1.3.13, Windows
x64. All seven checks pass:

| Capability | Result |
|---|---|
| `bun:sqlite` | 5,000 rows in 25 ms; task-pool query 0.6 ms |
| `Bun.spawn` running `git` | branch, `status --porcelain`, and `log` all correct |
| `Bun.serve` HTTP + token | authorised 200, unauthorised 401 |
| Origin allowlist | hostile origin refused, 403 |
| WebSocket, extension origin | round-trip with protocol version |
| WebSocket, token, no origin | round-trip |
| WebSocket, hostile origin | refused at the socket |

The spike also corrected the auth design. **Non-browser clients send no `Origin` header at
all.** An Origin-only allowlist would therefore lock out a CLI or Claude Code talking to the
Service, while a token-only rule would be forgeable by any page that could read the token. Both
paths are needed: browsers are identified by `Origin`, which they cannot forge; everything else
presents the token.

## Consequences

**The Service costs ~105–120 MB of RAM at idle, not ~10 MB.** Measured, not estimated: a bare
`Bun.serve()` sits at 118 MB RSS, and 107 MB with SQLite open. A Rust service would be roughly
a tenth of that.

This directly weakens an earlier argument. Tauri was chosen over Electron on memory grounds,
because the target machine has 7.8 GB of RAM — and this gives back a large part of what that
choice saved. It is roughly 5–8% of the headroom typically available on that machine, and it is
paid whenever the Service is running, which is always.

It is accepted because the comparison that matters is not Bun against Rust but Bun against
shipping and maintaining a second language: an Electron equivalent would have cost 300–500 MB,
the app tab itself will cost more than the Service does, and a solo developer iterating in one
language will get further than one who is also learning Rust. **If memory pressure becomes a
real problem in use, rewriting the Service in Rust is the escape hatch** — the UI, the
extension and the protocol are unaffected by it.

**The claim that closing the tab makes Ascend nearly free is no longer true** and has been
corrected in `DESIGN.md`.

**Notifications move to the extension.** Reminders were the strongest remaining argument for a
native shell; `chrome.notifications` covers them, and for a browser-based workflow a browser is
always running.

**The compiled Service is larger** — `bun build --compile` embeds the runtime: **112 MB**,
measured, against Tauri's ~10 MB. That is closer to Electron than to Tauri on disk. Accepted
because disk is not the constrained resource on this machine and the vault will dwarf it within
a year; RAM is the one to watch.

**The tray icon and the installer are no longer free.** A startup-folder entry plus status shown
in the app tab covers most of what the tray was for. If the always-on-top pill is ever wanted, a
small Rust or Tauri helper can sit alongside the Bun Service rather than replacing it.
