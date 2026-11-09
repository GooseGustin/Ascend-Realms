# Deleted notes go to a trash in the cache directory

When a note, folder, or inbox block is deleted, it is moved to `<cache dir>/trash/<yyyymmddThhmmss>-<slug>/` with a `manifest.json` recording `originalPath`, `deletedAt`, `kind` (note|folder|inbox-block), and `noteId` (when applicable). The content sits beside the manifest. The cache directory is gitignored, so the trash is machine-local; this is accepted because an uncommitted deleted note is otherwise unrecoverable.

## Why

Hard delete (`rm -f`) leaves no recovery path. A trash inside the vault would be committed and pollute history. A trash in the cache directory (`.ascend/` or `.ascend-dev/`) is machine-local, survives Service restarts, and can be purged automatically. The 15-day retention balances recoverability with disk hygiene.

## Considered Options

**Hard delete** — rejected: no undo, violates user trust.

**Trash inside vault** (`<vault>/.trash/`) — rejected: would be committed unless gitignored, pollutes the user's notes folder.

**OS trash only** — rejected: cross-platform inconsistency (Windows PowerShell, macOS osascript, Linux gio); no manifest for programmatic restore; no 15-day grace before OS trash.

**Cache-directory trash with OS-trash fallback** — chosen: machine-local, manifest enables programmatic restore, 15-day grace before OS trash, retry on OS-trash failure.

## Consequences

**Location**: `<cache dir>/trash/<yyyymmddThhmmss>-<slug>/` with `manifest.json` and content file/folder beside it.

**Retention**: configurable via `trashRetentionDays` (default 15). After expiry, entry is sent to OS trash (Windows: PowerShell with `[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile/DeleteDirectory` and `RecycleOption.SendToRecycleBin` via environment variable `ASCEND_TRASH_PATH` — never interpolated; macOS: `osascript`; Linux: `gio trash`). If OS trash fails, entry stays and is retried; the Service never silently hard-deletes.

**Purge**: runs at startup and every 6 hours.

**Restore**: a service function and a Settings action. Restores to `originalPath`; if that path now exists, restores to a unique name via `uniquePath`; never overwrites.

**Inbound links**: left broken (the backlink index already keeps a null target).

**Triage Drop and expired reviewed inbox blocks**: use the same trash with `kind: "inbox-block"`.

**All-or-nothing**: the move to trash is a single `fs.rename` (same volume) plus manifest write. If manifest write fails, the rename is reverted.