import path from "node:path";
import { lstat, realpath } from "node:fs/promises";

/**
 * The one guard for paths that arrive from outside the Service.
 *
 * Every route that names a file or folder by path resolves it here before it
 * reads, writes, moves or deletes anything. Containment used to be checked in
 * each module separately, lexically and with different rules, and the gaps
 * between those checks were the bugs. Keeping one guard means a rule added
 * here protects every route at once.
 *
 * The rules, in order:
 *
 * 1. The path is vault-relative POSIX, as `@ascend/shared` defines it. A
 *    backslash, a colon (a drive letter or an NTFS stream), a leading slash, a
 *    control character, an empty segment, `.` or `..` is refused rather than
 *    normalised, because normalising is where a crafted path gets its chance.
 * 2. No segment may start with a dot. That covers `.git`, `.ascend` and
 *    `.obsidian` in every letter case at once, which matters on the
 *    case-insensitive filesystems of Windows and macOS. The one exception is a
 *    note route naming a Realm's own `.realm.md`.
 * 3. On Windows no segment may end in a dot or a space, which Windows silently
 *    strips, so `Core.` and `Core ` would otherwise name something other than
 *    they say.
 * 4. A note route accepts only `.md` files.
 * 5. The deepest part of the path that exists is resolved with `realpath`, so
 *    a symlink or junction that leads out of the vault is refused, and the
 *    rules above are applied again to the real path. That second pass catches
 *    a link into a dot-folder and any spelling the filesystem treats as the
 *    same name.
 */

/** What a path is expected to name, which decides the rules applied to it. */
export type VaultPathKind =
  /** A Markdown note: `.md` only, and a Realm's `.realm.md` is allowed. */
  | "note"
  /** Any existing-or-new file or folder that is not the vault root. */
  | "entry"
  /** A folder, where the empty string means the vault root. */
  | "folder";

/** A path that passed the guard. */
export interface VaultPath {
  /** The absolute path to act on, under the vault root. */
  absolute: string;
  /**
   * The canonical vault-relative POSIX path, after links were followed and the
   * filesystem's own spelling taken. Path-based rules, such as whether a note
   * is a Daily Note, are decided on this and never on the raw request string.
   */
  relative: string;
}

const REALM_CONFIG = ".realm.md";

function refuse(value: unknown): never {
  const shown = typeof value === "string" ? value : String(value);
  throw new Error(`Path is outside the vault or not allowed: ${shown}`);
}

/**
 * The lexical rules, applied once to the request and once to the resolved
 * path. Returns the segments of an acceptable path, or throws.
 */
function checkSegments(value: string, kind: VaultPathKind, original: unknown): string[] {
  if (value === "") {
    if (kind === "folder") return [];
    refuse(original);
  }
  // A backslash is a separator on Windows and a name character elsewhere;
  // either way it is not part of the POSIX path the API speaks. A colon is a
  // drive letter or an alternate data stream. Neither belongs in a note path.
  if (/[\\:\u0000-\u001f]/.test(value) || value.startsWith("/")) refuse(original);
  const segments = value.split("/");
  segments.forEach((segment, index) => {
    const isLast = index === segments.length - 1;
    if (segment === "" || segment === "." || segment === "..") refuse(original);
    // Only Windows strips a trailing dot or space; elsewhere such a name is
    // ordinary, and a vault synced from a Mac may well hold one.
    if (process.platform === "win32" && /[. ]$/.test(segment)) refuse(original);
    if (segment.startsWith(".") && !(kind === "note" && isLast && segment === REALM_CONFIG)) {
      refuse(original);
    }
  });
  if (kind === "note" && !(segments[segments.length - 1] ?? "").endsWith(".md")) refuse(original);
  return segments;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

/**
 * Resolves a path from a request to a place inside the vault, or throws.
 * See the module comment for the rules; `kind` says what the path must name.
 */
export async function resolveVaultEntry(
  vault: string,
  value: unknown,
  kind: VaultPathKind,
): Promise<VaultPath> {
  const root = path.resolve(vault);
  if (path.parse(root).root === root) throw new Error(`Vault cannot be at drive root: ${vault}`);
  if (typeof value !== "string") refuse(value);
  const segments = checkSegments(value, kind, value);
  const realRoot = await realpath(root);

  // Walk back from the full path to the deepest part that exists, and
  // resolve that. What lies beyond it does not exist yet, so it cannot be a
  // link, and its segments have already been checked.
  let existing = segments.length;
  let realExisting = realRoot;
  for (; existing > 0; existing -= 1) {
    try {
      realExisting = await realpath(path.join(root, ...segments.slice(0, existing)));
      break;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  // `realpath` reports a dangling link as missing. Writing to it would
  // create whatever it points at, so the first missing segment must be
  // truly absent, not a link to nowhere.
  if (existing < segments.length) {
    const next = path.join(root, ...segments.slice(0, existing + 1));
    const present = await lstat(next).then(
      () => true,
      (error: unknown) => {
        if (isMissing(error)) return false;
        throw error;
      },
    );
    if (present) refuse(value);
  }
  if (!isInside(realRoot, realExisting)) refuse(value);

  const relative = [
    ...path.relative(realRoot, realExisting).split(path.sep).filter(Boolean),
    ...segments.slice(existing),
  ].join("/");
  const canonical = checkSegments(relative, kind, value);
  return { absolute: path.join(root, ...canonical), relative };
}

/** Resolves a note path from a request: a `.md` file inside the vault, outside every dot-folder. */
export function resolveVaultNote(vault: string, value: unknown): Promise<VaultPath> {
  return resolveVaultEntry(vault, value, "note");
}

/**
 * Why one file or folder name, read from somewhere that is not the vault,
 * could not live in the vault, or undefined when it could. This applies the
 * guard's lexical rules (the characters rule 1 refuses, rule 2's leading dot
 * and rule 3's trailing dot or space on Windows) to a single segment, so the
 * importer can skip such a name and say why rather than fail the whole copy.
 * It never relaxes a rule: whatever it accepts, {@link resolveVaultEntry}
 * accepts too.
 */
export function vaultNameProblem(name: string): string | undefined {
  if (name === "" || name === "." || name === "..") return "not a usable name";
  if (name.startsWith(".")) return "hidden (starts with a dot)";
  if (/[\\:\u0000-\u001f]/.test(name)) return "name contains a colon, backslash or control character";
  if (process.platform === "win32" && /[. ]$/.test(name)) {
    return "name ends in a dot or a space, which Windows strips";
  }
  return undefined;
}

/**
 * Checks a single name a request supplies for a new Realm, project or a
 * rename, and returns it trimmed. A name is one path segment, so it may not
 * contain a separator or a colon, may not be `.` or `..`, may not start with
 * a dot (that would hide it, or name `.git`), and may not end in a dot or a
 * space, which Windows strips.
 */
export function assertPlainName(value: unknown, what: string): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (
    !name ||
    name.startsWith(".") ||
    /[. ]$/.test(name) ||
    /[/\\:\u0000-\u001f]/.test(name)
  ) {
    throw new Error(`Invalid ${what} name: ${String(value)}`);
  }
  return name;
}

/**
 * A vault-relative path after `from` moved to `to`: rewritten when it is
 * `from` or lies beneath it, otherwise returned as it was. `Notes II` is not
 * beneath `Notes`; only a whole segment matches.
 */
export function remapPath(value: string, from: string, to: string): string {
  return value === from || value.startsWith(`${from}/`) ? `${to}${value.slice(from.length)}` : value;
}
