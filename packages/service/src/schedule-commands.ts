import { parseTaskTokens, type RecurrenceRule } from "@ascend/shared";
import { OperationError, type OperationContext } from "./operations.js";
import {
  addScheduleBlock,
  editScheduleBlock,
  readSchedule,
  removeScheduleBlock,
  reopenScheduleRepeat,
  stopScheduleRepeat,
  type ScheduleBlockPatch,
  type ScheduleState,
} from "./schedule.js";

/** The socket commands for the timetable. Each answers with the whole {@link ScheduleState}. */
export const SCHEDULE_COMMANDS = [
  "schedule.read",
  "schedule.block.add",
  "schedule.block.edit",
  "schedule.block.remove",
  "schedule.repeat.stop",
  "schedule.repeat.reopen",
] as const;

/** Whether `type` is one of {@link SCHEDULE_COMMANDS}. */
export function isScheduleCommand(type: string): boolean {
  return (SCHEDULE_COMMANDS as readonly string[]).includes(type);
}

type Payload = Record<string, unknown>;

function bad(message: string): OperationError {
  return new OperationError("invalid_payload", message);
}

function text(payload: Payload, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value === "") throw bad(`"${key}" must be a non-empty string`);
  return value;
}

/** A string, `null` (clear) or absent; anything else is a bad payload. */
function maybe(payload: Payload, key: string): string | null | undefined {
  const value = payload[key];
  if (value === undefined || value === null || typeof value === "string") return value;
  throw bad(`"${key}" must be a string or null`);
}

/** A repeat written as tokens, `@mon @wed`, into a rule; nothing but recurrence tokens is allowed. */
function repeatOf(value: string | null | undefined): RecurrenceRule | null | undefined {
  if (value === undefined || value === null) return value;
  const tokens = parseTaskTokens(value);
  if (!tokens.rule || tokens.body !== "" || tokens.date !== undefined || tokens.until !== undefined) {
    throw bad(`"${value}" is not a repeat: use tokens like @mon @wed, @daily or @every2weeks`);
  }
  return tokens.rule;
}

function lineOf(payload: Payload): number {
  const line = payload.line;
  if (typeof line !== "number" || !Number.isInteger(line) || line < 1) throw bad('"line" must be a line number');
  return line;
}

/**
 * Runs one `schedule.*` socket command. A repeat crosses the wire as the
 * tokens a user would type (`"@mon @wed"`), parsed by the shared grammar, so
 * a client never builds a rule object of its own.
 */
export async function runScheduleCommand(
  context: OperationContext,
  type: string,
  payload: Payload,
): Promise<ScheduleState> {
  const base = (): string => text(payload, "baseVersion");
  switch (type) {
    case "schedule.read":
      return readSchedule(context);
    case "schedule.block.add": {
      const repeat = repeatOf(maybe(payload, "repeat"));
      const realm = maybe(payload, "realm");
      const date = maybe(payload, "date");
      const until = maybe(payload, "until");
      const baseVersion = maybe(payload, "baseVersion");
      return addScheduleBlock(context, {
        start: text(payload, "start"),
        end: text(payload, "end"),
        title: text(payload, "title"),
        ...(repeat ? { rule: repeat } : {}),
        ...(realm ? { realm } : {}),
        ...(date ? { date } : {}),
        ...(until ? { until } : {}),
        ...(baseVersion ? { baseVersion } : {}),
      });
    }
    case "schedule.block.edit": {
      const patch: ScheduleBlockPatch = {};
      for (const key of ["start", "end", "title"] as const) {
        const value = payload[key];
        if (value === undefined) continue;
        if (typeof value !== "string") throw bad(`"${key}" must be a string`);
        patch[key] = value;
      }
      for (const key of ["date", "until", "realm"] as const) {
        const value = maybe(payload, key);
        if (value !== undefined) patch[key] = value;
      }
      const repeat = repeatOf(maybe(payload, "repeat"));
      if (repeat !== undefined) patch.rule = repeat;
      return editScheduleBlock(context, { line: lineOf(payload), baseVersion: base(), patch });
    }
    case "schedule.block.remove":
      return removeScheduleBlock(context, { line: lineOf(payload), baseVersion: base() });
    case "schedule.repeat.stop":
      return stopScheduleRepeat(context, { line: lineOf(payload), baseVersion: base(), until: text(payload, "until") });
    case "schedule.repeat.reopen":
      return reopenScheduleRepeat(context, { line: lineOf(payload), baseVersion: base() });
    default:
      throw new OperationError("unknown_command", `Unknown command ${type}`);
  }
}
