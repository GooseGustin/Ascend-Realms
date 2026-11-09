# Porting from ascend-v3

Everything under `ported/` is copied **verbatim** from the predecessor's `src/` and is **not
wired to any build**. There is no `package.json` and no `tsconfig.json` yet — that is stage 1
work. There is no Tauri scaffold to generate and no Rust toolchain to install: the Service is a
Bun program and the UI is React served by it (ADR-0006).

**Where the predecessor lives.** `ascend-v3` was left behind when this repository moved to
`projects/productivity/`. It is at
[`projects/webDevelopment/ascend-project/ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) — still in daily use, still not to be
modified.

As each module is adapted, move it out of `ported/` into its real home. At the end of Stage 1,
the Stage 1 extraction list has moved out and `ported/` retains only Stage 2 DNR blocking logic
and side-panel scaffolding. `ported/` is empty by the end of Stage 2. `PORTING.md` is updated as
files move.

Note the shell changed after these files were copied: the app is a **background Service serving a
browser tab**, not a desktop window (`docs/adr/0005-*`). Anything in the ported code that
reaches for a desktop shell's filesystem or assumes a renderer means: it belongs in the Service
now.

`git log` cannot follow these files across the repository boundary. This file is the only
record of where they came from.

## Extraction boundary

Only the following predecessor material is extracted. Everything else is built new:

- `Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` plus `smoothPath`, `BarRow`, `QualityRing`, and `ChartToggle` from `components/progress/ProgressMain.tsx`;
- `ImageWidget` from `components/notes/NoteEditor.tsx`, if still present after the CodeMirror 6 verification;
- `FrontmatterService`;
- `MetadataIndexer`, rewritten to write to SQLite;
- `DailyNoteService` (the predecessor source name), retargeted to the new `Core/Daily/` vault convention; and
- `NoteEditor`, verified against the current CodeMirror 6 APIs.

Here, `DailyNoteService` is the predecessor source name; it is not the new vault convention. The new convention is `Core/Daily/`.

| Ported source | Origin in ascend-v3 | What has to change |
|---|---|---|
| `components/notes/NoteEditor.tsx` | `src/components/notes/NoteEditor.tsx` | Verify against current CodeMirror 6. Inline Markdown image rendering already exists through `ImageWidget`; do not add a duplicate implementation. |
| `components/progress/ProgressMain.tsx` | `src/components/progress/ProgressMain.tsx` | **Reference only — do not port whole.** Extract only `Heatmap365`, `Heatmap90`, `FocusHeatmap`, `AreaChart` plus `smoothPath`, `BarRow`, `QualityRing`, and `ChartToggle`. The remaining statistics code is built new. |
| `services/vault/FrontmatterService.ts` | `src/services/vault/FrontmatterService.ts` | Extract unchanged, subject to the v1 vault conventions. |
| `services/vault/MetadataIndexer.ts` | `src/services/vault/MetadataIndexer.ts` | Rewrite for SQLite. Index checklist lines and `.realm.md` frontmatter; add path removal and metadata moves. |
| `services/vault/DailyNoteService.ts` | `src/services/vault/DailyNoteService.ts` | Retarget the predecessor `DailyNoteService` source to the new `Core/Daily/` vault convention. |

`VaultService`, `VisibilityTracker`, `FocusPresetService`, `background/index.ts`, `styles/tokens.css`, and all other predecessor modules are not extracted by H-7. In particular, the old Realm-owned Preset service is replaced by the user-level `Core/Presets.md` contract; the old desktop/background limb is replaced by the Service and MV3 extension packages.

## Deliberately not ported

- **`RechartsBarChart.tsx`** — the only chart carrying a dependency. Drop `recharts` entirely.
- **`src/lib/analytics.ts`** — opt-in product telemetry to Supabase; half its event names reference deleted concepts (`quest_created`, `quest_validated`, `task_created`).
- **`src/services/sync/`** — `SyncService` and `conflictResolver`. The write-through queue is gone; `conflictResolver` was never called in production anyway.
- **`src/services/db/`** — the Dexie schema. Replaced by SQLite.
- **Everything quest, XP, level, grade, AntiQuest, GM or planner related.**
- **`ascend-backend/`** — its only job was hiding an API key from a browser extension. The Service holds the key locally, so that problem is gone.

## Known defects in the ported code

Found during the architecture review of `ascend-v3`. Do not carry them across.

- `applyDailyCap` was imported only by its own test — the daily caps were never enforced. Irrelevant now (no XP), but the shape of the bug is instructive: a pure function extracted for testability and never called.
- `HomeMiddle.tsx` passed `overrideCount: 0` hardcoded to the quality score while `blockInterruptions` held real data, so the override penalty never fired. `VisibilityTracker` data was real; the caller ignored it.
- The same "today's completed sessions" filter was hand-written in eight places with three different fallbacks for an unscored session (`?? 70`, `?? 0`, `>= 50`), so different screens reported different numbers from the same rows. **One module owns session statistics in this codebase.**
