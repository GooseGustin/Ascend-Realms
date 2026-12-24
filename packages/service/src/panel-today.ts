import type { Database } from "bun:sqlite";
import type { Task } from "@ascend/shared";
import { queryDailyTasks } from "./indexer.js";
import { commitTaskToDaily, createTaskInRealm, type OperationContext } from "./operations.js";
import { panelContext } from "./panel-context.js";

/** The answer to `daily.tasks`: today's open Tasks for the Realm in front. */
export interface PanelToday {
  date: string;
  /** The Realm the list is for; `null` when the app has none in front, and then nothing is filtered. */
  realm: string | null;
  tasks: Task[];
  /** How many open Tasks belong to other Realms. The panel shows the number and nothing else. */
  others: number;
}

/** Block id to the top folder of its source copy, for the ids that have one. */
function sourceRealms(database: Database, blockIds: string[]): Map<string, string> {
  const found = new Map<string, string>();
  if (blockIds.length === 0) return found;
  const marks = blockIds.map(() => "?").join(", ");
  const rows = database
    .query(`SELECT block_id, note_path FROM tasks WHERE role = 'source' AND block_id IN (${marks})`)
    .all(...blockIds) as { block_id: string; note_path: string }[];
  for (const row of rows) found.set(row.block_id, row.note_path.split("/")[0] ?? "");
  return found;
}

/**
 * Which Realm folder each Daily line belongs to, as a lookup over `lines`. A
 * Daily line is a copy of a Task committed from a Realm, so its Realm is its
 * source's top folder. A subtask line has no source of its own and takes its
 * parent's Realm. `undefined` means a line with neither (typed straight into
 * the Daily Note). Shared with `calendar.range` so both filter alike.
 */
export function dailyOwners(database: Database, lines: Task[]): (task: Task) => string | undefined {
  const owners = sourceRealms(
    database,
    lines.flatMap((task) => (task.blockId ? [task.blockId] : [])),
  );
  // Ids repeat across Daily Notes, so a parent is looked up within its own note.
  const byId = new Map(lines.map((task) => [`${task.path}\n${task.id}`, task]));
  const ownerOf = (task: Task, depth = 0): string | undefined => {
    if (task.blockId && owners.has(task.blockId)) return owners.get(task.blockId);
    const parent = task.parentId ? byId.get(`${task.path}\n${task.parentId}`) : undefined;
    // The depth bound is only a guard against a malformed parent cycle.
    return parent && depth < 8 ? ownerOf(parent, depth + 1) : undefined;
  };
  return ownerOf;
}

/**
 * Today's open Daily lines, split into the active Realm's and everyone else's.
 *
 * A Daily line is a copy of a Task committed from a Realm, so its Realm is its
 * source's top folder. A subtask line has no source of its own and takes its
 * parent's Realm. A line with neither (typed straight into the Daily Note)
 * belongs to no Realm, and is shown in every Realm's list: hiding it would
 * leave a Task the panel can never tick. The Service picks the Realm from the
 * shared view state, as `panel.context` does, so the panel never names one.
 */
export function panelToday(database: Database, date: string): PanelToday {
  const realm = panelContext(database).realm?.path ?? null;
  const open = queryDailyTasks(database, date);
  if (realm === null) return { date, realm, tasks: open, others: 0 };

  const ownerOf = dailyOwners(database, open);
  const tasks: Task[] = [];
  let others = 0;
  for (const task of open) {
    const owner = ownerOf(task);
    if (owner === undefined || owner === realm) tasks.push(task);
    else others += 1;
  }
  return { date, realm, tasks, others };
}

/**
 * Adds a Task for the Realm in front and plans it for today. A Task lives in
 * a Realm's `Tasks.md` (the only place `task.create` writes), so it is created
 * there and then committed to today's Daily Note, which is what puts it in the
 * list at once. With no Realm in front it goes to Core.
 */
export async function addPanelTask(
  context: OperationContext,
  text: string,
  date: string,
): Promise<{ path: string; date: string }> {
  const realm = panelContext(context.database).realm?.path ?? "Core";
  const task = await createTaskInRealm(context, { realm, text });
  const { path } = await commitTaskToDaily(context, {
    path: task.path,
    ...(task.blockId ? { blockId: task.blockId } : { line: task.line }),
    date,
  });
  return { path, date };
}
