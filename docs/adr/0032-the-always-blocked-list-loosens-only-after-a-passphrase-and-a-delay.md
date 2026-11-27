# The Always-Blocked List loosens only after a passphrase and a delay

The Always-Blocked List lives in the vault, in `Core/Blocklist.md`, but the file is a request, not a command. Adding a site or category applies at once. Removing one, whether from Settings or by editing the file in Obsidian, becomes a **pending removal** that applies only after the Lock Passphrase is entered **and** 24 hours have passed. The Service keeps the list it last enforced in SQLite, compares the file against it on every rescan, and shows pending removals in Settings with a countdown and a cancel action. Removing a category, such as `adult`, follows the same rule.

This list blocks whether or not a Dungeon is running, and no Preset or Realm allowlist can reopen a site on it (ADR-0018, step 1).

## Why

The list exists for sites the user has decided, in a calm moment, never to visit — pornography being the motivating case. Friction that disappears on impulse is no friction. An urge passes within the 24 hours; a considered change of mind survives them. Since every vault file is plain Markdown the user can edit outside Ascend, a lock that read the file as truth would be bypassed by one edit, so the file has to be loosened on the Service's terms.

The passphrase is stored as a hash in the OS credential store (ADR-0016), never in the vault or SQLite. The user may set it, or hand setup to a trusted person so the user never knows it. A forgotten passphrase is recovered by waiting seven days, so the lock can never be permanent.

## Considered Options

**Keeping the list outside the vault**, in the Service config, was rejected: the file could not bypass it, but it would break "Markdown is the only source of truth", and the list would not survive a restore or follow a second machine.

**A passphrase with no delay** was rejected because a passphrase the user knows is typed in the same impulse it is meant to resist.

## Consequences

- This is the one place where a vault file does not take effect on rescan. The divergence is visible: Settings shows what is enforced and what is pending.
- If SQLite is lost, the Service rebuilds the enforced list from the file. A removal made in the file while the cache was gone is therefore not delayed; this accepted hole needs deliberate deletion of `.ascend/`.
- Ascend cannot stop the user from disabling the extension, using a browser without it, using Incognito without extension access, or using another device. It records "protection off" periods it can detect, and the docs recommend a filtering DNS resolver as the stronger layer.
