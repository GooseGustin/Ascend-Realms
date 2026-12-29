# A sync conflict is resolved note by note in the app

Status: accepted (issue #195). Builds on ADR-0014.

## Decision

When a pull conflicts, the git layer still aborts, halts and notifies, and resolves nothing on its
own (ADR-0014). What changes is that the app now lets the user resolve it, one note at a time, with
three choices:

- **Keep this computer's version.** The local note stays; the other computer's edit is dropped from
  the live note. If the note was deleted here, it stays deleted.
- **Keep the other computer's version.** The other computer's note replaces the local one. If it was
  deleted there, it is deleted here.
- **Keep both.** This computer's note stays where it is, and the other computer's version is saved
  beside it as a separate note named `<name> (other computer YYYY-MM-DD).<ext>` (a number is added
  if that name is taken). The user then copies across whatever they want by hand.

No choice ever writes conflict markers or mixed text into a note, so the vault stays legible to
Obsidian and to Claude Code. Nothing is lost for good either: every version that was committed stays
in git history.

The user must choose for every conflicted note before anything is applied. The Service then:

1. fetches the remote's head, and checks the choices cover exactly the paths the halt recorded;
2. saves uncommitted edits in a commit of their own, so the merge starts from a clean tree;
3. runs `git merge --no-commit` with the remote's head, applies each choice, adds any conflict copy,
   and commits the result as one merge commit, `ascend: resolve sync conflict (N notes)`;
4. lifts the halt and pushes. The push is a fast-forward, because the merge commit has the remote's
   head as a parent.

If the merge turns up a conflicted note the halt did not record (the remote moved again), nothing is
applied: the merge is aborted and the app asks the user to look again.

The list of conflicts shows a short preview of each side, so the choice is not made blind. The
existing "Resume" button stays for a user who fixed the conflict themselves in a git client.

## Why

A merge commit rather than a rebase: a rebase replays this computer's commits one at a time onto the
remote, and the commit that conflicted would conflict again, so the user's choice could not be
recorded in one place. A merge commit holds the whole resolution, and the push after it does not need
a second pull.

Per note rather than per hunk: the likeliest conflict is a Daily Note edited on both computers. The
user knows which computer's day they want, and a hunk-by-hunk editor is a much larger piece of work
for a rare event.

A separate conflict copy rather than markers or an appended section: markers break the note for
Obsidian and look like corruption to someone who was not watching (ADR-0014 rejected them for the same
reason), and an appended section mixes two edits and can break a Daily Note's structure.

## Rejected

- **Resolving automatically**, last-writer-wins or otherwise: rejected in ADR-0014. The loser is lost
  with no signal.
- **A side-by-side editor that merges by hand**: the most flexible, and by far the most UI work. It
  can come later if conflicts turn out to be common; the three choices do not stand in its way.
- **Offering only keep-mine and keep-theirs**: the user would have to lose one side's edits to
  continue, and the Daily Note is the file most likely to hold both.
- **Rebasing after resolving**: see above.

## Consequences

- A resolution is a merge commit, so the vault's history is no longer a straight line after one. This
  is acceptable for a single user's two computers.
- If the remote moves again between the merge and the push, the push fails. The halt is already
  lifted, so the next sync pull-rebases a history that now contains a merge commit, and may halt
  again. Nothing is lost, and the user resolves again.
- The conflict copy is an ordinary note in the vault, so it syncs to the other computer like any
  other, and the user deletes it when they are done with it.
- A note that was deleted on one side and edited on the other is covered by the same three choices.
- Binary files (attachments) are handled by the same choices; their previews are left out.
