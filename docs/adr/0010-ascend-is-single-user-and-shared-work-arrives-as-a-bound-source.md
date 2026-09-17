# Ascend is single-user, and shared work arrives as a bound source

Ascend is for one person and one vault. It will not gain assignees, shared boards, permissions,
or a second contributor writing the same notes. Where work is genuinely shared, it enters the
app the way a repository already does — as a **bound source** that some other system owns and
Ascend only reports on.

The question this settles: the vault is a git repository, so a second contributor is one
`git clone` away, and it is tempting to read that as team project management for free.

## Why

Shared files are not shared state. Three decisions in `DESIGN.md` carry the single-user
assumption, and each would have to be reopened:

**Auto-commit is single-writer by construction.** The Service commits on a ~15-minute timer and
pushes, pulls on launch, and explicitly needs no merge strategy because there is one machine.
Add a second writer and an unattended background process is pushing into a remote that has
moved. It does not fail loudly; it fails as conflict markers written into a Note the user
authored, by a process they never look at. That is precisely the outcome the Steward's write
policy exists to prevent, arriving by another route.

**The index is per-machine and there is no change notification.** The checklist index rescans on
tab focus against `lastModified`. On one machine that is a caveat. With teammates it means the
Task pool shows the world as of the last pull, and a board that is routinely stale is worse than
no board.

**The model has one identity.** `/Core/` is defined as notes *about you*; the Steward's
knowledge base is `Profile.md`, `Schedule.md` and `Goals.md`; the Garden, Streaks, the Dungeon
and the blocking limb are all personal-discipline mechanics. There is no author, no assignee, no
permission, and — by ADR-0005 — no origin a teammate could reach, because the Service binds
loopback only.

The lighter version of this was already rejected once: the Accountability partner is a single
daily number, deliberately, because continuous exposure to another person was judged the wrong
trade.

## Considered Options

**Multi-contributor vault** — rejected above. It would require a merge strategy, a conflict UI,
identity in the file format, and a notification path, and it would trade away the local-first
premise for a category Ascend is not competing in.

**A shared realm alongside personal ones** was rejected as the same problem wearing a smaller
hat: the moment two people write it, every consequence above returns, and now the app has two
storage models to reason about.

**Bound sources, chosen.** GitHub, and later other feeds, already own assignment, permissions
and notification. The Coding Realm reports on repositories rather than replacing them, and the
email-triage plugin is the same shape: something else owns the shared state, a feed writes it in,
Ascend reads. This needs no architectural change, because it is what the app already does.

## Consequences

**Team features are out of scope, not deferred.** Requests for assignment, shared boards or
multi-user vaults are answered with a bound source or declined.

**Hosted vault sync (ADR-0012) syncs one user's machines, not several users.** Multi-device is a
supported future; multi-writer is not. A merge strategy is still needed for one user on two
machines — that is a smaller problem, and [ADR-0014](0014-the-vault-is-single-machine-at-v1-and-multi-device-by-destination.md)
answers it. *(The last-writer-wins suggestion made here was rejected there: it deletes the loser
with no signal, and the file most likely to be edited on two machines is the daily note.)*

**Nothing in the file format needs to change to keep this door open.** Should the decision ever
be revisited, the vault is still plain Markdown in git, which is the most portable starting point
available. What would have to be built is the merge, identity and notification machinery listed
above — a different product, not a feature.
