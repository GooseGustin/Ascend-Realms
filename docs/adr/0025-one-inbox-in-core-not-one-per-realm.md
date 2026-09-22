# One inbox, in Core, not one per Realm

Captures land in a single `Core/Inbox.md`. Realms no longer have an `Inbox.md`, and Stage 3
Capture becomes one action rather than a "Save to" submenu listing Realms.

The inbox is fixed as the first item in Core's file tree, so it is never buried.

## Why

An inbox exists so that capture costs nothing. The moment of capture — mid-browse, mid-thought,
halfway through something else — is exactly when a user is least willing to decide where a thing
belongs, and a per-Realm inbox asks precisely that question at precisely that moment. The answer
is usually "the Realm I happen to be standing in", which is a wrong default rather than a
decision, and it scatters untriaged material across as many buckets as there are Realms.

`DESIGN.md` §5 already made this argument once, about quick-add: "one bucket to review rather
than two." The same reasoning applied to Captures gives one bucket for the whole vault rather
than one per Realm.

Triage is also a ritual, and a ritual you perform N times is a ritual you stop performing. One
inbox means one pass.

**The cost is real.** A user who *does* know where something belongs can no longer file it at
capture time, so triage has to be fast — one keystroke per item to assign a Realm. Reaching the
inbox from inside another Realm means going to Core first. Both are accepted: the first is a
design constraint on the triage surface, and the second makes opening the inbox a deliberate act
rather than something stumbled into.

## Considered Options

**A per-Realm `Inbox.md` with a "Save to" submenu**, which is what `DESIGN.md` §9 specified, was
rejected above. It is not unreasonable — it lets a disciplined user pre-file — but it optimises
for the case where capture is already easy and penalises the case where it is not.

**Both: per-Realm inboxes plus a Core inbox for undecided items** was rejected outright. It gives
N+1 buckets and two kinds of triage, and a user who must check both will reliably check neither.
This is the worst of the three and the easiest to drift into.

**A database table instead of a file** was never in contention; the inbox is a note the user can
open, read and edit like any other.

## Consequences

**`DESIGN.md` §3 loses `Inbox.md` from what a Realm contains**, and §9 Capture becomes a single
action. `CONTEXT.md`'s **Inbox** entry changes from "the Note in each Realm" to the one in Core.

**`bootstrapVault` and `createRealm` stop seeding it**, which reverses part of a change made
earlier in Stage 1. Existing vaults keep whatever `Inbox.md` files they already have — they are
ordinary notes and deleting a user's file to satisfy a schema is not something the app does.

**Core gains one more seeded file** and the file explorer gains a fixed first row in Core.

**The Triage widget is not scheduled.** `Core/Inbox.md` is a destination and a file the user can
edit by hand; the widget that drains it comes later, and when it does it is likely a second
section inside Yesterday's Review rather than a widget beside it, since both are "clear the decks
before you start" surfaces competing for the same five minutes.
