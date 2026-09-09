# Captured images are recompressed, content-addressed, and committed to the vault

Attachments stay inside the vault's git repository. Before writing one, the Service re-encodes
it to WebP at roughly quality 80, caps its longest edge at 1600px, and names it by the SHA-256
of the encoded bytes — `attachments/<hash>.webp`.

## Why this and not the alternatives

A misconception nearly drove a different design: git does not re-store a file on every commit.
It is content-addressed, so an unchanged image is one blob forever no matter how many commits
follow, and committing a note that *references* an image duplicates nothing. The 15-minute
auto-commit is therefore free for unchanged files. What grows is only the arrival of *new*
bytes, and those are permanent — deleting an image later leaves it in history.

Uncompressed, three captures a day is roughly 550 MB of image bytes per year, and about double
that on disk once the working copy and the git object are both counted. Re-encoding and
downscaling take a typical browser screenshot from 500 KB–2 MB to 60–120 KB, which brings the
year to roughly 200 MB on disk. Content-addressed names make a repeated capture cost nothing
and let the folder deduplicate itself.

**Gitignoring `attachments/`** was the main alternative. It keeps the repo pure text — instant
clones, meaningful diffs — but it means images are not backed up by the thing that backs up
everything else, and it needs a second mechanism to cover them. Rejected for now because a
self-contained vault, where cloning gets you everything, is the property worth protecting; and
because moving attachments out of git later is easy while moving them back in is not.

**Git LFS** was rejected outright: it still stores every version, adds a dependency and
server-side support, and complicates the promise that the vault is just Markdown files the user
owns.

**History rewriting** to drop old attachments works but is destructive, and the vault is the
backup.

## Consequences

**Re-encoding is lossy.** For screenshots of web pages this is invisible, but a capture where
pixel fidelity matters — a diagram to be zoomed into, a colour reference — is degraded
silently. The Service therefore needs an escape hatch: a way to keep a specific capture as
lossless PNG rather than compressing unconditionally.

**Compression happens in the capture path**, so a reader of that code will find image
processing where they expected a file write. It is deliberate and it is the single largest
lever on vault growth.

**If 200 MB/year still proves too much**, gitignoring `attachments/` remains available and is
the next step. Revisit rather than reaching for LFS.
