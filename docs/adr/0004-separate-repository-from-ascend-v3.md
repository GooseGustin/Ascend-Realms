# Ascend Realms lives in its own repository, separate from ascend-v3

The Realms redesign is built in a new repository rather than by modifying `ascend-v3` in place.
`ascend-v3` stays alive, unmodified, and in daily use until Ascend Realms actually replaces it.

Two reasons. The first is practical: `ascend-v3` is the author's working note-taker and daily
planner *right now*. Rebuilding in place either breaks the app while they depend on it, or
lives on a branch that diverges for months — a bad position when the thing being broken is
where the notes live. The second is that this is not a refactor. The runtime changes (Tauri,
not a web app), the process model changes (a core process with SQLite, not a renderer with
IndexedDB), the build changes, and a Rust toolchain arrives. `package.json` is replaced rather
than edited. What the two share is eight source files, which is not enough to make them one
codebase.

## Consequences

The design record travels with the code it governs: `CONTEXT.md`, `DESIGN.md` and ADR-0003 are
this repository's founding documents. ADR-0001 and ADR-0002 stay behind in `ascend-v3`, since
they describe tables that only ever existed there. Ported source sits in `ported/` with its
provenance recorded in `PORTING.md`, unmodified, until each module is adapted — `git log`
cannot follow those files across the repository boundary, so `PORTING.md` is the only record of
where they came from.

Two Ascends now exist on disk, which is confusing to anyone who finds them without context —
hence the pointer in each direction, and hence this ADR.
