# The Steward's beliefs live in Core notes, and chats anchor to the note they were opened in

Two decisions about where the Steward's state lives, taken together because they answer the
same question.

**What it believes about you is Markdown in `/Core/`** — `Profile.md`, `Schedule.md`,
`Goals.md`, written during onboarding and extended with use. Not a hidden table.

**A chat belongs to the note it was opened in.** It does not follow you between tabs; opening
the chat in a different note starts a different conversation, whose context is that note and
its Realm. Chat history is held in SQLite keyed by note path, and the Steward offers to write a
summary into the note when a conversation reaches a conclusion worth keeping.

## Why

If the Steward believes something wrong about you, you should be able to open a file and correct
it. An inspectable profile is the difference between an assistant that feels useful and one that
feels creepy, and it costs nothing here — the whole app already runs on *the note is truth, the
index is derived*. A profile in SQLite would also vanish from the vault, which is the one thing
the user actually backs up.

Anchoring chats follows from the same instinct. A single global chat accumulates one undifferentiated
thread across every subject, and its context is whatever happened to be on screen. Anchored chats
are addressable: the conversation about a project sits in the project note, and its context is
unambiguous without any window-tracking.

## Considered Options

**Appending chat transcripts to the note** was rejected: it turns every note you have discussed
into a transcript and destroys it as a note.

**SQLite alone, with no route into the vault**, was rejected because the reasoning behind a
decision then lives outside the only artefact that survives — hence the explicit "save summary
to note" action rather than an automatic write.

**A structured profile table** was rejected for the inspectability reason above. Inferred
patterns may still be cached in SQLite, but anything the Steward *believes* about the user must
be a file they can read and edit.

## Consequences

**Onboarding is how Core gets populated.** `Core/Schedule.md` had been named as the Steward's
schedule source without anything saying what wrote it or what shape it takes; the onboarding
conversation is the answer.

**Chats are lost when the vault is cloned elsewhere**, since they live in SQLite rather than the
vault. Accepted — they are working chatter, and anything worth keeping is saved into the note
deliberately.

**Renaming or moving a note must carry its chat**, because the key is the note path. That is
index work the `MetadataIndexer` is already gaining for `removeForPath` and `moveMetadata`.

*(The chat half is superseded by [ADR-0026](0026-chat-is-scoped-to-a-realm-and-docked-beside-the-page.md):
a Chat is scoped to a Realm and docked beside the widget page, because a panel that covers the
note it is about is useless, and a docked panel outlives any single note. The Core-notes half of
this ADR — what the Steward believes about the user lives in files they can edit — still stands.)*
