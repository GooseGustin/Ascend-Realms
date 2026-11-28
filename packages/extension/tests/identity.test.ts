import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import path from "node:path";
import { EXTENSION_ID } from "@ascend/shared";

// Chromium derives an unpacked extension's ID from the manifest `key`: the
// SHA-256 of the DER public key, first 32 hex digits, each mapped 0-f to a-p.
// Chrome and Edge do the same, so one key gives one ID in both.
function idFromKey(key: string): string {
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

describe("extension identity", () => {
  test("the manifest key derives the ID the Service and native host trust", async () => {
    const manifest = (await Bun.file(path.join(import.meta.dirname, "..", "manifest.json")).json()) as {
      key: string;
      manifest_version: number;
      permissions: string[];
    };

    expect(idFromKey(manifest.key)).toBe(EXTENSION_ID);
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toContain("nativeMessaging");
  });
});
