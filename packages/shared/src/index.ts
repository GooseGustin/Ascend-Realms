import type { TaskSchedule } from "./recurrence.js";

export type Environment = "development" | "production";

export interface ServiceConfig {
  environment: Environment;
  vault: string;
  portPreferences: number[];
  trashRetentionDays?: number;
}

// Palette types
export type Typography = "sans" | "serif" | "mono";

export interface Palette {
  id: string;
  name: string;
  background: string;
  accent: string;
  typography: Typography;
}

/**
 * The themes a Realm can wear: `background` is the Realm's canvas hue,
 * `accent` its highlight. Most hues come twice, as itself and as a deeper
 * night version with a darker canvas and a deeper accent, so two Realms can
 * share a colour family and still be told apart. A few are light canvases
 * with dark ink, and one is plain black and white; see `isLightColour`. New Realms draw
 * from this list by a hash of their name; the theme picker offers all of it.
 * Appending is safe; reordering moves which default a given name gets.
 */
export const PALETTES: Palette[] = [
  { id: "sapphire-blue", name: "Sapphire Blue", accent: "#3b82f6", background: "#1d4475", typography: "sans" },
  { id: "emerald-pine", name: "Emerald Pine", accent: "#10b981", background: "#185c44", typography: "sans" },
  { id: "plum-violet", name: "Plum Violet", accent: "#a855f7", background: "#4a2162", typography: "serif" },
  { id: "amber-bronze", name: "Amber Bronze", accent: "#f59e0b", background: "#4d2d14", typography: "serif" },
  { id: "crimson-rose", name: "Crimson Rose", accent: "#f43f5e", background: "#5c1d30", typography: "sans" },
  { id: "sunset-orange", name: "Sunset Orange", accent: "#f97316", background: "#572912", typography: "sans" },
  { id: "teal-lagoon", name: "Teal Lagoon", accent: "#14b8a6", background: "#144e4b", typography: "mono" },
  { id: "electric-indigo", name: "Electric Indigo", accent: "#6366f1", background: "#2c3072", typography: "sans" },
  { id: "cyan-sky", name: "Cyan Sky", accent: "#06b6d4", background: "#134e5e", typography: "sans" },
  { id: "fuchsia-orchid", name: "Fuchsia Orchid", accent: "#d946ef", background: "#591d63", typography: "serif" },
  // Light canvases (DESIGN.md §3 has one dark room; these Realms are a lit
  // one). The app reads the canvas's lightness and switches the ink to dark.
  { id: "white-black", name: "White & Black", accent: "#111111", background: "#ffffff", typography: "sans" },
  { id: "ruby-wine", name: "Ruby Wine", accent: "#e11d48", background: "#5a1728", typography: "serif" },
  // New hues.
  { id: "ivory-sapphire", name: "Ivory & Sapphire", accent: "#1d4ed8", background: "#f5f1e8", typography: "serif" },
  { id: "copper-clay", name: "Copper Clay", accent: "#d97745", background: "#4b2a1b", typography: "serif" },
  { id: "grey-black", name: "Grey & Black", accent: "#18181b", background: "#d4d4d8", typography: "sans" },
  { id: "saffron-gold", name: "Saffron Gold", accent: "#eab308", background: "#4a3d0c", typography: "sans" },
  // The deeper night version of the hues above, in the same order.
  { id: "midnight-sapphire", name: "Midnight Sapphire", accent: "#2563eb", background: "#0f2747", typography: "sans" },
  { id: "deep-pine", name: "Deep Pine", accent: "#059669", background: "#0c3527", typography: "sans" },
  { id: "night-plum", name: "Night Plum", accent: "#9333ea", background: "#2a1238", typography: "serif" },
  { id: "dark-bronze", name: "Dark Bronze", accent: "#d97706", background: "#2c1a0b", typography: "serif" },
  { id: "deep-crimson", name: "Deep Crimson", accent: "#e11d48", background: "#36101c", typography: "sans" },
  { id: "ember", name: "Ember", accent: "#ea580c", background: "#33170a", typography: "sans" },
  { id: "deep-lagoon", name: "Deep Lagoon", accent: "#0d9488", background: "#0b2e2c", typography: "mono" },
  { id: "midnight-indigo", name: "Midnight Indigo", accent: "#4f46e5", background: "#181a44", typography: "sans" },
  { id: "deep-sea", name: "Deep Sea", accent: "#0891b2", background: "#0a2d37", typography: "sans" },
  { id: "night-orchid", name: "Night Orchid", accent: "#c026d3", background: "#33103a", typography: "serif" },
  { id: "black-white", name: "Black & White", accent: "#f4f4f5", background: "#000000", typography: "sans" },
  { id: "black-cherry", name: "Black Cherry", accent: "#be123c", background: "#340c17", typography: "serif" },
  { id: "deep-graphite", name: "Deep Graphite", accent: "#64748b", background: "#171c25", typography: "sans" },
  { id: "dark-copper", name: "Dark Copper", accent: "#b45f34", background: "#2b170e", typography: "serif" },
  { id: "mist-pine", name: "Mist & Pine", accent: "#047857", background: "#e6efe9", typography: "sans" },
  { id: "dark-saffron", name: "Dark Saffron", accent: "#ca8a04", background: "#2a2207", typography: "sans" },
];

