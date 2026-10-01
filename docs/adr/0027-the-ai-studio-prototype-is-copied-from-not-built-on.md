# The AI Studio prototype is copied from, not built on

A second implementation of Ascend Realms exists at
[`GooseGustin/Ascend-Realms`](https://github.com/GooseGustin/Ascend-Realms), built in Google AI
Studio. It stays a **source to port from**. This repository remains the trunk.

Its interface is ahead of this one and will be lifted across component by component, rewired from
its own store to the Service's API. Its architecture is not adopted.

## Why

**It has no vault.** The whole vault lives in `localStorage` — `ascend_vault_files_v1`,
`ascend_vault_realms_v1`, presets, pinned tabs, all of it JSON in the browser. No Markdown file
is written anywhere; a search of every file for `node:fs`, `bun:sqlite`, git or `child_process`
returns only sample content and a Settings label advertising a SQLite cache that does not exist.

That is not an incomplete version of this design. It is the inverse of it. `DESIGN.md` §1 — "Markdown
files you own are the only source of truth" — and `CLAUDE.md`'s first rule — "never write app state
anywhere but the vault or the SQLite cache. No IndexedDB; the Service can't reach it" — are the
two claims the whole product rests on.

**There is no Service.** `server.ts` is 195 lines of Express with two routes, both Gemini proxies.
No filesystem, no git, no SQLite, no indexer, no WebSocket, no lock file, no CLI. ADR-0005 and
ADR-0006 define the Service as the process that owns every one of those.

**The security model is inverted.** It binds `0.0.0.0` on a fixed port with no token, no `Origin`
allowlist and no session cookie, and its Gemini route is unauthenticated — anything on the same
network can spend the user's quota. ADR-0005 calls loopback-only binding, a random port, a
per-session token and an `Origin` allowlist "requirements, not hardening".

Adopting it as the trunk would mean replacing its storage layer and then writing the Service, the
indexer, git, the schema, the security model, the CLI and the extension — which is everything this
repository already has, with tests.

## Considered Options

**Adopt it as the trunk and add a backend**, rejected above: the backend is the larger half, it
exists here already, and the prototype's data model assumes a store that cannot be made to match.

**Keep both and sync by hand** was rejected outright. Two implementations of one product diverge
by default, and the earlier split from `ascend-v3` (ADR-0004) was accepted only because the old
app had to keep working while the new one was built. Nothing here needs that.

**Rewrite this repository's UI from scratch to match** was rejected as waste: the prototype's
components are good, and its `RealmConfig` type already matches `.realm.md` down to `view` and
`widgets[].span`, so they port rather than inspire.

## Consequences

**The interface is ported, not reinvented.** The panels first — `RightPanel` and its tabs are the
rail `docs/stage1-ui-design.md` §2 specifies, already built — then the file explorer, then the
notes widget.

**The Steward's prompt comes across with it.** The prototype assembles context in the app and asks
for edits as a fenced `diff_proposal` block it parses into a proposed diff. That is ADR-0015's
assistant-with-app-driven-retrieval and the Steward's write policy, working. It is repointed from
`@google/genai` to an OpenAI-compatible endpoint with a bring-your-own key (ADR-0012); the hardcoded
Gemini client does not come across.

**Three of its types do not come across.** `VaultFile.isTriage`, `isSession` and `isProject`, and
`RealmConfig.id`/`number`, are conveniences of a flat key-value store. Here the path is
authoritative and those are derived — ADR-0021 settled that, and re-importing the flags would
quietly reintroduce a second source of truth.

**Stage order still holds.** The prototype has a Dungeon panel and a Steward panel built; they are
Stage 2 and Stage 6. They are lifted when those stages arrive, not early because they happen to
exist.

**Expect missing states.** Everything in the prototype is instant and cannot fail, because
`localStorage` is synchronous and local. Going through a filesystem, an index and git introduces
loading, error and conflict states that its components do not have, and adding them is part of the
cost of each port.
