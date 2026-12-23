import path from "node:path";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { locateFrontmatter } from "./frontmatter.js";
import { isNotFound, listMarkdownFiles, statIfExists, writeFileAtomic } from "./vault.js";
import { remapWidgetSources } from "./widgets.js";
import { assertPlainName, resolveVaultEntry } from "./vault-path.js";
import { type PathMove, rewriteMovedLinks } from "./links.js";
import { withFileLocks } from "./write-lock.js";
import { remapPrivate } from "./private-notes.js";

/**
 * Moving and copying notes and folders.
 *
 * The vault is the source of truth and the user owns it, so these do what the
 * same operation in a file manager would, plus one thing: a rename or move
 * rewrites the `[[wiki links]]` that pointed at what moved (ADR-0030), the
 * way Obsidian does, because a vault whose links break on rename is one its
 * owner stops trusting. A copy rewrites nothing; the original is still there.
 *
 * `path` is authoritative (ADR-0021), which is what makes a move meaningful:
 * moving a folder into `Projects/` is how a folder becomes a project.
 */

export interface Relocation {
  from: string;
  to: string;
  rewritten?: Array<{ path: string; count: number }>;
}

/**
 * Realm roots are structure, not content. Renaming a Realm is a different
 * operation with its own rules (the `number` and `.realm.md` have to travel
 * with it), so it is not reachable from a file move. `.realm.md` itself, and
 * every dot-folder, never get this far: the vault path guard refuses them.
 */
function assertMovable(relative: string): void {
  // A note at the vault root is content, not a Realm: bootstrap no longer
  // moves root notes into Core, so `README.md` and its like stay movable.
  if (relative.split("/").length === 1 && !relative.toLowerCase().endsWith(".md")) {
    throw new Error("A Realm is not moved from the explorer.");
  }
}

/** A folder cannot be moved inside itself, which would otherwise delete it. */
function assertNotDescendant(from: string, to: string): void {
  const normalisedFrom = from.replace(/\/+$/, "");
  if (to === normalisedFrom || to.startsWith(`${normalisedFrom}/`)) {
    throw new Error("A folder cannot be moved inside itself.");
  }
}