/**
 * Whether a `#rrggbb` colour is light enough that text on it must be dark:
 * its WCAG relative luminance is above the point where black text has more
 * contrast than white. A colour that does not parse is dark, the default room.
 */
export function isLightColour(hex: string): boolean {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) return false;
  const [red, green, blue] = match.slice(1).map((part) => {
    const channel = parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  // Black and white text contrast equally at a luminance of about 0.179.
  return luminance > 0.179;
}

export function paletteForName(name: string): Palette {
  let hash = 0;
  for (const character of name) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  const palette = PALETTES[hash % PALETTES.length];
  if (!palette) throw new Error("No palettes defined");
  return palette;
}

export function validateView(view: { background: string; accent: string; typography?: string }): void {
  const hexColor = /^#[0-9a-fA-F]{6}$/;
  if (!hexColor.test(view.background)) {
    throw new Error("Background must be a 6-digit hex color (e.g., #1d4475)");
  }
  if (!hexColor.test(view.accent)) {
    throw new Error("Accent must be a 6-digit hex color (e.g., #3b82f6)");
  }
  if (view.typography && !["sans", "serif", "mono"].includes(view.typography)) {
    throw new Error("Typography must be 'sans', 'serif', or 'mono'");
  }
}

export function sanitizePurpose(purpose: string): string {
  return purpose
    .replace(/\n/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

export interface ServiceConfig {
  environment: Environment;
  vault: string;
  portPreferences: number[];
  trashRetentionDays?: number;
}

export interface ServiceInfo {
  port: number;
  token: string;
  vault: string;
  environment: Environment;
  pid?: number;
  startedAt?: string;
}

export interface ServiceStatus {
  ok: boolean;
  port: number;
  vault: string;
  environment: Environment;
  uptimeSeconds: number;
  gitState: string;
  indexCount: number;
  /** The Service's release (`ASCEND_VERSION`), so a client can say "update the Service". */
  version: string;
}

/**
 * Where the Service's git layer is (ADR-0014). Only one git operation runs at
 * a time. `halted` is entered when a pull-rebase conflicts and is left only by
 * an explicit resume, so nothing commits or syncs unattended after a conflict.
 */
export type GitPhase = "idle" | "committing" | "syncing" | "halted";

/** A multi-step git operation the vault's repository is in the middle of. */
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";

/**
 * What marking a path Private did. `tracked` is true when git already held the
 * path, in which case `untracked` says whether `git rm --cached` took it out;
 * either way what was committed earlier stays in history, which is what the
 * app warns about.
 */
export interface PrivateAddResult {
  path: string;
  /** False when the path was already listed as Private. */
  added: boolean;
  tracked: boolean;
  untracked: boolean;
  /** Why a tracked path could not be untracked, when it could not. */
  message: string | undefined;
}

/** The vault repository's state, as `GET /api/git` reports it. */
export interface GitStatus {
  /**
   * Whether the `git` program is installed. While false the Service spawns
   * nothing and the app shows no git prompt or indicator.
   */
  available: boolean;
  repo: boolean;
  nestedIn: string | undefined;
  dirty: number;
  ahead: number;
  behind: number;
  /** Paths with unmerged index entries right now, whatever their XY code. */
  conflicted: string[];
  remote: string | undefined;
  halted: boolean;
  /** The paths that conflicted when auto-commit was halted; empty when it is not halted. */
  haltedPaths: string[];
  phase: GitPhase;
  /** Set while a merge, rebase, cherry-pick or revert is in progress; commit and sync refuse then. */
  operation: GitOperation | undefined;
  lastCommitAt: string | undefined;
  consent: "unasked" | "granted" | "declined";
}

/** What the user can decide for one conflicted note (ADR-0039). */
export const CONFLICT_CHOICES = ["mine", "theirs", "both"] as const;

/** One of {@link CONFLICT_CHOICES}: this computer's version, the other's, or both. */
export type ConflictChoice = (typeof CONFLICT_CHOICES)[number];

/** Narrows an unknown value to a {@link ConflictChoice}. */
export function isConflictChoice(value: unknown): value is ConflictChoice {
  return typeof value === "string" && (CONFLICT_CHOICES as readonly string[]).includes(value);
}

/** One note that conflicted when sync halted, with what each side has (`GET /api/git/conflicts`). */
export interface GitConflict {
  /** Vault-relative, POSIX. */
  path: string;
  /** Whether this computer still has the note. */
  hereExists: boolean;
  /** Whether the other computer still has the note. */
  thereExists: boolean;
  /** The start of this computer's text, or `undefined` for a missing or binary note. */
  herePreview: string | undefined;
  /** The start of the other computer's text, or `undefined` for a missing or binary note. */
  therePreview: string | undefined;
}

/**
 * How often the Service saves the vault to git on its own. Machine-local, so
 * it is never in the vault. `on-save` commits a few seconds after the last
 * write; `on-quit` and `manual` never commit on a timer.
 */
export const COMMIT_FREQUENCIES = ["on-save", "5m", "15m", "60m", "on-quit", "manual"] as const;

/** One of {@link COMMIT_FREQUENCIES}. */
export type CommitFrequency = (typeof COMMIT_FREQUENCIES)[number];

/** The frequency a machine uses until its user picks another. */
export const DEFAULT_COMMIT_FREQUENCY: CommitFrequency = "15m";

/** Narrows an unknown value to a {@link CommitFrequency}. */
export function isCommitFrequency(value: unknown): value is CommitFrequency {
  return typeof value === "string" && (COMMIT_FREQUENCIES as readonly string[]).includes(value);
}

export interface ProtocolEnvelope<P = unknown> {
  v: 1;
  id: string;
  kind: "command" | "response" | "event" | "error";
  type: string;
  payload: P;
}

export interface ProtocolError {
  code: string;
  message: string;
  details?: unknown;
}

export interface VaultLayout {
  root: string;
  core: string;
  cacheDirectory: string;
  databasePath: string;
}

export interface Realm {
  path: string;
  name: string;
  config: Record<string, unknown>;
}

/** How many of the Realm page's six grid columns a widget takes. */
export type WidgetSpan = "full" | "half" | "third";

/** Every span a `widgets:` entry may name, for validation. */
export const WIDGET_SPANS: readonly WidgetSpan[] = ["full", "half", "third"];

/**
 * One entry of a Realm's `widgets:` list in `.realm.md` (ADR-0035). The same
 * widget `id` may appear more than once; `key` names the instance, defaults
 * to `id`, and is unique within the Realm. `title` and `source` are options:
 * `source` is a note path or a folder (recursive) inside the Realm, and
 * absent means the whole Realm. Options a widget does not understand are
 * kept in the file and ignored.
 */
export interface WidgetEntry {
  id: string;
  key?: string | undefined;
  title?: string | undefined;
  open?: boolean | undefined;
  span?: WidgetSpan | undefined;
  source?: string | undefined;
}

export interface Note {
  path: string;
  id: string | undefined;
  title: string;
  content: string;
  realm: string;
  updated_at: string;
  /**
   * A hash of `content` as read from disk. A save quotes it back as its base
   * version, and the Service refuses the save with a 409 if the file no longer
   * matches, so an edit made in Obsidian is never silently overwritten. Only a
   * note read from disk carries it; one built from the index does not.
   */
  version?: string | undefined;
  /**
   * The note's frontmatter as the Service's parser reads it, the same parser
   * the index uses, so the app never parses Markdown to show properties.
   * Only a note read from disk carries it, alongside `version`.
   */
  properties?: Record<string, unknown> | undefined;
  /**
   * The note's tags, read from `properties.tags` in any shape Obsidian
   * accepts, without `#`, repeats or empties. Only a note read from disk
   * carries them.
   */
  tags?: string[] | undefined;
}

export interface Task {
  id: string;
  path: string;
  line: number;
  text: string;
  done: boolean;
  created_at: string;
  updated_at: string;
  parentId: string | undefined;
  blockId: string | undefined;
  carried: number | undefined;
  indent: number;
  /**
   * Planned day, repeat rule and time of day, read from the index. Absent on
   * a Task built straight from a file read; the indexer fills it.
   */
  schedule?: TaskSchedule;
}

export interface Project {
  path: string;
  name: string;
  index_path: string;
  task_count: number;
}

export interface ServiceState {
  vault: string;
  realms: Realm[];
  notes: Note[];
  tasks: Task[];
  projects: Project[];
  status: ServiceStatus;
}

export interface TrashEntry {
  id: string;
  originalPath: string;
  deletedAt: string;
  kind: "note" | "folder" | "inbox-block";
  noteId: string | undefined;
  contentPath: string;
}

/**
 * One capture waiting in `Core/Inbox.md` (ADR-0031). `hash` is the item's
 * identity — line numbers shift whenever anything above an item changes — and
 * `line` is where it sat when the Service read it, a hint that makes the
 * common case cheap. `line` is 1-based like every other line in the protocol.
 */
export interface InboxItem {
  hash: string;
  line: number;
  text: string;
  /** Local `YYYY-MM-DDTHH:mm` from a `%%reviewed:…%%` marker, when kept. */
  reviewedAt: string | undefined;
}

/**
 * Where Triage files an inbox item. Exactly one destination, never a mirror:
 * a Realm's `Tasks.md`, a project's `index.md` under `## Tasks`, or the end of
 * an existing note.
 */
export type InboxDestination =
  | { kind: "realm-tasks"; realm: string }
  | { kind: "project"; realm: string; project: string }
  | { kind: "note"; path: string };

export * from "./dates.js";
export * from "./extension.js";
export * from "./reminders.js";
export * from "./recurrence.js";
export * from "./recurrence-input.js";
export * from "./task-input.js";
export * from "./calendar.js";
export * from "./dungeon.js";
export * from "./notices.js";
export * from "./blocking.js";
export * from "./capture.js";
export * from "./protection.js";
export * from "./block-id.js";
export * from "./cards.js";
export * from "./anki.js";
export * from "./realm-import.js";
export * from "./schedule.js";
export * from "./version.js";
