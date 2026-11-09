# Presets are user-level, not Realm-owned

Ascend stores Presets in `Core/Presets.md`, a single user-authored Markdown file with YAML frontmatter. A Realm does not own Presets. Its `.realm.md` declares which Presets it surfaces and which Preset is its default, just as it already declares which widgets it shows.

## Decision

A Preset contains the user-level parts of a focus configuration:

- the blocklist;
- the confirmation phrase required to leave early;
- a suggested duration, which belongs to the Dungeon run rather than to the Preset; and
- an allowlist, which is the one field that varies by Realm.

At Dungeon start, the effective rules are resolved in this order:

1. `always blocked` — the global default blocklist, which applies whether or not a Dungeon runs.
2. `allowed now` — the Realm allowlist union the selected Preset allowlist.
3. `everything else` — blocked, hard or soft according to the selected Preset.

The Dungeon launcher must show this effective allowlist before the run begins, so the user can answer "why is this site blocked?" before spending focus time.

Presets remain a first-class feature: one page lists and edits every Preset, while a Realm's launcher shows only the Presets surfaced by that Realm, with the full pool one click away.

## Why

Only the allowlist is Realm-specific. Duplicating the whole Preset object would make "Deep" exist once per Realm, allow four copies to drift, and turn a user-level preference into Realm configuration. A single file keeps the user's focus rules stable while letting each Realm select and order the rules it needs.

## Considered Options

**Realm-owned Presets** was rejected because it duplicates the blocklist, confirmation phrase, and duration for every Realm and makes a user-level rule rot in four or five places. The Realm still controls its surface and default, without owning the Preset itself.

## Consequences

- `Core/Presets.md` is the canonical Preset file; Realm configuration references Presets rather than copying them.
- A single Preset has the same meaning everywhere, while `.realm.md` controls which Presets are visible and which is selected by default.
- A Realm's effective allowlist is always visible at the start of a Dungeon.
- ADR-0013's earlier Realm-owned Preset wording is superseded by this user-level model.
