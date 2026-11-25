import path from "node:path";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { listMarkdownFiles, resolveInside, writeFileAtomic } from "./vault.js";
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

const RESERVED = new Set([".realm.md", ".git", ".ascend", ".ascend-dev"]);

function assertMovable(relative: string): void {
  const segments = relative.split("/").filter(Boolean);
  if (segments.length === 0) throw new Error("Nothing to move.");
  // Realm roots and their config are structure, not content. Renaming a Realm
  // is a different operation with its own rules (the `number` and `.realm.md`
  // have to travel with it), so it is not reachable from a file move.
  if (segments.length === 1) throw new Error("A Realm is not moved from the explorer.");
  for (const segment of segments) {
    if (RESERVED.has(segment)) throw new Error(`${segment} is configuration and cannot be moved.`);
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
  sourcePath: string;
  targetPath: string;
}> {
  const relativeSource = source.replace(/^\/+|\/+$/g, "");
  const relativeFolder = destinationFolder.replace(/^\/+|\/+$/g, "");
  assertMovable(relativeSource);
  assertNotDescendant(relativeSource, relativeFolder);

  const sourcePath = resolveInside(vault, relativeSource);
  const destinationPath = resolveInside(vault, relativeFolder);

  const entry = await stat(sourcePath).catch(() => null);
  if (entry === null) throw new Error(`${source} no longer exists.`);
  const destination = await stat(destinationPath).catch(() => null);
  if (destination === null || !destination.isDirectory()) {
    throw new Error(`${destinationFolder} is not a folder.`);
  }

  const name = relativeSource.split("/").pop() ?? relativeSource;
  return { sourcePath, targetPath: await freeDestination(destinationPath, name) };
}

export async function moveEntry(
  vault: string,
  source: string,
  destinationFolder: string,
): Promise<Relocation> {
  const { sourcePath, targetPath } = await plan(vault, source, destinationFolder);
  if (path.resolve(sourcePath) === path.resolve(targetPath)) {
    throw new Error("That is already where it lives.");
  }
  await rename(sourcePath, targetPath);
  
  // Rewrite inbound wiki links
  const rewritten = await rewriteInboundLinks(vault, source, toRelative(vault, targetPath));
  
  return { from: source, to: toRelative(vault, targetPath), rewritten };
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
  const sourcePath = resolveInside(vault, source);
  const parentDir = path.dirname(sourcePath);
  const extension = source.endsWith(".md") ? ".md" : "";
  const stem = extension ? newName.replace(/\.md$/, "") : newName;
  const newNameWithExt = `${stem}${extension}`;
  
  const entry = await stat(path.join(parentDir, newNameWithExt)).catch(() => null);
  if (entry) {
    throw new Error("A file or folder with that name already exists.");
  }
  
  if (newNameWithExt === path.basename(sourcePath)) {
    throw new Error("That is already the name.");
  }
  
  await rename(sourcePath, path.join(parentDir, newNameWithExt));
  
  const newSource = path.join(path.dirname(source), newNameWithExt).replace(/\\/g, "/");
  
  // Rewrite inbound wiki links
  const rewritten = await rewriteInboundLinks(vault, source, newSource);
  
  return { from: source, to: newSource, rewritten };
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
  const { sourcePath, targetPath } = await plan(vault, source, destinationFolder);
  await cp(sourcePath, targetPath, { recursive: true, force: false, errorOnExist: true });
  await reidentify(targetPath);
  return { from: source, to: toRelative(vault, targetPath) };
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