async function freeDestination(directory: string, name: string): Promise<string> {
  const extension = name.endsWith(".md") ? ".md" : "";
  const stem = extension ? name.slice(0, -extension.length) : name;
  await mkdir(directory, { recursive: true });
  // An unreadable folder must not look empty: the first name would then look
  // free, and a rename onto a taken name replaces what holds it.
  const existing = new Set(
    await readdir(directory).catch((error: unknown) => {
      if (isNotFound(error)) return [] as string[];
      throw error;
    }),
  );
  if (!existing.has(name)) return path.join(directory, name);
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${stem} ${index}${extension}`;
    if (!existing.has(candidate)) return path.join(directory, candidate);
  }
  throw new Error(`Unable to find a free name for ${name} in ${directory}`);
}

async function plan(
  vault: string,
  source: string,
  destinationFolder: string,
): Promise<{
  from: string;
  sourcePath: string;
  targetPath: string;
}> {
  // A folder may arrive with a trailing slash, so that alone is trimmed
  // before the guard, which refuses empty segments.
  const resolvedSource = await resolveVaultEntry(vault, source.replace(/\/+$/, ""), "entry");
  const resolvedFolder = await resolveVaultEntry(vault, destinationFolder.replace(/\/+$/, ""), "folder");
  // Both checks run on the resolved paths, so a different letter case or a
  // link cannot make a folder look like it is not its own descendant.
  assertMovable(resolvedSource.relative);
  assertNotDescendant(resolvedSource.relative, resolvedFolder.relative);

  const sourcePath = resolvedSource.absolute;
  const destinationPath = resolvedFolder.absolute;

  const entry = await statIfExists(sourcePath);
  if (entry === undefined) throw new Error(`${source} no longer exists.`);
  const destination = await statIfExists(destinationPath);
  if (destination === undefined || !destination.isDirectory()) {
    throw new Error(`${destinationFolder} is not a folder.`);
  }

  const name = resolvedSource.relative.split("/").pop() ?? resolvedSource.relative;
  return {
    from: resolvedSource.relative,
    sourcePath,
    targetPath: await freeDestination(destinationPath, name),
  };
}

export async function moveEntry(
  vault: string,
  source: string,
  destinationFolder: string,
): Promise<Relocation> {
  const { from, sourcePath, targetPath } = await plan(vault, source, destinationFolder);
  if (path.resolve(sourcePath) === path.resolve(targetPath)) {
    throw new Error("That is already where it lives.");
  }
  // A save to the note mid-move would recreate it at the old path.
  await withFileLocks([sourcePath, targetPath], () => rename(sourcePath, targetPath));
  const rewritten = await rewriteOrMoveBack(vault, from, sourcePath, targetPath);
  // After the rewrite, so a move that was undone leaves the list as it was.
  await remapPrivate(vault, from, toRelative(vault, targetPath));
  return { from, to: toRelative(vault, targetPath), rewritten };
}

/**
 * Rewrites what pointed at `from` now that it lives at `targetPath`, or, if
 * that fails, moves the entry back to `sourcePath` before rethrowing. The
 * rewrite has already restored every file it wrote, so the vault is left as
 * it was before the rename (ADR-0030: all-or-nothing).
 *
 * Moving back never replaces something: if a save or a sync recreated the
 * old path meanwhile, the entry stays where it was moved. Either way the
 * rewrite's own failure is what the caller sees, with where the entry now
 * lives added when it could not go back.
 */
async function rewriteOrMoveBack(
  vault: string,
  from: string,
  sourcePath: string,
  targetPath: string,
): Promise<Array<{ path: string; count: number }>> {
  const to = toRelative(vault, targetPath);
  try {
    return await rewriteInboundLinks(vault, from, to);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const stuck = (why: string) =>
      new Error(`${reason}. ${from} could not be moved back, so it stays at ${to}: ${why}`, { cause: error });
    const backError = await withFileLocks([sourcePath, targetPath], async () => {
      // A case-only rename names one entry by both paths, which is not a clash.
      const occupied =
        (await statIfExists(sourcePath)) !== undefined && !(await isSameEntry(sourcePath, targetPath));
      if (occupied) return stuck("something new is at the old path");
      await rename(targetPath, sourcePath);
      return undefined;
    }).catch((moveError: unknown) => stuck(moveError instanceof Error ? moveError.message : String(moveError)));
    throw backError ?? error;
  }
}

/**
 * Rename a note or folder within the same folder.
 * This is a move within the same parent folder.
 * Also rewrites inbound wiki links.
 */
export async function renameEntry(
  vault: string,
  source: string,
  newName: string,
): Promise<Relocation & { rewritten: Array<{ path: string; count: number }> }> {
  const resolvedSource = await resolveVaultEntry(vault, source.replace(/\/+$/, ""), "entry");
  const from = resolvedSource.relative;
  // A rename reaches the same files a move does, so the same rule applies:
  // renaming a Realm root or `Core` would make the Realm vanish.
  assertMovable(from);
  const extension = from.endsWith(".md") ? ".md" : "";
  const name = assertPlainName(newName, "file or folder");
  const stem = extension ? name.replace(/\.md$/, "") : name;
  const newNameWithExt = `${stem}${extension}`;
  const currentName = path.basename(resolvedSource.absolute);

  if (newNameWithExt === currentName) {
    throw new Error("That is already the name.");
  }

  // The new name goes back through the guard as a whole path, so it lands
  // beside the source and nowhere else, whatever it was spelled as.
  const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const guarded = await resolveVaultEntry(vault, `${parent}${newNameWithExt}`, "entry");

  // On a case-insensitive filesystem, `b.md` beside `B.md` names the same
  // file, so the guard reports it under its current spelling and a stat finds
  // it. That is a change of case, not a clash. It is told apart from a real
  // second file by identity, which also keeps a case-sensitive filesystem
  // from renaming onto a different `b.md`.
  const caseOnly = newNameWithExt.toLowerCase() === currentName.toLowerCase();
  const existing = await statIfExists(guarded.absolute);
  if (existing && !(caseOnly && (await isSameEntry(resolvedSource.absolute, guarded.absolute)))) {
    throw new Error("A file or folder with that name already exists.");
  }
  const target = caseOnly
    ? {
        absolute: path.join(path.dirname(resolvedSource.absolute), newNameWithExt),
        relative: `${parent}${newNameWithExt}`,
      }
    : guarded;

  await withFileLocks([resolvedSource.absolute, target.absolute], () =>
    rename(resolvedSource.absolute, target.absolute),
  );
  const rewritten = await rewriteOrMoveBack(vault, from, resolvedSource.absolute, target.absolute);
  await remapPrivate(vault, from, target.relative);
  return { from, to: target.relative, rewritten };
}

/** Whether two paths name one file or folder on disk, by device and inode. */
async function isSameEntry(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
  return first.dev === second.dev && first.ino === second.ino;
}

/**
 * Rewrites inbound `[[wiki links]]` after `from` became `to` on disk (ADR-0030),
 * and every Realm's widget `source:` that named it (ADR-0035).
 * `from` may be a note or a folder; a folder moves every note beneath it.
 *
 * The listing is read after the rename, so the vault as it was before is
 * reconstructed by mapping each moved path back. All rewrites are computed in
 * memory first, then written atomically; if any write fails, the ones already
 * written are restored and the error is rethrown, so no note is left half-moved.
 */
export async function rewriteInboundLinks(
  vault: string,
  from: string,
  to: string,
): Promise<Array<{ path: string; count: number }>> {
  const listed = await listMarkdownFiles(vault);
  const after = listed.filter((file) => !file.split("/").some((part) => part.startsWith(".")));
  // Each Realm's `.realm.md` may name what moved as a widget `source:`
  // (ADR-0035). It is rewritten in this same pass, so a failure undoes it
  // with the links rather than leaving a Layout pointing at nothing.
  const configs = new Set(listed.filter((file) => /^[^./][^/]*\/\.realm\.md$/.test(file)));
  const moved = (file: string) => file === to || file.startsWith(`${to}/`);
  const moves: PathMove[] = after
    .filter(moved)
    .map((file) => ({ from: `${from}${file.slice(to.length)}`, to: file }));
  const before = after.map((file) => (moved(file) ? `${from}${file.slice(to.length)}` : file));

  type Change = { path: string; original: string; next: string; count: number };
  const rewrite = async (files: string[]): Promise<Change[]> => {
    const found: Change[] = [];
    for (const file of files) {
      const original = await readFile(path.join(vault, file), "utf8");
      const { content, count } = configs.has(file)
        ? remapWidgetSources(original, file.split("/")[0] ?? "", from, to)
        : rewriteMovedLinks(original, moves, before, after);
      if (count > 0) found.push({ path: file, original, next: content, count });
    }
    return found;
  };

  // The notes that link in are found first, then locked together and read
  // again under the lock, so a tick or a save landing in between is kept.
  const candidates = moves.length === 0 ? [...configs] : [...after, ...configs];
  const linking = (await rewrite(candidates)).map((change) => change.path);
  if (linking.length === 0) return [];
  const changes = await withFileLocks(
    linking.map((file) => path.join(vault, file)),
    async () => {
      const fresh = await rewrite(linking);
      const written: Change[] = [];
      try {
        for (const change of fresh) {
          await writeFileAtomic(path.join(vault, change.path), change.next);
          written.push(change);
        }
      } catch (error) {
        for (const change of written) {
          await writeFileAtomic(path.join(vault, change.path), change.original);
        }
        throw error;
      }
      return fresh;
    },
  );

  return changes.map(({ path: file, count }) => ({ path: file, count }));
}

export async function copyEntry(
  vault: string,
  source: string,
  destinationFolder: string,
): Promise<Relocation> {
  const { from, sourcePath, targetPath } = await plan(vault, source, destinationFolder);
  await cp(sourcePath, targetPath, { recursive: true, force: false, errorOnExist: true });
  await reidentify(targetPath);
  return { from, to: toRelative(vault, targetPath) };
}

async function reidentify(target: string): Promise<void> {
  const entry = await stat(target);
  if (entry.isDirectory()) {
    for (const child of await readdir(target)) await reidentify(path.join(target, child));
    return;
  }
  if (!target.endsWith(".md")) return;
  // The block is found the parser's way, so a copy of a note saved with CRLF
  // or a byte-order mark gets a new id too, instead of sharing the original's.
  const bounds = locateFrontmatter(await readFile(target, "utf8"));
  if (!bounds) return;
  const lines = bounds.lines.map((line, index) => {
    if (index === 0 || index >= bounds.closing) return line;
    const ending = line.match(/\r?\n$/)?.[0] ?? "";
    if (/^id:\s*\S/.test(line)) return `id: ${randomUUID()}${ending}`;
    if (/^created:\s*\S/.test(line)) return `created: ${new Date().toISOString()}${ending}`;
    return line;
  });
  await writeFile(target, `${bounds.bom}${lines.join("")}`, "utf8");
}

function toRelative(vault: string, filePath: string): string {
  return path.relative(vault, filePath).replace(/\\/g, "/");
}
