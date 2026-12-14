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
 * The themes a Realm can wear: `background` is the Realm's dark hue (the
 * canvas), `accent` its highlight. Every hue comes twice, as itself and as a
 * deeper night version with a darker canvas and a deeper accent, so two
 * Realms can share a colour family and still be told apart. New Realms draw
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
  { id: "lime-citrus", name: "Lime Citrus", accent: "#84cc16", background: "#3e5114", typography: "mono" },
  { id: "ruby-wine", name: "Ruby Wine", accent: "#e11d48", background: "#5a1728", typography: "serif" },
  // New hues.
  { id: "graphite-slate", name: "Graphite Slate", accent: "#94a3b8", background: "#2b3442", typography: "sans" },
  { id: "copper-clay", name: "Copper Clay", accent: "#d97745", background: "#4b2a1b", typography: "serif" },
  { id: "olive-sage", name: "Olive Sage", accent: "#a3b86c", background: "#384225", typography: "sans" },
  { id: "saffron-gold", name: "Saffron Gold", accent: "#eab308", background: "#4a3d0c", typography: "sans" },
  // The deeper night version of every hue above, in the same order.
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
  { id: "dark-moss", name: "Dark Moss", accent: "#65a30d", background: "#222e0a", typography: "mono" },
  { id: "black-cherry", name: "Black Cherry", accent: "#be123c", background: "#340c17", typography: "serif" },
  { id: "deep-graphite", name: "Deep Graphite", accent: "#64748b", background: "#171c25", typography: "sans" },
  { id: "dark-copper", name: "Dark Copper", accent: "#b45f34", background: "#2b170e", typography: "serif" },
  { id: "deep-olive", name: "Deep Olive", accent: "#7c8f45", background: "#1f2614", typography: "sans" },
  { id: "dark-saffron", name: "Dark Saffron", accent: "#ca8a04", background: "#2a2207", typography: "sans" },
];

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
}

/**
 * Where the Service's git layer is (ADR-0014). Only one git operation runs at
 * a time. `halted` is entered when a pull-rebase conflicts and is left only by
 * an explicit resume, so nothing commits or syncs unattended after a conflict.
 */
export type GitPhase = "idle" | "committing" | "syncing" | "halted";

/** A multi-step git operation the vault's repository is in the middle of. */
export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert";

/** The vault repository's state, as `GET /api/git` reports it. */
export interface GitStatus {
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
export * from "./dungeon.js";
export * from "./notices.js";
export * from "./blocking.js";
export * from "./protection.js";
