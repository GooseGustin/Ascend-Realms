# Installing, releasing and updating Ascend Realms

Issue #165. This is the path from a GitHub Release to a running Service, and the path back out.
It is released under the MIT license; the text is in `LICENSE` at the repository root.
The decisions behind it are ADR-0005, 0006, 0017, 0019 and 0038.

## Install

Windows (PowerShell, no administrator rights):

```powershell
irm https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.ps1 | iex
```

macOS and Linux:

```sh
curl -fsSL https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.sh | sh
```

Each installer downloads the binary for the machine and the release's `SHA256SUMS`, stops if they
disagree, puts `ascend` on the user's PATH, and runs `ascend install`. That command:

1. picks the vault: `--vault <path>`, which is never questioned; else the one already configured,
   which a terminal install shows and asks you to confirm (an install with no terminal keeps it and
   prints it); else it asks (default `~/Documents/Ascend`). The Service creates the vault on its
   first start;
2. registers the native messaging host so the extension finds the Service (ADR-0019);
3. registers start-at-login: a hidden script in the Windows Startup folder, a LaunchAgent on macOS
   (`~/Library/LaunchAgents/com.ascend.realms.plist`), a systemd user unit on Linux
   (`~/.config/systemd/user/ascend-realms.service`) or, with no systemd user session, an XDG
   autostart entry. There is no tray icon (ADR-0017);
4. starts the Service and opens the app tab.

On a second computer, `ascend install --clone <repository address>` first clones your vault's
repository into `--vault <path>` (default `~/Documents/Ascend`), then does the four steps above with
that folder. The folder must be empty or missing, so a clone can never overwrite a vault. The clone runs
with `core.autocrlf=false` and saves that setting in the repository, because a Windows machine's global
`autocrlf=true` would otherwise make every note look modified. An address that contains a password is
refused; sign in through git's credential helper (`gh auth login` and `gh auth setup-git` for GitHub).
Cloning does not turn on auto-commit; that is still your choice in Settings.

Once it is installed, [`guide.md`](./guide.md) explains how to use it, from choosing a vault to your first Dungeon.

## Open the app

The address of the app changes every time the Service starts, and a page load without a credential is
refused, so there is no address to bookmark. Run `ascend open` instead. It asks the running Service
for a one-time way in and opens your browser with it; the way in works once and is never printed. If
nothing is running it says so and tells you to run `ascend start`. A browser that visits the plain
address sees a short page saying the same thing.

Early builds are unsigned. On Windows, SmartScreen may warn on first run: choose **More info**, then
**Run anyway**. On macOS the installer clears the download quarantine flag.

## Uninstall

`ascend uninstall` stops the Service, removes the startup entry, the native host registration and the
binary, and leaves the vault and the config directory alone. The installer's PATH entry stays; remove
it by hand if you like (Windows: Environment Variables, user `Path`; macOS and Linux: the line the
installer added to `~/.profile` or `~/.zprofile`). On Windows the running binary cannot be deleted, so
it is renamed to `ascend.exe.old`; delete that file afterwards.

## Update

`ascend update` reads the latest release from the GitHub website (not its rate-limited API), downloads this machine's binary, checks its
SHA-256 against the release's `SHA256SUMS`, stops the Service, swaps the binary and restarts the
Service if it was running. `ascend update --check` only reports. Nothing runs it for you and the
Service never polls the feed (the addresses are `UPDATE_LATEST_URL` and `UPDATE_DOWNLOAD_BASE` in `packages/service/src/update.ts`).

When the app or the extension and the Service are on different releases they say so in plain words:
a newer client shows "Update the Service..." and an older one "Reload this tab" (app) or "Update the
extension". The Service reports its release in `/api/status` and in every heartbeat answer. Only the
major and minor numbers are compared; a patch difference is ignored.

## Cutting a release

1. Set `ASCEND_VERSION` in `packages/shared/src/version.ts` and `version` in
   `packages/extension/manifest.json` to the same number. The workflow refuses a tag that disagrees.
2. Push a tag `vX.Y.Z`. `.github/workflows/release.yml` runs the tests, then
   `scripts/build-release.ts` compiles four binaries (Windows x64, macOS arm64 and x64, Linux x64) on
   one Linux runner, writes `SHA256SUMS`, packages the extension zip and attaches everything, with
   `install.sh` and `install.ps1`, to the Release.

