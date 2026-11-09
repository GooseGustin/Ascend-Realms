# Inbox triage marks items reviewed then expires them

The Inbox is a single note at `Core/Inbox.md`. Items are blank-line-separated blocks; headings and the seed sentence "Captured links and text land here." are not items. Each item is identified by a content hash (SHA-256 of the block's trimmed text WITHOUT the reviewed marker), not by line number.

## Why

Line numbers shift when other items are added or removed. A content hash is stable across edits elsewhere in the file. The `%%reviewed:...%%` marker uses the same comment convention as `%%carried:N%%`. Expiring reviewed items after 24 hours keeps the inbox from becoming a graveyard; sending them to trash (not oblivion) preserves recoverability.

## Considered Options

**Line-number identification** — rejected: any edit above shifts every subsequent item, making "item 3" ambiguous.

**Content hash without reviewed marker** — chosen: stable identity; the reviewed marker is metadata, not content.

**Keep reviewed items forever** — rejected: inbox becomes a graveyard; badge count loses meaning.

**Expire to oblivion** — rejected: user has no recovery; 15-day trash is the safety net.

**Drop vs Keep semantics** — Drop is immediate (to trash, kind inbox-block). Keep appends `%%reviewed:YYYY-MM-DDTHH:mm%%` (local time); reviewed blocks leave the inbox 24 hours later (to trash, kind inbox-block) and are not counted in the explorer badge.

## Consequences

**File write order**: write the destination FIRST (task, note, or project), THEN remove the block. A failed destination write must leave the inbox byte-identical.

**Keep action**: appends the marker to the block's last line (replacing an existing marker).

**Drop action**: moves the block to the trash (kind "inbox-block"), then rewrites the inbox.

**File action**: destination = `{ kind:"realm-tasks", realm }` | `{ kind:"project", realm, project }` | `{ kind:"note", path }`. Task destinations reuse `createTask` with heading for projects; a task is the block's lines joined by one space with leading `> ` and bullet markers stripped; a note destination gets the block appended verbatim after a blank line.

**Sweep**: reviewed blocks older than 24h go to the trash and out of the inbox. Runs on startup, on the 30s poll, and on `GET /api/inbox`.

**Hash not found**: if the hash is not found (the file changed under us), throw a 409 "inbox changed, refresh".

**Line endings**: all rewrites preserve the file's line endings and use temp+rename.

**Count**: `countInboxItems` counts unreviewed items only.

**The Service rewrites a user-authored file unattended on the expiry sweep**. Accepted because the user set the policy and it is recoverable for 15 days.