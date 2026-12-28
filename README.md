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

**Use it:** [`docs/guide.md`](./docs/guide.md) is the user guide, from first run to your first Dungeon.

**Install:** see [`docs/install.md`](./docs/install.md) for the one-line installers, `ascend install`, `ascend update`, releases and the extension store listing.

**License:** MIT, see [`LICENSE`](./LICENSE).

The implementation is one Bun workspace at the repository root: `packages/service`, `packages/app`, `packages/extension`, and `packages/shared`. A remote is optional in stage 1; local git commits remain available before backup is configured.

Successor to [`ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) — which lives in the old workspace at
`projects/webDevelopment/ascend-project/` and remains in daily use until this replaces it.
