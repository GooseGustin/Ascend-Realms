/**
 * Read aloud's voice and speed, remembered per machine in browser storage.
 * They are a preference of this computer's voices, not of the notes, so they
 * never go to the vault or the Service.
 */

/** The stored choices. */
export interface SpeechPrefs {
  /** A voice name, or null for the browser's default. */
  voice: string | null;
  rate: number;
}

const KEY = "ascend.readAloud";

/** The speeds the control offers. */
export const SPEEDS: readonly number[] = [0.75, 1, 1.25, 1.5, 2];

/** The preferences when nothing valid is stored. */
export const DEFAULT_PREFS: SpeechPrefs = { voice: null, rate: 1 };

/** Reads the stored preferences; any failure or bad value gives the default. */
export function loadPrefs(storage: Pick<Storage, "getItem"> | null = safeStorage()): SpeechPrefs {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return DEFAULT_PREFS;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_PREFS;
    const record = value as Record<string, unknown>;
    const stored = record["rate"];
    const rate = typeof stored === "number" && stored >= 0.5 && stored <= 3 ? stored : 1;
    const voice = typeof record["voice"] === "string" ? record["voice"] : null;
    return { voice, rate };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Stores the preferences; storage that is blocked or full is ignored. */
export function savePrefs(prefs: SpeechPrefs, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Private windows and blocked site data refuse writes; the choice then lasts the session.
  }
}

/** `localStorage`, or null where even touching it throws. */
function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
