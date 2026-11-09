# The vault is single-machine at v1 and multi-device by destination

v1 ships **single-machine**. The hosted remote is backup, not sync, and no conflict can occur
when no remote is configured. Multi-device is the destination, so the git layer is written from
the start as though it may be behind, and three seams are left open rather than retrofitted:

1. Sessions and Presets live in the vault from day one (ADR-0013).
2. Every auto-push is preceded by a pull-rebase, even when nothing can conflict.
3. Identity has a place to slot in (ADR-0016).

A remote is an optional setting. With no remote, pull-rebase is a no-op, push is skipped, and
local commits continue on the same timer. When a remote is configured, the Service pulls and
rebases before pushing; on conflict it halts auto-commit, leaves both versions intact, resolves
nothing unattended, and says so.

## Why

Backup-only is not a different architecture from sync — it is the same `git push` with one
device. What v1 skips is *operating a server*, which is the expensive part, not the design.
Shipping something a user can hold is worth more than a sync story nobody is using yet.

But `DESIGN.md` §4's "**Single machine**, so no merge strategy is needed" could not survive
ADR-0012, which sells sync. Two Services auto-committing every fifteen minutes on a laptop and a
desktop are two writers, and git does not care that they belong to the same person. Unattended
conflict resolution is how a vault gets quietly wrecked by a process the user never looks at —
the same reasoning that gave the Steward a diff-and-approve policy for notes it did not author,
applied to storage.

Halting is not enough on its own. The Service is a background process and the workspace is a
*pinned tab* that may go unopened for days, so a silent halt converts one bad merge into a week
of false confidence — worse than the failure it replaced.

## Considered Options

**Last-writer-wins per file**, floated in ADR-0010, was rejected once examined: the loser is
deleted with no signal, and the file most likely to be edited on two machines is the daily note.

**Automatic merge with conflict markers** was rejected — markers written into a note by a
background process are indistinguishable from corruption to a user who was not watching, and they
break the note for Obsidian too.

**A lock file in the repo** was rejected as a distributed-systems answer to a problem that one
person switching machines does not have.

## Consequences

**A stalled sync is a Reminder-class notification**, fired through the extension on the path that
Reminders and blocking already use, plus a persistent sync-state indicator in the app tab. The
rule: **the Service never fails quietly on anything that stops the vault being saved** — the
same commitment ADR-0005 made about the WebSocket refusing to fail silently at blocking.

**There is no conflict-resolution UI in v1**, because there are no conflicts when the remote is
off. It arrives with multi-device, and until then the halt-and-notify path is exercised only by a
user who edits the remote by hand.

**The pull-rebase is dead code in v1** and should stay anyway. Adding it later means touching the
most dangerous code in the app, after users depend on it.

## Consent

The Service never runs `git init` and never auto-commits without an explicit user action. A vault
counts as a repository only if `git rev-parse --show-toplevel` equals the vault path; a vault
nested in another repository is reported as nested and the parent is never touched. Consent is
given by `POST /api/git/init` (init + gitignore + first snapshot, only if no repo) or `POST
/api/git/enable` (existing repo). `POST /api/git/decline` records "declined" and stops asking.
Commit messages: `ascend: save YYYY-MM-DD HH:mm (N files)`, `ascend: save on quit ...`,
`ascend: initial vault snapshot`. The Service pushes only when the vault's OWN repo has a remote.