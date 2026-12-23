/**
 * The side panel's Today sheet (issue #131), as pure helpers. The Service
 * decides which Realm's Tasks the list holds (from the view state, as for
 * `panel.context`), so nothing here names a Realm, and the panel can only ask
 * to add a line of text.
 */

/** Panel to worker: add a Task for the Realm in front and plan it for today. */
export interface AddTaskRequest {
  type: "add-task";
  id: string;
  text: string;
}

/** The Service command behind "+ Add Task". The worker names it; the panel never does. */
export const ADD_TASK_COMMAND = "daily.task.add";

/** The longest Task the panel accepts, in characters. */
export const TASK_TEXT_MAX = 500;

/**
 * The text of a new Task: one line, whitespace collapsed. `undefined` when it
 * is empty, too long or not text. A Task is one checklist line, so a pasted
 * line break becomes a space rather than splitting it in two.
 */
export function taskText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  return text.length === 0 || text.length > TASK_TEXT_MAX ? undefined : text;
}

/** Narrows a raw port message to an add-task request; `undefined` for anything else. */
export function parseAddTask(raw: Record<string, unknown>): AddTaskRequest | undefined {
  const { type, id } = raw;
  if (type !== "add-task" || typeof id !== "string" || id.length === 0) return undefined;
  const text = taskText(raw.text);
  return text === undefined ? undefined : { type, id, text };
}

/** The count of other Realms' Tasks in the Service's answer; 0 when absent or malformed. */
export function parseOthers(value: unknown): number {
  if (typeof value !== "object" || value === null) return 0;
  const others = (value as { others?: unknown }).others;
  return typeof others === "number" && Number.isInteger(others) && others > 0 ? others : 0;
}

/** The dock button's label: the count of unticked Tasks, or just "Today" when unknown (offline). */
export function todayButtonLabel(count: number | undefined): string {
  return count === undefined ? "Today" : `Today (${count})`;
}

/** The small line under the list, or `undefined` when there is nothing to say. */
export function othersLine(others: number): string | undefined {
  if (others <= 0) return undefined;
  return others === 1 ? "+1 in another Realm" : `+${others} in other Realms`;
}
