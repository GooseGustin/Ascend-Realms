import { useEffect, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import {
  Columns3,
  Image as ImageIcon,
  Link2,
  Minus,
  Plus,
  Replace,
  Rows3,
  Table as TableIcon,
  Upload,
  Volume2,
} from "lucide-react";
import { toggleLinkImage } from "./linkImages";
import { insertImages } from "./media";
import { addColumn, addRow, deleteColumn, deleteRow, insertTable } from "./tables";

/** The largest table the grid picker offers; bigger ones grow with Tab and Enter. */
const GRID_ROWS = 8;
const GRID_COLUMNS = 8;

/**
 * The note's insert controls: a table from a size grid, an image from the
 * computer or the web, and, while the cursor is in a table, buttons to add
 * and remove rows and columns. Everything here edits the Markdown text, so
 * the note stays a plain file.
 */
export function InsertBar({
  viewRef,
  inTable,
  canUpload,
  onLink,
  locked,
  canRead = false,
  onRead,
}: {
  viewRef: RefObject<EditorView | null>;
  inTable: boolean;
  canUpload: boolean;
  /** Whether the cursor is on a Markdown link, which the toggle button needs. */
  onLink: boolean;
  /** Whether the note is locked read-only, which disables every control here. */
  locked: boolean;
  /** Whether the browser can speak, which Read from here needs. */
  canRead?: boolean;
  /** Read aloud from the selection's start, or the cursor, to the end of the note. */
  onRead?: (() => void) | undefined;
}) {
  const [menu, setMenu] = useState<"table" | "image" | null>(null);
  const root = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const run = (command: (view: EditorView) => boolean | void) => {
    const view = viewRef.current;
    if (!view) return;
    command(view);
    view.focus();
  };

  // A locked note refuses every write, so each control says why it is off.
  const tip = (text: string) => (locked ? "This note is locked" : text);

  return (
    <div className="insert-bar" ref={root}>
      {inTable && (
        <div className="insert-group" role="group" aria-label="Table">
          <button type="button" className="insert-button" disabled={locked} title={tip("Add row below")} aria-label="Add row below" onClick={() => run(addRow)}>
            <Rows3 className="w-3.5 h-3.5" /><Plus className="w-3 h-3" />
          </button>
          <button type="button" className="insert-button" disabled={locked} title={tip("Delete row")} aria-label="Delete row" onClick={() => run(deleteRow)}>
            <Rows3 className="w-3.5 h-3.5" /><Minus className="w-3 h-3" />
          </button>
          <button type="button" className="insert-button" disabled={locked} title={tip("Add column to the right")} aria-label="Add column to the right" onClick={() => run(addColumn)}>
            <Columns3 className="w-3.5 h-3.5" /><Plus className="w-3 h-3" />
          </button>
          <button type="button" className="insert-button" disabled={locked} title={tip("Delete column")} aria-label="Delete column" onClick={() => run(deleteColumn)}>
            <Columns3 className="w-3.5 h-3.5" /><Minus className="w-3 h-3" />
          </button>
        </div>
      )}
      <div className="insert-anchor">
        <button
          type="button"
          className="insert-button"
          title={tip("Insert table (Ctrl+Alt+T)")}
          disabled={locked}
          aria-label="Insert table"
          aria-expanded={menu === "table"}
          onClick={() => setMenu(menu === "table" ? null : "table")}
        >
          <TableIcon className="w-3.5 h-3.5" />
        </button>
        {menu === "table" && !locked && (
          <TableGrid
            onPick={(rows, columns) => {
              setMenu(null);
              run((view) => insertTable(view, rows, columns));
            }}
          />
        )}
      </div>
      <div className="insert-anchor">
        <button
          type="button"
          className="insert-button"
          title={tip("Insert image")}
          disabled={locked}
          aria-label="Insert image"
          aria-expanded={menu === "image"}
          onClick={() => setMenu(menu === "image" ? null : "image")}
        >
          <ImageIcon className="w-3.5 h-3.5" />
        </button>
        {menu === "image" && !locked && (
          <ImageMenu
            canUpload={canUpload}
            onFiles={(files) => {
              setMenu(null);
              const view = viewRef.current;
              if (view) void insertImages(view, files, view.state.selection.main.head);
            }}
            onUrl={(url) => {
              setMenu(null);
              run((view) => {
                const line = view.state.doc.lineAt(view.state.selection.main.head);
                const empty = line.text.trim() === "";
                const insert = `${empty ? "" : "\n"}![](${url.replace(/ /g, "%20")})\n`;
                const at = empty ? line.from : line.to;
                view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
              });
            }}
          />
        )}
      </div>
      <button
        type="button"
        className="insert-button"
        title={
          locked
            ? "This note is locked"
            : onLink
              ? "Toggle image on link under cursor (Ctrl+Alt+Shift+I)"
              : "Put the cursor on a link"
        }
        aria-label="Toggle image on link under cursor"
        aria-disabled={locked || !onLink}
        disabled={locked || !onLink}
        onClick={() => run(toggleLinkImage)}
      >
        <Replace className="w-3.5 h-3.5" />
      </button>
      {onRead && (
        // Reading does not write the note, so a locked note keeps this control.
        <button
          type="button"
          className="insert-button"
          title={canRead ? "Read from here: from the selection or cursor to the end of the note" : "This browser cannot read aloud"}
          aria-label="Read from here"
          disabled={!canRead}
          // On mousedown, so the editor keeps its cursor and selection for the start point.
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRead}
        >
          <Volume2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

/** Hover to size, click to insert: the grid word processors use. */
function TableGrid({ onPick }: { onPick: (rows: number, columns: number) => void }) {
  const [size, setSize] = useState({ rows: 2, columns: 3 });
  return (
    <div className="insert-menu" role="dialog" aria-label="Table size">
      <div
        className="table-grid"
        style={{ gridTemplateColumns: `repeat(${GRID_COLUMNS}, 16px)` }}
      >
        {Array.from({ length: GRID_ROWS * GRID_COLUMNS }, (_, index) => {
          const rows = Math.floor(index / GRID_COLUMNS) + 1;
          const columns = (index % GRID_COLUMNS) + 1;
          const on = rows <= size.rows && columns <= size.columns;
          return (
            <button
              key={index}
              type="button"
              className={`table-grid-cell ${on ? "on" : ""}`}
              aria-label={`${columns} columns by ${rows} rows`}
              onMouseEnter={() => setSize({ rows, columns })}
              onFocus={() => setSize({ rows, columns })}
              onClick={() => onPick(rows, columns)}
            />
          );
        })}
      </div>
      <p className="insert-menu-note">
        {size.columns} × {size.rows} — header row plus {size.rows} {size.rows === 1 ? "row" : "rows"}
      </p>
    </div>
  );
}

function ImageMenu({
  canUpload,
  onFiles,
  onUrl,
}: {
  canUpload: boolean;
  onFiles: (files: File[]) => void;
  onUrl: (url: string) => void;
}) {
  const [url, setUrl] = useState("");
  const picker = useRef<HTMLInputElement | null>(null);
  const valid = /^https?:\/\/\S+$/i.test(url.trim());
  return (
    <div className="insert-menu insert-menu-wide" role="dialog" aria-label="Insert image">
      {canUpload && (
        <>
          <button type="button" className="insert-menu-row" onClick={() => picker.current?.click()}>
            <Upload className="w-3.5 h-3.5" /> Upload from this computer…
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              if (files.length > 0) onFiles(files);
            }}
          />
          <p className="insert-menu-note">Or paste or drop an image straight into the note.</p>
        </>
      )}
      <form
        className="insert-url"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onUrl(url.trim());
        }}
      >
        <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
        <input
          type="url"
          value={url}
          placeholder="https://… image address"
          aria-label="Image address"
          onChange={(event) => setUrl(event.target.value)}
          autoFocus={!canUpload}
        />
        <button type="submit" className="insert-button" disabled={!valid}>
          Insert
        </button>
      </form>
    </div>
  );
}
