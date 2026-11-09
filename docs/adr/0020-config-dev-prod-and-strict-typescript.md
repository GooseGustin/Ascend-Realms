# Config lives outside the vault, with dev/prod separation, single-instance locking, and strict TypeScript

## Status

Accepted. This ADR records the operational defaults added by Session 2 and the Stage 1 review.

## Decision

Application configuration lives outside the vault, in the operating system's standard application-data directory. The vault remains the only place for user notes, Realm configuration, task data, Presets, Sessions, and plugin output.

The Service is one process per configuration directory. A second invocation for the same configuration directory exits with a clear "already running" message instead of starting a second Service.

The build uses one pinned Bun version and strict TypeScript settings. These are implementation constraints, not product features.

## Configuration locations

| Environment | Configuration directory | SQLite directory |
|---|---|---|
| Production | `%APPDATA%/ascend/` on Windows, `~/Library/Application Support/ascend/` on macOS, `~/.config/ascend/` on Linux | `<vault>/.ascend/` |
| Development | `%APPDATA%/ascend-dev/`, selected with `ASCEND_ENV=dev` or `--dev` | `<vault>/.ascend-dev/` |

The production configuration file is `config.json`. It contains the vault path, environment, port preferences, and other Service settings that are not vault content. The development path, port range, and SQLite directory are deliberately separate so dogfooding cannot mutate the production vault.

## CLI surface

The Stage 1 CLI exposes:

```text
ascend                       start the Service in the foreground
ascend --vault <path>        establish a vault on first run, then start
ascend start                 start the Service in the background
ascend stop                  stop the Service for this configuration directory
ascend status                show port, vault, uptime, git state, and index counts
ascend config get <key>      read one configuration value
ascend config set <key> <v>  write one configuration value
ascend --help                usage
ascend --version             version
```

Only `ascend`, `--vault`, and `--help` are required for the first build; the remaining commands are intentionally small and useful.

## Single-instance lock

The Service creates a lock file in its configuration directory. If another Service owns that lock, the new process exits with a clear error containing the existing port and vault path. The lock is released on normal shutdown and recovered on startup after a crash.

## Logging

Foreground runs write to stdout. All runs also append a rolling file at `<configuration-directory>/logs/service.log`, with five MB files and three rotations. The app tab can request the last N lines through `logs.tail` for diagnostics. Logs must not contain vault content, tokens, credentials, or model responses.

## Database migrations

SQLite schema files live in `packages/service/src/db/schema/` and are numbered. `bun:sqlite` is used with no ORM. A `meta` table records the applied schema version. Schema changes are applied in one transaction and are tested against an empty database, an existing database, and a forced rebuild.

## TypeScript and Bun

Pin the latest stable Bun release in `package.json` and add `.bun-version`; pre-release Bun is not acceptable. TypeScript is compiled with:

```json
{
  "strict": true,
  "noUncheckedIndexedAccess": true,
  "exactOptionalPropertyTypes": true,
  "noImplicitOverride": true
}
```

Committed application code uses `unknown` plus narrowing helpers instead of `any`.

## Why

The vault is user-owned and git-versioned. Putting the Service's operational configuration inside it would mix mutable runtime state with the user's durable record and would make dev/prod separation difficult. A single-instance lock prevents two processes from writing the same cache or starting duplicate timers. Strict typing and a pinned runtime make the new monorepo easier to reason about before application code exists.

## Consequences

- The vault path is established once and is visible in `ascend status`.
- Development and production never share configuration, ports, or SQLite state.
- The Service can be started and stopped without a tray icon.
- Schema evolution has a visible, testable migration path.
- ADR-0019 remains the Service-discovery mechanism; this ADR does not introduce a fixed port or discovery file.
