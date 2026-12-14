import { useEffect, useRef, useState } from "react";
import { Check, Palette as PaletteIcon } from "lucide-react";
import { PALETTES, type Palette } from "@ascend/shared";

/**
 * The theme picker for the Realm you are standing in: a button in the top bar
 * that opens a grid of every palette, each a swatch of its canvas with its
 * accent across it. Picking one writes the Realm's `.realm.md` through the
 * Service; the caller reloads, and the room re-tints.
 *
 * The current theme is the palette whose colours the Realm holds. A Realm
 * whose colours were edited by hand matches none, and nothing is marked.
 */
export function ThemePicker({
  realmName,
  current,
  onPick,
}: {
  realmName: string;
  current: { background?: string | undefined; accent?: string | undefined };
  onPick: (palette: Palette) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);

  // Close on a press outside the picker or on Escape, as a menu does.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const isCurrent = (palette: Palette) =>
    palette.background.toLowerCase() === current.background?.toLowerCase() &&
    palette.accent.toLowerCase() === current.accent?.toLowerCase();

  return (
    <div className="theme-picker" ref={root}>
      <button
        className="icon-button"
        type="button"
        title={`Theme for ${realmName}`}
        aria-label={`Theme for ${realmName}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <PaletteIcon className="w-4 h-4" />
      </button>
      {open && (
        <div className="theme-menu" role="group" aria-label={`Themes for ${realmName}`}>
          <p className="theme-menu-title">Theme for {realmName}</p>
          <div className="theme-grid">
            {PALETTES.map((palette) => {
              const chosen = isCurrent(palette);
              return (
                <button
                  key={palette.id}
                  type="button"
                  className={`theme-swatch ${chosen ? "chosen" : ""}`}
                  title={palette.name}
                  aria-label={palette.name}
                  aria-pressed={chosen}
                  style={{ background: palette.background, color: palette.accent }}
                  onClick={() => {
                    setOpen(false);
                    if (!chosen) onPick(palette);
                  }}
                >
                  <span className="theme-swatch-accent" style={{ background: palette.accent }} />
                  {chosen && <Check className="theme-swatch-check" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
