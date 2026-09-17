# Ascend becomes a local-first desktop app organised around Realms

Usage of the quest, XP and Pomodoro features dropped to near zero while the notes vault and
daily note became the only parts used daily. Rather than deepen machinery nobody runs, Ascend
is rebuilt as a local-first application whose organising concept is the **Realm** —
an area of work such as Coding or Studying that owns a vault folder, its own view and widget
set, its own Focus Presets, and its own bound sources. Browser extensions shrink to enforcement
limbs that subscribe over a local WebSocket.

*(The shell named here has changed twice since: Electron to Tauri, then desktop window to a
background Service with a browser-tab UI. See ADR-0005. The Realm concept and the deletions below
are unaffected.)*

## What this deletes

The Quest and Task tables, the XP economy, Quest Level and Ascension Level, Grades, GM
difficulty validation, AntiQuests, the Daily Plan and Committed Task tables, and the Supabase
write-through sync queue. Notes are the only source of truth; a quest becomes a `.md` note
with tags, and the daily note becomes the plan.

## Considered Options

Deepening the existing architecture was the alternative, and it was the plan until this point —
ADR-0001 and ADR-0002 and issues #1–#6 were all steps along it. They were abandoned because
they improve the shape of a system that is no longer wanted, not because the analysis was
wrong. Staying a pure browser extension was the other option; it was rejected because an
extension cannot run `git`, spawn plugin processes, paint an always-on-top timer, or write to
the vault when no tab is open — while only an extension can block sites. Hence the split:
desktop app as the product, extension as a limb.

## Consequences

Note content now leaves the machine, reversing the v3 position that it never would: the vault
is a git repo pushed to a private remote, which replaces cloud sync for notes. Supabase's
remaining scope is plugin distribution and the accountability partner's progress feed.
Blocking state lives in the desktop app so that installing the extension in several browsers
closes the escape route; a browser without the extension remains unblocked by choice.

Superseded by this decision: **ADR-0001** (tasks owned by the tasks table) and **ADR-0002**
(Ascension Level derives from XP) — both describe tables that no longer exist.
