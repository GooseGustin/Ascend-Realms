/**
 * Shared palette definitions used by both the Service and the App.
 * A palette defines a Realm's visual identity: background (wash), accent, and typography.
 */

export type Typography = "sans" | "serif" | "mono";

export interface Palette {
  id: string;
  name: string;
  background: string;
  accent: string;
  typography: Typography;
}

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
];

/**
 * Select a palette by name using a deterministic hash (same as Service's paletteFor).
 * This ensures the Service and App pick the same default palette for a given Realm name.
 */
export function paletteForName(name: string): Palette {
  let hash = 0;
  for (const character of name) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  const palette = PALETTES[hash % PALETTES.length];
  if (!palette) throw new Error("No palettes defined");
  return palette;
}

/**
 * Validate a view object (background, accent, typography) for writing to .realm.md.
 * Throws if validation fails.
 */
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

/**
 * Sanitize a purpose string for safe inclusion in YAML frontmatter.
 * Collapses newlines to spaces, escapes backslashes and quotes.
 */
export function sanitizePurpose(purpose: string): string {
  return purpose
    .replace(/\n/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}