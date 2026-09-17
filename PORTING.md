# Porting from ascend-v3

Everything under `ported/` is copied **verbatim** from the predecessor's `src/` and is **not
wired to any build**. There is no `package.json` and no `tsconfig.json` yet — that is stage 1
work. There is no Tauri scaffold to generate and no Rust toolchain to install: the Service is a
Bun program and the UI is React served by it (ADR-0006).

**Where the predecessor lives.** `ascend-v3` was left behind when this repository moved to
`projects/productivity/`. It is at
[`projects/webDevelopment/ascend-project/ascend-v3`](../../webDevelopment/ascend-project/ascend-v3) — still in daily use, still not to be
modified.

As each module is adapted, move it out of `ported/` into its real home. `ported/` should be
empty by the end of stage 2.

Note the shell changed after these files were copied: the app is a **background Service serving a
browser tab**, not a desktop window (`docs/adr/0005-*`). Anything in the ported code that
reaches for a desktop shell's filesystem or assumes a renderer means: it belongs in the Service
now.

`git log` cannot follow these files across the repository boundary. This file is the only
record of where they came from.

| Ported file | Origin in ascend-v3 | What has to change |
|---|---|---|
| `components/notes/NoteEditor.tsx` | `src/components/notes/NoteEditor.tsx` | Nothing structural — 965 lines of CodeMirror configuration, the single largest reason not to start from scratch. Must gain inline image rendering. |
| `services/vault/VaultService.ts` | `src/services/vault/VaultService.ts` | Move filesystem work into the Service. The File System Access API, directory handles, permission prompts and the `showDirectoryPicker` flow all disappear — the UI asks the Service over the WebSocket. |
| `services/vault/MetadataIndexer.ts` | `src/services/vault/MetadataIndexer.ts` | Extend to index **checklist lines** (the task pool) and **`.realm.md` frontmatter** (Realm config). Gains `removeForPath` and `moveMetadata`, which the old version lacked — the cascade was done ad hoc in a component. Writes to SQLite, not Dexie. |
| `services/vault/FrontmatterService.ts` | `src/services/vault/FrontmatterService.ts` | Unchanged. |
| `services/vault/DailyNoteService.ts` | `src/services/vault/DailyNoteService.ts` | Retarget to `/Core/Daily/`. |
| `services/tracker/VisibilityTracker.ts` | `src/services/tracker/VisibilityTracker.ts` | Interruption tracking for Sessions. Persists to SQLite. |
| `services/preset/FocusPresetService.ts` | `src/services/preset/FocusPresetService.ts` | Presets become Realm-owned. **Drop `durationMin`** — duration belongs to the Dungeon run, not the Preset. Drop the local `SYNC_PRIORITY = 5` shadow and all sync-queue calls. |
| `background/index.ts` | `src/background/index.ts` | Reference only. The `declarativeNetRequest` blocking logic becomes the extension limb; the timer/alarm logic is replaced by the Service's own timer. Everything auth-related is deleted — the limb needs no identity. |
| `components/progress/ProgressMain.tsx` | `src/components/progress/ProgressMain.tsx` | **Reference only — do not port whole.** Take only the chart components: `Heatmap365` (this is the Garden), `Heatmap90`, `FocusHeatmap`, `AreaChart` + `smoothPath`, `BarRow`, `QualityRing`, `ChartToggle`. Pure SVG, prop-driven, zero data coupling. The other ~650 lines are statistics aggregation being replaced. |
| `styles/tokens.css` | `src/styles/tokens.css` | Starting point for theming. Realms each override these, so the token set has to support per-Realm palettes. |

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
