import { secrets } from "bun";
import type { Environment } from "@ascend/shared";

/**
 * Where the Lock Passphrase's hash is kept (issue #16, ADR-0032): the OS
 * credential store, which ADR-0016 makes the only home for a credential.
 * Never the vault, which is plain Markdown pushed to a remote, and never
 * SQLite, which sits in the vault's `.ascend/` folder.
 *
 * The interface is deliberately small, one secret with get, set and clear,
 * so tests replace it with an in-memory fake and never touch the real store.
 * It holds a hash only: hashing and verifying are `passphrase.ts`'s job, so no
 * implementation of this interface ever sees the passphrase itself.
 */
export interface CredentialStore {
  /** The stored hash, or `undefined` when none is set. */
  get: () => Promise<string | undefined>;
  set: (hash: string) => Promise<void>;
  clear: () => Promise<void>;
}

/**
 * The OS credential store through `Bun.secrets`: Windows Credential Manager,
 * the macOS Keychain or libsecret. Development keeps its own entry, as it
 * keeps its own config directory, so a dev vault never shares a lock with
 * the real one.
 */
export function osCredentialStore(environment: Environment): CredentialStore {
  const key = {
    service: environment === "development" ? "ascend-dev" : "ascend",
    name: "lock-passphrase",
  };
  return {
    get: async () => (await secrets.get(key)) ?? undefined,
    set: async (hash) => {
      await secrets.set({ ...key, value: hash });
    },
    clear: async () => {
      await secrets.delete(key);
    },
  };
}

/** An in-memory store, for tests and for a context that has no OS store to reach. */
export function memoryCredentialStore(initial?: string | undefined): CredentialStore {
  let hash = initial;
  return {
    get: async () => hash,
    set: async (next) => {
      hash = next;
    },
    clear: async () => {
      hash = undefined;
    },
  };
}