Locally, `bun run build:release -- --host` builds only this machine's binary into `.release/bin/`
(gitignored, about 120 MB). It is not part of `bun run test`. The compiled binary embeds the app's
`dist` and the SQL schema; `native-host-run` is its host entry (a checkout bundles a script instead).

## The extension's ID

The store ID must equal `EXTENSION_ID` (`embmnmbijmnpmfnkjoiejfocimebhocn`), because the host
manifest's `allowed_origins` and the Service's `Origin` allowlist name it.

- `packages/extension/manifest.json` already carries a `key` that derives that ID in any Chromium
  browser (loaded unpacked). `bun run extension-id` re-derives it and `extension-id <base64-key>`
  checks any other key. `packages/service/tests/install.test.ts` checks that the host manifest the
  install writes allows exactly the ID the manifest key derives, and
  `packages/extension/tests/identity.test.ts` checks the key against `EXTENSION_ID`.
- The private key behind that public key is not in this repository, and none was invented. A store
  chooses the key of a listing it creates, so the store ID is settled only on the first upload. The
  steps:
  1. `bun run package:extension` writes `packages/extension/dist-store/ascend-realms-extension-<version>.zip`
     without `key` (add `--keep-key` to try whether a store honours the committed one).
  2. Upload it to the Chrome Web Store (and Edge Add-ons) as a new item.
  3. In the dashboard, Package, **View public key**, copy it, and run `bun run extension-id <key>`.
  4. If it prints "They match", nothing else changes. If not, set `EXTENSION_ID` in
     `packages/shared/src/extension.ts`, the manifest `key` and rerun the tests together, then release
     again. Old installs update their host manifest the next time `ascend native-host` or
     `ascend install` runs.
  5. To keep the ID if you must move the listing to another account, keep the key pair the dashboard or
     your own `openssl genrsa 2048` produced; never commit the `.pem` (it is gitignored).

## Store listing

Name: Ascend Realms. Short description: "Connects your browser to the Ascend Service on this machine,
to block distracting sites during a focus run and capture pages to your notes."

Long description: Ascend Realms is a local-first workspace. This extension is its thin browser limb.
It talks only to the Ascend Service running on your own computer (loopback, never the internet), blocks
the sites you chose while a focus run (a Dungeon) is going, adds right-click captures to your Inbox
note, shows reminders as browser notifications, and hosts a side panel for the timer, today's tasks and
quick notes. It has no account, no analytics and sends nothing to any server.

Permission justifications (each store asks for these):

| Permission | Why |
|-----------|-----|
| `nativeMessaging` | Finds the Service's port and a one-time token from the native host the user's installer registers. The only way a browser extension can find a local program. |
| `declarativeNetRequest` | Redirects page loads of the sites the user blocked for a focus run to the extension's own block page, without reading page content. |
| `host_permissions: <all_urls>` | A block must apply to any site the user adds to a Preset, which cannot be known in advance. The extension reads no page content; it only redirects matched navigations. |
| `alarms` | Wakes the service worker to retry the Service connection and to end blocking when a run ends. |
| `storage` | Keeps the current block rules, the capture outbox and the connection state across worker restarts. |
| `notifications` | Shows reminders and "focus run ended" notices. |
| `contextMenus` | The right-click "Send selection / link / image to Ascend Inbox" items. |
| `sidePanel` | The side panel with the timer, tasks and notes. |

Single purpose statement: "Enforce the user's focus-session site blocking and connect the browser to the
user's local Ascend Service."

Privacy: no data leaves the machine. The extension exchanges data only with `127.0.0.1` over a
WebSocket authenticated by a one-time token.

## Clean-machine manual checks

1. Run the one-line installer. It prints the checksum line, the vault, the startup entry and a local
   address, and the app opens with the Welcome note.
2. Load the extension (or install it from the store). The app's top bar shows "Extension connected".
3. Reboot. Without starting anything, the app address answers, and the extension reconnects
   (`ascend status` shows running).
4. `ascend update --check` reports the latest version (or "latest release").
5. Edit a note, then `ascend uninstall`. The startup entry, the host registration and the binary are
   gone; the vault and the note are untouched; reinstall works.
