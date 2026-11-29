import path from "node:path";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { listMarkdownFiles, writeFileAtomic } from "./vault.js";
import { assertPlainName, resolveVaultEntry } from "./vault-path.js";
import { type PathMove, rewriteMovedLinks } from "./links.js";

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
  if (relative.split("/").length === 1) throw new Error("A Realm is not moved from the explorer.");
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
  const existing = new Set(await readdir(directory).catch(() => [] as string[]));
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

  const entry = await stat(sourcePath).catch(() => null);
  if (entry === null) throw new Error(`${source} no longer exists.`);
  const destination = await stat(destinationPath).catch(() => null);
  if (destination === null || !destination.isDirectory()) {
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
  await rename(sourcePath, targetPath);
  
  // Rewrite inbound wiki links
  const rewritten = await rewriteInboundLinks(vault, from, toRelative(vault, targetPath));
  
  return { from, to: toRelative(vault, targetPath), rewritten };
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
  const extension = from.endsWith(".md") ? ".md" : "";
  const name = assertPlainName(newName, "file or folder");
  const stem = extension ? name.replace(/\.md$/, "") : name;
  const newNameWithExt = `${stem}${extension}`;

  // The new name goes back through the guard as a whole path, so it lands
  // beside the source and nowhere else, whatever it was spelled as.
  const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const target = await resolveVaultEntry(vault, `${parent}${newNameWithExt}`, "entry");

  const entry = await stat(target.absolute).catch(() => null);
  if (entry) {
    throw new Error("A file or folder with that name already exists.");
  }

  if (newNameWithExt === path.basename(resolvedSource.absolute)) {
    throw new Error("That is already the name.");
  }

  await rename(resolvedSource.absolute, target.absolute);

  // Rewrite inbound wiki links
  const rewritten = await rewriteInboundLinks(vault, from, target.relative);

  return { from, to: target.relative, rewritten };
}

/**
 * Rewrites inbound `[[wiki links]]` after `from` became `to` on disk (ADR-0030).
 * `from` may be a note or a folder; a folder moves every note beneath it.
 *
 * The listing is read after the rename, so the vault as it was before is
 * reconstructed by mapping each moved path back. All rewrites are computed in
 * memory first, then written atomically; if any write fails, the ones already
 * written are restored and the error is rethrown, so no note is left half-moved.
 */
async function rewriteInboundLinks(
  vault: string,
  from: string,
  to: string,
): Promise<Array<{ path: string; count: number }>> {
  const after = (await listMarkdownFiles(vault)).filter(
    (file) => !file.split("/").some((part) => part.startsWith(".")),
  );
  const moved = (file: string) => file === to || file.startsWith(`${to}/`);
  const moves: PathMove[] = after
    .filter(moved)
    .map((file) => ({ from: `${from}${file.slice(to.length)}`, to: file }));
  if (moves.length === 0) return [];
  const before = after.map((file) => (moved(file) ? `${from}${file.slice(to.length)}` : file));

  const changes: Array<{ path: string; original: string; next: string; count: number }> = [];
  for (const file of after) {
    const original = await readFile(path.join(vault, file), "utf8");
    const { content, count } = rewriteMovedLinks(original, moves, before, after);
    if (count > 0) changes.push({ path: file, original, next: content, count });
  }

  const written: typeof changes = [];
  try {
    for (const change of changes) {
      await writeFileAtomic(path.join(vault, change.path), change.next);
      written.push(change);
    }
  } catch (error) {
    for (const change of written) {
      await writeFileAtomic(path.join(vault, change.path), change.original);
    }
    throw error;
  }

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
  const content = await readFile(target, "utf8");
  if (!content.startsWith("---\n")) return;
  const closing = content.indexOf("\n---", 4);
  if (closing === -1) return;
  const block = content
    .slice(4, closing)
    .replace(/^id:\s*\S.*$/m, `id: ${randomUUID()}`)
    .replace(/^created:\s*\S.*$/m, `created: ${new Date().toISOString()}`);
  await writeFile(target, `---\n${block}${content.slice(closing)}`, "utf8");
}

function toRelative(vault: string, filePath: string): string {
  return path.relative(vault, filePath).replace(/\\/g, "/");
}
