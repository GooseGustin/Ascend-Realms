import { isLightColour, type PanelContext } from "@ascend/shared";

/**
 * The side panel's Realm colours (issue #127). Pure, so it runs under
 * `bun test`; `panel.ts` only copies the result onto the document.
 *
 * A Realm sets three tokens: its wash (the canvas), its accent and its font.
 * Everything else derives from them, as in the app: ink follows the wash's
 * lightness, and the dimmed ink, lines and fills mix from ink and canvas
 * through `color-mix` in `panel.html`. With no Realm the map is empty, so the
 * panel's own neutral palette (which follows the browser's light or dark
 * setting) shows.
 */

/** The Realm half of a `panel.context` answer. */
export type PanelRealm = NonNullable<PanelContext["realm"]>;

const SANS = 'ui-sans-serif, -apple-system, system-ui, "Segoe UI", Helvetica, Arial, sans-serif';
const SERIF = 'ui-serif, Georgia, "Iowan Old Style", "Palatino Linotype", serif';
const MONO = 'Consolas, ui-monospace, "Cascadia Mono", Menlo, monospace';

const FONTS: Record<string, string> = { sans: SANS, serif: SERIF, mono: MONO };

/**
 * The CSS custom properties that dress the panel in a Realm. A token the
 * Realm does not set is left out, so the neutral value shows for just that one.
 */
export function panelThemeVars(realm: PanelRealm | null | undefined): Record<string, string> {
  if (!realm) return {};
  const vars: Record<string, string> = {};
  if (realm.wash) {
    const light = isLightColour(realm.wash);
    vars["--bg"] = realm.wash;
    vars["--ink"] = light ? "#1c1b19" : "#ecebe7";
    vars["--ink-dim"] = "color-mix(in srgb, var(--ink) 68%, var(--bg))";
    vars["color-scheme"] = light ? "light" : "dark";
  }
  if (realm.accent) {
    vars["--accent"] = realm.accent;
    vars["--on-accent"] = isLightColour(realm.accent) ? "#111111" : "#ffffff";
  }
  const font = realm.font ? FONTS[realm.font] : undefined;
  if (font) vars["--font"] = font;
  return vars;
}

/** The part of an element `applyPanelTheme` writes to. */
export interface StyleTarget {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): string };
}

/**
 * Repaints the panel for a Realm, or back to neutral for `null`. Properties
 * the earlier Realm set and this one does not are removed, so switching from
 * a Realm with a font to one without does not keep the old font.
 */
export function applyPanelTheme(target: StyleTarget, realm: PanelRealm | null | undefined): void {
  const next = panelThemeVars(realm);
  for (const name of ALL_VARS) if (!(name in next)) target.style.removeProperty(name);
  for (const [name, value] of Object.entries(next)) target.style.setProperty(name, value);
}

const ALL_VARS = ["--bg", "--ink", "--ink-dim", "color-scheme", "--accent", "--on-accent", "--font"];

/** Whether two answers dress the panel the same, so a redundant repaint can be skipped. */
export function sameTheme(a: PanelRealm | null | undefined, b: PanelRealm | null | undefined): boolean {
  const left = panelThemeVars(a);
  const right = panelThemeVars(b);
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

/** Narrows the answer to `panel.context` (or the event that carries it). `undefined` when malformed. */
export function parsePanelContext(value: unknown): PanelRealm | null | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const realm = (value as { realm?: unknown }).realm;
  if (realm === null) return null;
  if (typeof realm !== "object" || realm === undefined) return undefined;
  const raw = realm as Record<string, unknown>;
  if (typeof raw.path !== "string" || typeof raw.name !== "string") return undefined;
  const token = (item: unknown): string | null => (typeof item === "string" && item !== "" ? item : null);
  return { path: raw.path, name: raw.name, wash: token(raw.wash), accent: token(raw.accent), font: token(raw.font) };
}
