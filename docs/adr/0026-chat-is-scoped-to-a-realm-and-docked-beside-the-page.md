# Chat is scoped to a Realm, and docked beside the page

A Chat belongs to a **Realm**, and its context is that Realm's notes. It opens in the Right
Panel, **docked** beside the widget page rather than overlaid on it, and the two scroll
independently.

This supersedes the second half of
[ADR-0009](0009-the-stewards-state-lives-in-core-notes-and-chats-anchor-to-notes.md), which
scoped a Chat to the single note it was opened in. The first half of that ADR — the Steward's
beliefs live in Core notes the user can edit — is untouched and still stands.

## Why

**Docking is the decision that forces the rest.** A conversation about a note is useless if it
covers the note; the user needs to read, scroll and edit while they talk. An overlay cannot do
that, and a panel inside a single note's tab can only do it for that one note. Once the panel is
docked beside the whole page, it outlives any particular note — the user scrolls, switches tabs,
opens another note, and the conversation is still there. At that point pretending it belongs to
one note is a fiction the interface contradicts every few seconds.

The Realm is the next boundary up, and it is a real one: it is already the unit that owns a
folder, a view, a widget set and an AI scope. `DESIGN.md` §3 lists "an AI scope" among the five
things a Realm *is*. Scoping the Chat to the Realm makes the Chat agree with that.

**What ADR-0009 was protecting.** Its argument against a single global chat was that one thread
accumulates undifferentiated conversation across every subject, and that its context is whatever
happened to be on screen. A Realm-scoped chat keeps both properties it wanted: threads are
separated by subject, because Realms *are* subjects, and the context is unambiguous, because it
is the Realm's notes rather than the last thing clicked.

**What it gives up, honestly.** A Realm with two hundred notes has one thread, so a conversation
about a specific note is no longer addressable on its own, and the thread grows without a natural
boundary. Per-note anchoring was the finer instrument. It was also the one that could not be
docked.

## Considered Options

**Per-note anchoring, as ADR-0009 specified**, was rejected for the docking reason above, not
because the idea was wrong.

**A single global chat** was rejected for ADR-0009's original reason, which still holds.

**Both, with per-note threads inside a Realm-scoped panel**, was considered and deferred rather
than rejected. It is the richest answer and the most machinery: a thread list, a switcher, and a
rule for which thread a new message joins. If the single Realm thread proves too coarse, this is
the next increment, and the storage below is already keyed in a way that permits it.

## Consequences

**Chat history keys on Realm, not note path.** The `chats` table's `note_path` and `note_id`
columns become a Realm reference. This is one of the two tables ADR-0013 marked NOT REBUILDABLE,
so the change is a real migration rather than a reindex — but no chats exist yet, and none will
before Stage 6.

**The note-tab chat marker goes away.** There is no per-note chat to mark. The rail icon's own
state shows whether the Realm's chat is open.

**"Opening the chat in another note starts a different thread" stops being true**, and
`CONTEXT.md`'s **Chat** entry has to say so — it currently defines a Chat as "belonging to the
Note it was opened in".

**Switching Realm switches the thread.** Whether the panel stays open across that switch, showing
the new Realm's conversation, or closes, is a UI question left open in the Stage 1 UI design.

**The Steward's context assembly gets simpler**, not harder: a Realm's notes are a set the
indexer can already produce, where "this note and its Realm" needed both.
