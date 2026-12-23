import { remapPrivate } from "./private-notes.js";
import path from "node:path";
import { readFile, rename, stat } from "node:fs/promises";
import type { TrashEntry } from "@ascend/shared";
import { replaceFrontmatterEntry } from "./frontmatter.js";
import { rebuildIndex } from "./indexer.js";
import { type OperationContext, OperationError } from "./operations.js";
import { rewriteInboundLinks } from "./relocate.js";
import { moveToTrash } from "./trash.js";
import { writeFileAtomic } from "./vault.js";
import { assertPlainName, remapPath, resolveVaultEntry, resolveVaultNote } from "./vault-path.js";
import { readPins, readViewState, writePins, writeViewState } from "./view-state.js";
import { withFileLocks } from "./write-lock.js";

/**
 * Renaming and deleting a Realm, from Settings.
 *
 * A Realm is a top-level folder holding `.realm.md`, so both are folder
 * operations, but with rules a file move does not have (the explorer refuses
 * to move a Realm root for that reason). Core is the workspace's own Realm:
 * the Daily Notes, the Inbox and the Presets live there, so it can be neither
 * renamed nor deleted.
 *
 * Everything that remembers a Realm by its path follows it: the wiki links
 * into it, the pins, and the view state's remembered Realm, notes and tabs.
 * Those last two live in the SQLite cache, so they are updated here rather
 * than left for the app to notice.
 */

/** Whether `value` lies inside the Realm folder `realm`. */
function inside(value: string, realm: string): boolean {
  return value === realm || value.startsWith(`${realm}/`);
}

/**
 * Resolves `realm` to an existing Realm folder other than Core, or throws.
 * The name goes through the vault path guard before anything is read.
 */
async function existingRealm(vault: string, realm: unknown): Promise<string> {
  if (typeof realm !== "string" || realm.trim() === "") {
    throw new OperationError("invalid_payload", "A Realm name is required");
  }
  const name = realm.trim();
  if (name.includes("/")) throw new OperationError("unknown_realm", `No Realm called "${name}"`, 404);
  if (name.toLowerCase() === "core") {
    throw new OperationError("core_realm", "Core holds the Daily Notes and the Inbox, so it stays as it is.");
  }
  const config = await resolveVaultNote(vault, `${name}/.realm.md`).catch(() => undefined);
  const found = config && (await stat(config.absolute).catch(() => undefined))?.isFile();
  if (!config || !found) throw new OperationError("unknown_realm", `No Realm called "${name}"`, 404);
  return config.relative.split("/")[0] ?? name;
}

/**
 * Renames a Realm: moves its folder, writes the new name into its
 * `.realm.md` (and its `# Heading`, when that is the old name), rewrites wiki
 * links into it, carries the pins and view state across, and reindexes.
 */
export async function renameRealm(
  context: OperationContext,
  realm: unknown,
  newName: unknown,
): Promise<{ from: string; to: string }> {
  const from = await existingRealm(context.vault, realm);
  let to: string;
  try {
    to = assertPlainName(typeof newName === "string" ? newName.replace(/\s+/g, " ") : newName, "Realm");
  } catch (error) {
    throw new OperationError("invalid_name", error instanceof Error ? error.message : "Invalid Realm name");
  }
  if (to.toLowerCase() === "core" || to.toLowerCase() === "projects") {
    throw new OperationError("invalid_name", `"${to}" is reserved.`);
  }
  if (to === from) throw new OperationError("invalid_name", "That is already the name.");

  const source = await resolveVaultEntry(context.vault, from, "entry");
  const target = await resolveVaultEntry(context.vault, to, "entry");
  // A change of case only names the same folder on Windows and macOS; any
  // other existing name is a different folder and is never written over.
  const caseOnly = to.toLowerCase() === from.toLowerCase();
  if (!caseOnly && (await stat(target.absolute).catch(() => undefined))) {
    throw new OperationError("name_taken", `Something called "${to}" is already in the vault.`, 409);
  }
  const destination = caseOnly ? path.join(path.dirname(source.absolute), to) : target.absolute;
  await withFileLocks([source.absolute, destination], () => rename(source.absolute, destination));

  // The config names its Realm, and the seed note's heading usually does too.
  const configPath = path.join(destination, ".realm.md");
  await withFileLocks([configPath], async () => {
    const content = await readFile(configPath, "utf8");
    // Trailing space only, never `\s`: under the `m` flag `\s*` ran on across
    // line ends, ate the blank line after the heading, and split a CRLF.
    const renamed = replaceFrontmatterEntry(content, "realm", to).replace(
      new RegExp(`^# ${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[ \\t]*(?=\\r?$)`, "m"),
      `# ${to}`,
    );
    if (renamed !== content) await writeFileAtomic(configPath, renamed);
  });

  await rewriteInboundLinks(context.vault, from, to);
  // A private Realm stays private under its new name, or its notes would be committed.
  await remapPrivate(context.vault, from, to);

  writePins(context.database, readPins(context.database).map((pin) => remapPath(pin, from, to)));
  const view = readViewState(context.database);
  const move = <T>(record: Record<string, T>, map: (value: T) => T): Record<string, T> =>
    Object.fromEntries(Object.entries(record).map(([key, value]) => [remapPath(key, from, to), map(value)]));
  writeViewState(context.database, {
    realm: view.realm === null ? null : remapPath(view.realm, from, to),
    notes: move(view.notes, (note) => remapPath(note, from, to)),
    tabs: move(view.tabs, (list) => list.map((tab) => remapPath(tab, from, to))),
    // Widget keys are not paths, so only the Realm key moves.
    collapsed: move(view.collapsed, (widgets) => widgets),
    folders: move(view.folders, (open) => open),
    positions: move(view.positions, (position) => position),
    locked: move(view.locked, (on) => on),
  });

  await rebuildIndex(context.database, context.vault);
  context.onChange?.([from, to]);
  return { from, to };
}

/**
 * Deletes a Realm by moving its whole folder into Ascend's trash, from where
 * Settings → Trash can restore it (until it moves on to the OS trash). Pins and view state that pointed into it
 * are dropped, and the view falls back to Core if it was standing there.
 */
export async function deleteRealm(
  context: OperationContext & { cacheDirectory: string },
  realm: unknown,
): Promise<{ trashed: TrashEntry }> {
  const name = await existingRealm(context.vault, realm);
  const trashed = await moveToTrash(
    { vault: context.vault, cacheDirectory: context.cacheDirectory, database: context.database },
    name,
    "folder",
  );

  writePins(context.database, readPins(context.database).filter((pin) => !inside(pin, name)));
  const view = readViewState(context.database);
  const keep = <T>(record: Record<string, T>) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => !inside(key, name)));
  writeViewState(context.database, {
    realm: view.realm !== null && inside(view.realm, name) ? null : view.realm,
    notes: keep(view.notes),
    tabs: keep(view.tabs),
    collapsed: keep(view.collapsed),
    folders: keep(view.folders),
    positions: keep(view.positions),
    locked: keep(view.locked),
  });

  await rebuildIndex(context.database, context.vault);
  context.onChange?.([name]);
  return { trashed };
}
