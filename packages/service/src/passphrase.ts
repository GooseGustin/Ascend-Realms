import type { Database } from "bun:sqlite";
import {
  PASSPHRASE_MIN_LENGTH,
  PASSPHRASE_RECOVERY_MS,
  type PassphraseHolder,
  type PassphraseStatus,
} from "@ascend/shared";
import type { CredentialStore } from "./credentials.js";
import { OperationError } from "./operations.js";

/**
 * The Lock Passphrase (issue #16, ADR-0032): the secret that authorises a
 * Pending Removal from the Always-Blocked List.
 *
 * Only an argon2id hash is ever kept, and only in the OS credential store,
 * behind `CredentialStore`. SQLite holds what is safe beside the cache: who
 * holds the passphrase, and when a recovery started. The passphrase itself is
 * never written, returned or logged anywhere.
 *
 * A forgotten passphrase is recovered by waiting: recovery starts a 7-day
 * wait, after which the hash is cleared and a new passphrase can be set. The
 * lock can therefore never be permanent, but it can never be dropped on
 * impulse either.
 */

/** What the lock needs: the cache, the credential store and a clock. */
export interface LockContext {
  database: Database;
  /** Absent in contexts that never touch the lock; every command then refuses. */
  credentials?: CredentialStore | undefined;
  now?: (() => number) | undefined;
}

interface LockRow {
  holder: PassphraseHolder | null;
  recovery_started_at: number | null;
}

function clock(context: LockContext): number {
  return (context.now ?? Date.now)();
}

function store(context: LockContext): CredentialStore {
  if (!context.credentials) {
    throw new OperationError("lock_unavailable", "The OS credential store is not available", 503);
  }
  return context.credentials;
}

function lockRow(database: Database): LockRow | undefined {
  return (
    (database
      .query("SELECT holder, recovery_started_at FROM lock_passphrase WHERE id = 1")
      .get() as LockRow | null) ?? undefined
  );
}

/** Whether the passphrase is set, who holds it, and when a recovery under way ends. */
export async function passphraseStatus(context: LockContext): Promise<PassphraseStatus> {
  const hash = context.credentials ? await context.credentials.get() : undefined;
  if (!hash) return { set: false };
  const row = lockRow(context.database);
  return {
    set: true,
    ...(row?.holder ? { holder: row.holder } : {}),
    ...(row?.recovery_started_at != null
      ? { recoveryEndsAt: row.recovery_started_at + PASSPHRASE_RECOVERY_MS }
      : {}),
  };
}

/**
 * Sets the Lock Passphrase. Refused while one is set: changing it would be a
 * way round the lock, so the only way to a new one is recovery's 7-day wait.
 */
export async function setPassphrase(context: LockContext, passphrase: unknown, holder: unknown): Promise<void> {
  if (typeof passphrase !== "string" || passphrase.length < PASSPHRASE_MIN_LENGTH) {
    throw new OperationError(
      "invalid_passphrase",
      `The Lock Passphrase needs at least ${PASSPHRASE_MIN_LENGTH} characters`,
      400,
      { field: "passphrase" },
    );
  }
  if (holder !== "self" && holder !== "trusted") {
    throw new OperationError("invalid_payload", '"holder" must be "self" or "trusted"');
  }
  const credentials = store(context);
  if (await credentials.get()) {
    throw new OperationError("lock_already_set", "The Lock Passphrase is already set", 409);
  }
  await credentials.set(await Bun.password.hash(passphrase, "argon2id"));
  context.database
    .query(
      `INSERT INTO lock_passphrase(id, holder, recovery_started_at) VALUES (1, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, recovery_started_at = NULL`,
    )
    .run(holder);
}

/**
 * Checks a passphrase against the stored hash, throwing `lock_not_set` or
 * `wrong_passphrase` rather than answering a boolean, so a caller cannot
 * forget to act on a wrong one.
 */
export async function verifyPassphrase(context: LockContext, passphrase: unknown): Promise<void> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new OperationError("invalid_payload", '"passphrase" must be a non-empty string', 400, {
      field: "passphrase",
    });
  }
  const hash = await store(context).get();
  if (!hash) {
    throw new OperationError("lock_not_set", "Set the Lock Passphrase first", 409);
  }
  if (!(await Bun.password.verify(passphrase, hash))) {
    throw new OperationError("wrong_passphrase", "That is not the Lock Passphrase", 403, { field: "passphrase" });
  }
}

/**
 * Starts the 7-day wait that clears a forgotten passphrase. Asking again
 * while one runs keeps the first start, so the wait can never be pushed back
 * or brought forward.
 */
export async function startRecovery(context: LockContext): Promise<void> {
  if (!(await store(context).get())) {
    throw new OperationError("lock_not_set", "There is no Lock Passphrase to recover", 409);
  }
  context.database
    .query(
      `INSERT INTO lock_passphrase(id, holder, recovery_started_at) VALUES (1, NULL, ?)
       ON CONFLICT(id) DO UPDATE SET recovery_started_at = COALESCE(recovery_started_at, excluded.recovery_started_at)`,
    )
    .run(clock(context));
}

/**
 * Clears the passphrase once a recovery's 7 days have passed. Run on the
 * Service clock; touches the credential store only when a recovery is due.
 * Returns whether it cleared one.
 */
export async function finishRecovery(context: LockContext): Promise<boolean> {
  const started = lockRow(context.database)?.recovery_started_at;
  if (started == null || clock(context) < started + PASSPHRASE_RECOVERY_MS) return false;
  await store(context).clear();
  context.database.query("DELETE FROM lock_passphrase WHERE id = 1").run();
  return true;
}
