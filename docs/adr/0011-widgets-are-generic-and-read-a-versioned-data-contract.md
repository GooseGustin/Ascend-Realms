# Widgets are generic and read a versioned data contract

A Realm's character comes from *configuring* a small set of generic widgets, not from an
ever-growing catalogue of bespoke ones. Four generic widgets carry most of it:

| Widget | Reads |
|---|---|
| **Chart** | A Markdown table or a frontmatter series in a Note |
| **Gallery** | A folder of images — `attachments/`, or any subfolder |
| **Query list** | A tag or checklist-index query |
| **Embed** | A Note, or an external page |

Each declares its source in the Realm's `.realm.md`, and the shape it expects is a **data
contract carrying a version**, on the same terms as the WebSocket protocol in ADR-0005: versioned
and tolerant of skew in both directions, saying so out loud rather than rendering wrong.

The data format follows authorship. User-authored data stays in Markdown — a table, a list, or
YAML frontmatter inside a Note — because Obsidian renders all three and the user can hand-edit
them. Machine-generated plugin output may be JSON or YAML and lives in a Realm `data/`
subfolder, where its generated status is explicit. The default remains Markdown, following the
email plugin precedent: it writes `email.md`, deliberately, so that a broken feed breaks in a
script the user can run by hand.

Plugins supply the data. A Business dashboard is a plugin writing a Markdown table plus a Chart
widget pointed at it — exactly the shape of the email-triage plugin, which fetches unread mail and
writes `email.md` while the app only reads the file.

## Why

The alternative — a chart widget for Business, a carousel for Graphics, a board for Studying —
makes every new Realm a source edit and contradicts the existing rule that Realms compose from a
catalogue rather than being hand-built. It also puts the author on the hook for every widget any
user will ever want.

The rendering is nearly free. `ProgressMain.tsx` ports over as pure SVG, prop-driven, with zero
data coupling — `AreaChart`, `BarRow`, `QualityRing`, `Heatmap365`, `Heatmap90`, `FocusHeatmap`.
What is missing is not chart code; it is the contract that says where the numbers come from. Two
widgets already in the catalogue are this pattern unacknowledged: Projects is a tag query, and
Sources is a tag query plus a gallery.

Versioning the contract is cheap now and expensive later. It is the surface third-party plugins
write against, which makes it an API whether or not it is called one.

## Considered Options

**Bespoke widgets per Realm** — rejected above.

**Third-party widget code loaded into the app** was rejected on security. The app tab holds a
token to a Service with filesystem and `git` access; arbitrary JavaScript running beside it is a
full compromise of the vault. Restricting the registry to data producers and declarative widget
configuration keeps that surface closed, and keeps a broken feed breaking inside a script the user
can run by hand.

**An unversioned contract** was rejected for the reason the WebSocket protocol was: the Service
and the plugins that feed it update on different cadences, and silent misrendering is the worst
available failure.

## Consequences

**The plugin registry becomes real infrastructure.** It had been noted as the remaining
justification for a remote database with a single author. If generic widgets plus plugins are how
Realms get their character, the registry gains submissions, versioning and a trust story, and is
the first hosted component the project actually operates.

**A widget marketplace is not a revenue line.** Widgets and the registry stay free; revenue comes
from ADR-0012. Revenue sharing was declined — it pays only at scale and only with third-party
authors, which is a much later project than this one.

**The catalogue in `DESIGN.md` §5 stays**, because a universal widget with fixed behaviour — the
Task pool, the Garden, the Dungeon launcher — is not improved by being expressed as a query. The
generic four sit alongside them and absorb everything Realm-specific.

**Build order is unchanged.** The generic widgets land with the widgets they generalise, and the
contract needs to be settled before the registry opens at stage 7, not before stage 1.
