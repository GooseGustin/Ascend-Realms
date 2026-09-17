# The Service has no tray icon

Ascend ships without one. The Service is a **background local process**, not a tray application:
it starts at login through OS startup registration and normally runs without direct interaction.

Its health, vault state and git status appear **in the app tab**. With the tab closed, the
**extension** exposes degraded state and re-entry actions, and delivers notifications for
actionable failures and scheduled Reminders.

A tray icon is **deferred alongside the optional native pill**. If a native host is ever added, a
tray menu may be reconsidered as part of that host — not added as an isolated feature.

**Distribution begins as a CLI/npm package and a compiled Service executable.** A signed GUI
installer is a later packaging layer for non-developers and does not alter the architecture.

## Why

ADR-0006 already reached this conclusion — "the tray icon and the installer are no longer free…
a startup-folder entry plus status shown in the app tab covers most of what the tray was for" —
but the documents never followed. `CONTEXT.md` defined the Service as "the background program in
the system tray", and `CLAUDE.md`, `DESIGN.md` and `README.md` said tray throughout. This ADR
makes the decision explicit and the vocabulary consistent.

A tray icon in Bun means a native helper, which is precisely the escape hatch ADR-0006 reserved
for the pill and nothing else. It would reintroduce a second toolchain and platform-specific
installation work for a surface the user is not meant to look at.

The notification path the tray would have carried already exists. The extension fires Reminders,
holds the side panel, and enforces blocking — it is present wherever the user is working, which a
tray icon in a corner is not.

## Considered Options

**A tray icon via a small native helper** was rejected: a second language and a packaging burden
for status the app tab already shows.

**Keeping the word "tray" as shorthand** was rejected. `CONTEXT.md` exists to fix the language, and
a glossary describing a component the product does not have is worse than silence.

**A GUI installer in the first build** was rejected as packaging work aimed at a non-developer
audience the product is not yet built for.

## Consequences

**Four documents change wording** — `CLAUDE.md`, `CONTEXT.md`, `DESIGN.md` and `README.md` — from
"tray Service" to "background Service".

**Sync state has exactly two surfaces**: the app tab, and extension notifications (ADR-0014).
Neither is a tray icon, and the halt-and-notify path must not assume one.

**Non-developers cannot install Ascend yet**, and that is deliberate for the first build. It
aligns with ADR-0012, where hosted sync — the feature that segment needs — is stage 8.
