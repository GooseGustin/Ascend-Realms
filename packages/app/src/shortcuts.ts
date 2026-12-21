/**
 * The workspace's keyboard shortcuts, in one place.
 *
 * The table is data and the lookup is a pure function from a key event to an
 * action, so the whole map can be tested without a DOM and documented from the
 * same source the app reads. App.tsx owns the single `keydown` listener that
 * calls {@link shortcutFor} and decides what each action does.
 *
 * `Mod` is Ctrl on Windows and Linux and Cmd on macOS. Both are accepted on
 * every platform rather than sniffing `navigator.platform`: nobody presses Cmd
 * on Windows by accident, and a guessed platform is one more thing to get wrong.
 */

/** What a shortcut asks the workspace to do. */
export type ShortcutAction =
  | { type: "switcher" }
  | { type: "search" }
  | { type: "save" }
  | { type: "close-panel" }
  | { type: "dungeon" }
  | { type: "realm"; number: number };

/** The parts of a `KeyboardEvent` a shortcut is decided by. */
export interface KeyChord {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** One row of the documented shortcut table. */
export interface ShortcutRow {
  keys: string;
  description: string;
}

/** The shortcut table as a person reads it. Keep it in step with {@link shortcutFor}. */
export const SHORTCUTS: readonly ShortcutRow[] = [
  { keys: "Mod+P", description: "Switch note: open tabs and recent notes" },
  { keys: "Mod+K", description: "Open the search panel" },
  { keys: "Mod+S", description: "Save the open note now" },
  { keys: "Mod+J", description: "Open the Dungeon panel, ready to Start" },
  { keys: "Escape", description: "Close the Right Panel" },
  { keys: "Mod+1 … Mod+9", description: "Switch to the Realm with that number" },
  { keys: "Arrow keys", description: "Move through the file tree; Left and Right fold folders" },
  { keys: "Mod+Shift+H", description: "Highlight the selection, or remove the highlight it is in" },
  { keys: "Mod+Alt+F", description: "Add a footnote at the cursor and type its note at the end" },
  { keys: "Mod+Alt+C", description: "Make a Card from the selection: a cloze, or a question and answer" },
  { keys: "Mod+Alt+T", description: "Insert a table" },
  { keys: "Mod+Alt+I", description: "Mark links to images as images (the selection, or the whole note)" },
  { keys: "Mod+Alt+Shift+I", description: "Add or remove the image mark on the link under the cursor" },
  { keys: "Mod+Alt+L", description: "Lock or unlock the open note (read-only in the editor)" },
];

/**
 * Maps a key event to the action it triggers, or `null` when it is not a
 * workspace shortcut.
 *
 * Alt and Shift combinations are deliberately left alone: CodeMirror and the
 * browser use them, and a shortcut that swallowed Shift+Mod+K would take a
 * keystroke the editor already means something by.
 */
export function shortcutFor(chord: KeyChord): ShortcutAction | null {
  const mod = chord.ctrlKey || chord.metaKey;
  if (chord.altKey || chord.shiftKey) return null;

  if (!mod) return chord.key === "Escape" ? { type: "close-panel" } : null;

  const key = chord.key.toLowerCase();
  if (key === "p") return { type: "switcher" };
  if (key === "k") return { type: "search" };
  if (key === "s") return { type: "save" };
  // J, because CodeMirror binds no Mod-j and D, the obvious letter, is its
  // select-next-occurrence.
  if (key === "j") return { type: "dungeon" };
  if (/^[1-9]$/.test(key)) return { type: "realm", number: Number(key) };
  return null;
}
