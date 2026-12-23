/**
 * The side panel's shell (issue #128): a one-line Dungeon header, a file picker
 * row, an editor area and a bottom dock. Pure, so it runs under `bun test`;
 * `panel.ts` only draws what these functions return.
 *
 * The Realm label comes from the Service's panel context (issue #127) through
 * `shellRealm`, which falls back to what the run and the last Dungeon say.
 */

/** The Service command that starts a Dungeon. The panel sends only a Realm, a Preset and a length. */
export const START_COMMAND_TYPE = "dungeon.start";

/** The read-only commands that feed the start picker. */
export const START_QUERIES = { presets: "preset.list", realms: "realm.list" } as const;

/** Minutes a Preset with no suggested length starts with. */
export const DEFAULT_MINUTES = 25;

/** The longest start the panel will ask for; the Service has its own limit and says no past it. */
const MAX_MINUTES = 24 * 60;

/** A Preset as the picker needs it: a name and the length it suggests. */
export interface StartPreset {
  name: string;
  minutes: number | undefined;
}

/** A Realm's `presets:` list and default, from its `.realm.md` config. */
export interface StartRealm {
  name: string;
  presets: string[];
  defaultPreset: string | undefined;
}

/** What the worker reads for the start picker. */
export interface StartOptions {
  presets: StartPreset[];
  realms: StartRealm[];
}

/** The Dock buttons, left to right. */
export const DOCK_SHEETS = ["today", "inbox"] as const;

/** One of the sheets the dock opens. */
export type DockSheet = (typeof DOCK_SHEETS)[number];

/** A request from the panel to start a Dungeon with a chosen Preset. */
export interface StartRequest {
  type: "start";
  id: string;
  realm: string;
  preset: string;
  minutes: number;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** Narrows `preset.list` to names and suggested lengths. */
export function parseStartPresets(value: unknown): StartPreset[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const list = (value as { presets?: unknown }).presets;
  if (!Array.isArray(list)) return undefined;
  const found: StartPreset[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const { name, suggestedMinutes } = item as Record<string, unknown>;
    if (typeof name !== "string" || name.length === 0) continue;
    found.push({
      name,
      minutes:
        typeof suggestedMinutes === "number" && Number.isInteger(suggestedMinutes) && suggestedMinutes > 0
          ? suggestedMinutes
          : undefined,
    });
  }
  return found;
}

/** Narrows `realm.list` to each Realm's `presets:` and `default-preset`. */
export function parseStartRealms(value: unknown): StartRealm[] | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const list = (value as { realms?: unknown }).realms;
  if (!Array.isArray(list)) return undefined;
  const found: StartRealm[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const { name, config } = item as { name?: unknown; config?: unknown };
    if (typeof name !== "string") continue;
    const settings = typeof config === "object" && config !== null ? (config as Record<string, unknown>) : {};
    const wanted = settings["default-preset"];
    found.push({
      name,
      presets: stringList(settings.presets),
      defaultPreset: typeof wanted === "string" ? wanted : undefined,
    });
  }
  return found;
}

/**
 * The Presets one Realm surfaces. Same rule as the app's launcher (ADR-0018): a
 * Realm that lists none surfaces every Preset, and a default it names but does
 * not list is shown first. A Preset the Realm names but the vault lacks is dropped.
 */
export function presetsForRealm(realm: string | undefined, options: StartOptions | undefined): StartPreset[] {
  if (!options) return [];
  const config = options.realms.find((item) => item.name === realm);
  const byName = new Map(options.presets.map((preset) => [preset.name, preset]));
  let surfaced =
    config && config.presets.length > 0
      ? config.presets.flatMap((name) => {
          const preset = byName.get(name);
          return preset ? [preset] : [];
        })
      : [...options.presets];
  const fallback = config?.defaultPreset === undefined ? undefined : byName.get(config.defaultPreset);
  if (fallback && !surfaced.includes(fallback)) surfaced = [fallback, ...surfaced];
  return surfaced;
}

/** The length a Preset starts with. */
export function startMinutes(preset: StartPreset): number {
  return preset.minutes ?? DEFAULT_MINUTES;
}

/**
 * The Realm the header names and the Preset picker scopes to: the Realm the app
 * has in front (`panel.context`), else the running Dungeon's, else the last one
 * started. May be `undefined` before anything is known.
 */
export function shellRealm(
  context: { name: string } | null | undefined,
  run: { realm: string } | undefined,
  quick: { realm: string } | undefined,
  last: { realm: string } | undefined,
): string | undefined {
  return context?.name ?? run?.realm ?? quick?.realm ?? last?.realm;
}

/** Narrows a raw port message to a start request; anything else is `undefined`. */
export function parseStartRequest(value: unknown): StartRequest | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { type, id, realm, preset, minutes } = value as Record<string, unknown>;
  if (type !== "start" || typeof id !== "string" || id.length === 0) return undefined;
  if (typeof realm !== "string" || realm.length === 0) return undefined;
  if (typeof preset !== "string" || preset.length === 0) return undefined;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) return undefined;
  return { type, id, realm, preset, minutes };
}

/** The Service payload for a start request. */
export function startPayload(request: StartRequest): Record<string, unknown> {
  return { realm: request.realm, preset: request.preset, minutes: request.minutes };
}

/** The sheet open after the dock button `clicked` is pressed: pressing the open one closes it. */
export function nextSheet(open: DockSheet | undefined, clicked: DockSheet): DockSheet | undefined {
  return open === clicked ? undefined : clicked;
}

/** The file picker row's label for the open note; there is none until notes open here. */
export function pickerLabel(noteName: string | undefined): string {
  return noteName ?? "No note open";
}
