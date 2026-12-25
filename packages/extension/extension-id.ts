import { createHash } from "node:crypto";
import path from "node:path";
import { EXTENSION_ID } from "../shared/src/extension.ts";

/**
 * Prints the extension ID a public key gives, and says whether it is the ID the
 * Service and the native host already trust (issue #165).
 *
 *   bun run extension-id                    the manifest's own key
 *   bun run extension-id <base64-key>       a key copied from a store dashboard
 *
 * A store's "public key" is the same base64 DER text the manifest's `key`
 * holds, so this answers "will the store's ID match `EXTENSION_ID`" before
 * anything is shipped. The private key is never needed and is not here.
 */
export function idFromKey(key: string): string {
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

if (import.meta.main) {
  const given = process.argv[2];
  const key =
    given ?? ((await Bun.file(path.join(import.meta.dirname, "manifest.json")).json()) as { key: string }).key;
  const id = idFromKey(key.replace(/\s+/g, ""));
  console.log(`ID from this key: ${id}`);
  console.log(`EXTENSION_ID in @ascend/shared: ${EXTENSION_ID}`);
  if (id === EXTENSION_ID) {
    console.log("They match.");
  } else {
    console.log("They differ. Set EXTENSION_ID, the manifest key and the host manifest to the store's ID together.");
    process.exitCode = 1;
  }
}
