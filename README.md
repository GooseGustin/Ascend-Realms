# Ascend Realms

A local-first workspace for focused work, organised around **Realms** — areas of work
(Coding, Studying, Writing), each with its own notes, interface, widgets and user-level focus Presets surfaced by its Realm configuration.
Markdown files you own are the only source of truth, served to a pinned browser tab by a
background Service.

**Status:** Stage 1 (the local workspace spine) is built and awaiting its dogfood pass — see [`docs/stage1-dogfood-checklist.md`](./docs/stage1-dogfood-checklist.md) and [`docs/stage1-known-limitations.md`](./docs/stage1-known-limitations.md).

- [`DESIGN.md`](./DESIGN.md) — the agreed design
- [`CONTEXT.md`](./CONTEXT.md) — the binding glossary
- [`IMPLEMENTATION.md`](./IMPLEMENTATION.md) — build, protocol, security, vault, task, testing and browser decisions
- [`PORTING.md`](./PORTING.md) — what came from the predecessor and what is extracted
- [`docs/adr/`](./docs/adr/) — decisions, including [Preset ownership](./docs/adr/0018-presets-are-user-level.md) and [Service discovery](./docs/adr/0019-native-messaging-for-service-discovery.md)

**License:** MIT, see [`LICENSE`](./LICENSE).

## Quick start

The full instructions are in [`docs/guide.md`](./docs/guide.md) (using Ascend, from first run to your
first Dungeon) and [`docs/install.md`](./docs/install.md) (installers, updating, releases and the
extension). The first note in every new vault, `Core/Welcome.md`, carries the same essentials.

### Install

Windows (PowerShell, no administrator rights):

```powershell
irm https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.ps1 | iex
```

macOS and Linux:

```sh
curl -fsSL https://github.com/GooseGustin/Ascend-Realms/releases/latest/download/install.sh | sh
```

The installer downloads the binary for your machine, checks it against the release's `SHA256SUMS`,
puts `ascend` on your PATH and runs `ascend install`. That asks where your vault should live (or
confirms the one it already knows), registers start-at-login and the browser extension's native host,
starts the Service and opens the app. Early builds are unsigned, so Windows SmartScreen may warn:
choose **More info**, then **Run anyway**.

### Open, update and remove

| Command | What it does |
|---------|--------------|
| `ascend open` | Open the app in your browser. The address changes on every start, so there is nothing to bookmark. |
| `ascend update --check` | Say whether a newer release exists. |
| `ascend update` | Download, verify and install the latest release, then restart the Service. Nothing updates itself. |
| `ascend start`, `ascend stop`, `ascend status` | Start, stop or inspect the background Service. |
| `ascend uninstall` | Remove the program, start-at-login and the native host. Your vault is never touched. |

### Back up and sync your vault

Your vault is a folder of Markdown files. Turn on git for it, and a private remote (for example a
private GitHub repository) keeps it backed up and in step between computers. Ascend never adds the
remote itself.

1. Create an empty private repository, then run `gh auth login` and `gh auth setup-git` once. The
   Service cannot type a password, so git has to sign in on its own.
2. In the app, click the git badge in the top bar and choose **Initialize Repository** (or **Enable**).
3. In a terminal inside the vault, run `git remote add origin <address>` and `git push -u origin HEAD`.
4. Choose how often Ascend saves on the **Git** tab of Settings (the default is every 15 minutes).

On a second computer, install Ascend and run `ascend install --clone <address>` (add
`--vault <path>` to choose the folder, which must be empty). Then click the git badge and choose
**Enable**. Each computer pulls what the other pushed when it starts and every five minutes. If both
changed the same note, Ascend stops, keeps both versions and asks, note by note, which to keep: this
computer's, the other's, or both. It never merges for you. The details are in the
[guide](./docs/guide.md#use-your-vault-on-two-computers).

### Keyboard shortcuts

`Mod` is Ctrl on Windows and Linux, and Cmd on macOS.

| Keys | What it does |
|------|--------------|
| `Mod+P` | Switch note: open tabs and recent notes |
| `Mod+K` | Open the search panel |
| `Mod+S` | Save the open note now |
| `Mod+J` | Open the Dungeon panel, ready to Start |
| `Escape` | Close the Right Panel |
| `Mod+1 … Mod+9` | Switch to the Realm with that number |
| `Arrow keys` | Move through the file tree; Left and Right fold folders |
| `Mod+Shift+H` | Highlight the selection, or remove the highlight it is in |
| `Mod+Alt+F` | Add a footnote at the cursor and type its note at the end |
| `Mod+Alt+C` | Make a Card from the selection: a cloze, or a question and answer |
| `Mod+Alt+T` | Insert a table |
| `Mod+Alt+I` | Mark links to images as images (the selection, or the whole note) |
| `Mod+Alt+Shift+I` | Add or remove the image mark on the link under the cursor |
| `Mod+Alt+L` | Lock or unlock the open note (read-only in the editor) |

The implementation is one Bun workspace at the repository root: `packages/service`, `packages/app`, `packages/extension`, and `packages/shared`. A remote is optional in stage 1; local git commits remain available before backup is configured.

Successor to [`ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) — which lives in the old workspace at
`projects/webDevelopment/ascend-project/` and remains in daily use until this replaces it.
