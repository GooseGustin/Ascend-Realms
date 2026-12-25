/**
 * The release's shape, in one place so the build script, the installers'
 * documentation and `ascend update` agree on file names (issue #165).
 */

/** One executable a release publishes. */
export interface ReleaseTarget {
  /** Node's `process.platform` for the machine that runs it. */
  platform: "win32" | "darwin" | "linux";
  /** Node's `process.arch`. */
  arch: "x64" | "arm64";
  /** The `bun build --compile --target` value. */
  bunTarget: string;
  /** The file name attached to the GitHub Release. */
  asset: string;
}

/** Windows x64, macOS arm64 and x64, Linux x64: the four the issue names. */
export const RELEASE_TARGETS: readonly ReleaseTarget[] = [
  { platform: "win32", arch: "x64", bunTarget: "bun-windows-x64", asset: "ascend-windows-x64.exe" },
  { platform: "darwin", arch: "arm64", bunTarget: "bun-darwin-arm64", asset: "ascend-macos-arm64" },
  { platform: "darwin", arch: "x64", bunTarget: "bun-darwin-x64", asset: "ascend-macos-x64" },
  { platform: "linux", arch: "x64", bunTarget: "bun-linux-x64", asset: "ascend-linux-x64" },
];

/** The checksum file attached beside the binaries: `<sha256>  <file name>` per line. */
export const CHECKSUMS_ASSET = "SHA256SUMS";

/** The release for a machine, or `undefined` when none is published for it. */
export function targetFor(platform: string, arch: string): ReleaseTarget | undefined {
  return RELEASE_TARGETS.find((target) => target.platform === platform && target.arch === arch);
}

/** Parses `sha256sum` output into a map from file name to lowercase hex digest. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    // `sha256sum` marks a binary file with a leading `*` on the name.
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (match?.[1] && match[2]) sums.set(match[2], match[1].toLowerCase());
  }
  return sums;
}

/** The SHA-256 of some bytes as lowercase hex. */
export function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}
