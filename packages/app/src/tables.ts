import { EditorSelection, type EditorState } from "@codemirror/state";
import { type Command, EditorView, WidgetType } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { findMath, renderMathHtml } from "./math";
import { findImages, imageElement } from "./media";

/**
 * Markdown tables (GFM): drawn as a real table you edit in place, cell by
 * cell, with the help a spreadsheet gives — Tab to the next cell, Enter for a
 * new row, and buttons to add or remove rows and columns. With the text
 * cursor inside a table's Markdown (typing one by hand, say) the source shows
 * instead, and the same keys work on the text. Every edit rewrites the table with its columns padded to line
 * up, so the source stays readable in Obsidian or any text editor.
 */

export type Align = "left" | "center" | "right" | null;

/** A table as cells: `rows[0]` is the header, every row as wide as `aligns`. */
export interface TableModel {
  aligns: Align[];
  rows: string[][];
}

/** Splits one table line into its cells, honouring `\|` as a literal pipe. */
export function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\" && text[index + 1] === "|") {
      current += "\\|";
      index += 1;
    } else if (character === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  cells.push(current.trim());
  return cells;
}

function alignOf(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : left ? "left" : null;
}

/** Reads a table's lines (header, delimiter, body rows) into a model, or null. */
export function parseTable(lines: readonly string[]): TableModel | null {
  const [header, delimiter, ...body] = lines;
  if (header === undefined || delimiter === undefined) return null;
  const marks = splitRow(delimiter);
  if (!marks.every((mark) => /^:?-+:?$/.test(mark))) return null;
  const width = marks.length;
  const fit = (cells: string[]) =>
    Array.from({ length: width }, (_, index) => cells[index] ?? "");
  return {
    aligns: marks.map(alignOf),
    rows: [fit(splitRow(header)), ...body.map((line) => fit(splitRow(line)))],
  };
}

/**
 * Writes a model as aligned Markdown. Returns the lines and, for each text
 * line and column, where that cell's text starts in its line, so a command
 * can put the cursor in a cell after rewriting the table. Text line 1 is the
 * delimiter; model row `r` is text line `r` for the header and `r + 1` after.
 */
export function formatTable(model: TableModel): { lines: string[]; cellStarts: number[][] } {
  const widths = model.aligns.map((_, column) =>
    Math.max(3, ...model.rows.map((row) => (row[column] ?? "").length)),
  );
  const starts: number[] = [];
  let offset = 2;
  for (const width of widths) {
    starts.push(offset);
    offset += width + 3;
  }
  const render = (cells: string[]) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column] ?? 3)).join(" | ")} |`;
  const delimiter = `| ${model.aligns
    .map((align, column) => {
      const width = widths[column] ?? 3;
      if (align === "center") return `:${"-".repeat(width - 2)}:`;
      if (align === "right") return `${"-".repeat(width - 1)}:`;
      if (align === "left") return `:${"-".repeat(width - 1)}`;
      return "-".repeat(width);
    })
    .join(" | ")} |`;
  const [header = [], ...body] = model.rows;
  return {
    lines: [render(header), delimiter, ...body.map(render)],
    cellStarts: [starts, starts, ...body.map(() => starts)],
  };
}

/** A blank table, `columns` wide with `rows` body rows, as Markdown lines. */
export function blankTable(rows: number, columns: number): string[] {
  return formatTable({
    aligns: Array.from({ length: columns }, () => null),
    rows: [
      Array.from({ length: columns }, (_, index) => `Column ${index + 1}`),
      ...Array.from({ length: rows }, () => Array.from({ length: columns }, () => "")),
    ],
  }).lines;
}

// ── Inline rendering inside cells ──────────────────────────────────────────

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (character) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[character]};`);
}

/**
 * Draws one cell's Markdown: code, math, images, bold, italic, strikethrough
 * and links. A cell is one line, so a small renderer is enough; anything it
 * does not know shows as the text it is.
 */
export function renderCell(cell: HTMLElement, text: string, resolve: (target: string) => string): void {
  const source = text.replace(/\\\|/g, "|");
  // Code and math are cut out first, so their contents are never read as
  // emphasis; images are built as elements so their URLs are never HTML.
  const code: { from: number; to: number }[] = [];
  for (const match of source.matchAll(/`([^`]+)`/g)) {
    code.push({ from: match.index, to: match.index + match[0].length });
  }
  type Piece = { from: number; to: number; node: () => Node };
  const pieces: Piece[] = [
    ...code.map((range) => ({
      ...range,
      node: () => {
        const element = document.createElement("code");
        element.className = "cm-inline-code";
        element.textContent = source.slice(range.from + 1, range.to - 1);
        return element;
      },
    })),
    ...findMath(source, code).map((span) => ({
      from: span.from,
      to: span.to,
      node: () => {
        const element = document.createElement("span");
        element.className = "cm-math";
        element.innerHTML = renderMathHtml(span.tex, false);
        return element;
      },
    })),
  ];
  for (const image of findImages(source, code)) {
    if (pieces.some((piece) => image.from < piece.to && image.to > piece.from)) continue;
    pieces.push({
      from: image.from,
      to: image.to,
      node: () => imageElement(resolve(image.target), image.target, image.alt, image.width),
    });
  }
  pieces.sort((a, b) => a.from - b.from);

  let position = 0;
  for (const piece of pieces) {
    if (piece.from < position) continue;
    appendInline(cell, source.slice(position, piece.from));
    cell.append(piece.node());
    position = piece.to;
  }
  appendInline(cell, source.slice(position));
}

function appendInline(parent: HTMLElement, text: string): void {
  if (!text) return;
  const html = escapeHtml(text)
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a: string | undefined, b: string | undefined) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<s>$1</s>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
  const holder = document.createElement("span");
  holder.innerHTML = html;
  parent.append(...Array.from(holder.childNodes));
}

/** A table's live state, kept on its DOM so it outlives the widget objects CodeMirror swaps. */
interface LiveTable {
  view: EditorView | undefined;
  model: TableModel;
  /** The Markdown the document holds for this table right now. */
  source: string;
  resolve: (target: string) => string;
  /** The cell last focused, which the row and column buttons act on. */
  active: { row: number; column: number };
}

const live = new WeakMap<HTMLElement, LiveTable>();

const sameModel = (a: TableModel, b: TableModel) => JSON.stringify(a) === JSON.stringify(b);

/** A cell's text as the user types it: pipes unescaped. */
const shownText = (raw: string) => raw.replace(/\\\|/g, "|");
/** A cell's text as Markdown holds it: one line, pipes escaped, trimmed. */
export const storedText = (typed: string) =>
  typed.replace(/\s*\n\s*/g, " ").replace(/\\?\|/g, "\\|").trim();

function cellAt(wrap: HTMLElement, row: number, column: number): HTMLElement | null {
  return wrap.querySelector<HTMLElement>(`[data-row="${row}"][data-column="${column}"]`);
}

function focusCell(wrap: HTMLElement, row: number, column: number, selectAll = false): void {
  const cell = cellAt(wrap, row, column);
  if (!cell) return;
  cell.focus();
  // The caret goes to the end of the cell's text, ready to type on; a
  // placeholder is selected instead, so typing replaces it.
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(cell);
  if (!selectAll) range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

function actionButton(className: string, action: string, label: string, text: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.action = action;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.textContent = text;
  return button;
}

/** Draws the table, its tools and its add-row and add-column strips into `wrap`. */
function renderInto(wrap: HTMLElement, state: LiveTable, focus?: { row: number; column: number }): void {
  const tools = document.createElement("div");
  tools.className = "cm-table-tools";
  tools.append(
    actionButton("cm-table-tool", "delete-row", "Delete row", "Delete row"),
    actionButton("cm-table-tool", "delete-column", "Delete column", "Delete column"),
    actionButton("cm-table-tool", "delete-table", "Delete table", "Delete table"),
  );

  const table = document.createElement("table");
  table.className = "cm-table";
  state.model.rows.forEach((row, rowIndex) => {
    const section = rowIndex === 0 ? table.createTHead() : (table.tBodies[0] ?? table.createTBody());
    const tr = section.insertRow();
    row.forEach((text, column) => {
      const cell = document.createElement(rowIndex === 0 ? "th" : "td");
      const align = state.model.aligns[column];
      if (align) cell.style.textAlign = align;
      cell.contentEditable = "true";
      cell.dataset.row = String(rowIndex);
      cell.dataset.column = String(column);
      renderCell(cell, text, state.resolve);
      tr.append(cell);
    });
  });
  // The add-row strip sits under the table and is as wide as it; the
  // add-column strip runs down its right side.
  const body = document.createElement("div");
  body.className = "cm-table-body";
  body.append(table, actionButton("cm-table-add cm-table-add-row", "add-row", "Add row", "+"));
  const grid = document.createElement("div");
  grid.className = "cm-table-grid";
  grid.append(body, actionButton("cm-table-add cm-table-add-column", "add-column", "Add column", "+"));
  wrap.replaceChildren(tools, grid);
  if (focus) focusCell(wrap, focus.row, focus.column);
}

/** Writes the table's model back to the document, in place of what it held. */
function commit(wrap: HTMLElement, state: LiveTable): void {
  const view = state.view;
  if (!view || view.state.readOnly) return;
  const next = formatTable(state.model).lines.join("\n");
  if (next === state.source) return;
  const from = view.posAtDOM(wrap);
  const previous = state.source;
  // Set first: the dispatch below hands the new text straight back to
  // `updateDOM`, which must find the table already matching it.
  state.source = next;
  view.dispatch({ changes: { from, to: from + previous.length, insert: next }, userEvent: "input.type" });
}

/** Changes the table's shape, redraws it with `focus` focused, and saves it. */
function reshape(
  wrap: HTMLElement,
  state: LiveTable,
  change: (model: TableModel) => void,
  focus: { row: number; column: number },
): void {
  if (state.view?.state.readOnly) return;
  change(state.model);
  state.active = focus;
  renderInto(wrap, state, focus);
  commit(wrap, state);
}

const emptyRow = (model: TableModel) => model.aligns.map(() => "");

/** Moves `step` cells on in reading order, adding a row past the end. */
function moveBy(wrap: HTMLElement, state: LiveTable, row: number, column: number, step: 1 | -1): void {
  const width = state.model.aligns.length;
  const index = Math.max(0, row * width + column + step);
  const target = { row: Math.floor(index / width), column: index % width };
  if (target.row >= state.model.rows.length) {
    reshape(wrap, state, (model) => void model.rows.push(emptyRow(model)), target);
  } else {
    state.active = target;
    focusCell(wrap, target.row, target.column);
  }
}

function attach(wrap: HTMLElement, state: LiveTable): void {
  const coords = (target: EventTarget | null) => {
    const cell = target instanceof HTMLElement ? target.closest<HTMLElement>("[data-row]") : null;
    return cell ? { cell, row: Number(cell.dataset.row), column: Number(cell.dataset.column) } : null;
  };

  // A focused cell shows its Markdown to edit; one left behind draws it again.
  wrap.addEventListener("focusin", (event) => {
    const at = coords(event.target);
    if (!at) return;
    state.active = { row: at.row, column: at.column };
    at.cell.textContent = shownText(state.model.rows[at.row]?.[at.column] ?? "");
  });
  wrap.addEventListener("focusout", (event) => {
    const at = coords(event.target);
    if (!at) return;
    at.cell.replaceChildren();
    renderCell(at.cell, state.model.rows[at.row]?.[at.column] ?? "", state.resolve);
  });
  // A locked note's cells still take focus and selection, so they can be read
  // and copied, but every edit is refused before it reaches the cell: typing,
  // paste, cut, drop, IME and undo all arrive as a `beforeinput`.
  wrap.addEventListener("beforeinput", (event) => {
    if (state.view?.state.readOnly) event.preventDefault();
  });
  wrap.addEventListener("input", (event) => {
    const at = coords(event.target);
    const row = at ? state.model.rows[at.row] : undefined;
    if (!at || !row) return;
    row[at.column] = storedText(at.cell.textContent ?? "");
    commit(wrap, state);
  });
  wrap.addEventListener("keydown", (event) => {
    const at = coords(event.target);
    if (!at) return;
    const view = state.view;
    if (event.key === "Tab") {
      event.preventDefault();
      moveBy(wrap, state, at.row, at.column, event.shiftKey ? -1 : 1);
    } else if (event.key === "Enter") {
      // Enter goes down a column, adding a row under the last, as a spreadsheet does.
      event.preventDefault();
      const target = { row: at.row + 1, column: at.column };
      if (target.row >= state.model.rows.length) {
        reshape(wrap, state, (model) => void model.rows.push(emptyRow(model)), target);
      } else {
        state.active = target;
        focusCell(wrap, target.row, target.column);
      }
    } else if (event.key === "Escape" && view) {
      // Back to the note, on the line after the table.
      event.preventDefault();
      const end = view.posAtDOM(wrap) + state.source.length;
      view.focus();
      view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, end + 1) } });
    } else if ((event.ctrlKey || event.metaKey) && view && /^[zZy]$/.test(event.key)) {
      // Undo is the note's, not the cell's, so the two never drift apart.
      event.preventDefault();
      (event.key === "y" || event.shiftKey ? redo : undo)(view);
    }
  });
  // Buttons act on mousedown, so the cell being edited keeps its focus.
  wrap.addEventListener("mousedown", (event) => {
    const button =
      event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-action]") : null;
    if (!button || state.view?.state.readOnly) return;
    event.preventDefault();
    const { row, column } = state.active;
    const model = state.model;
    switch (button.dataset.action) {
      case "add-row":
        reshape(wrap, state, (next) => void next.rows.push(emptyRow(next)), { row: model.rows.length, column: 0 });
        break;
      case "add-column": {
        const at = model.aligns.length;
        reshape(
          wrap,
          state,
          (next) => {
            next.aligns.push(null);
            next.rows.forEach((cells, index) => cells.push(index === 0 ? `Column ${at + 1}` : ""));
          },
          { row: 0, column: at },
        );
        focusCell(wrap, 0, at, true);
        break;
      }
      case "delete-row":
        // The header stays, and so does a table's last body row.
        if (row === 0 || model.rows.length <= 2) return;
        reshape(wrap, state, (next) => void next.rows.splice(row, 1), {
          row: Math.min(row, model.rows.length - 2),
          column,
        });
        break;
      case "delete-column":
        if (model.aligns.length <= 1) return;
        reshape(
          wrap,
          state,
          (next) => {
            next.aligns.splice(column, 1);
            next.rows.forEach((cells) => cells.splice(column, 1));
          },
          { row, column: Math.min(column, model.aligns.length - 2) },
        );
        break;
      case "delete-table": {
        const view = state.view;
        if (!view) return;
        const from = view.posAtDOM(wrap);
        const to = Math.min(view.state.doc.length, from + state.source.length + 1);
        view.focus();
        view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete" });
        break;
      }
    }
  });
}

/**
 * A rendered table you edit where it stands. Each cell is editable: focused,
 * it shows its Markdown; left, it draws it. Every keystroke writes the whole
 * table back, columns aligned, so the file is always current and autosave
 * needs nothing special. The DOM is kept across those writes (`updateDOM`),
 * so focus and caret stay in the cell being typed in.
 */
export class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly resolve: (target: string) => string,
  ) {
    super();
  }

  override eq(other: TableWidget): boolean {
    return other.source === this.source;
  }

  toDOM(view?: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-table-wrap";
    // The cells are editing hosts of their own; the frame around them is not.
    wrap.contentEditable = "false";
    const model = parseTable(this.source.split("\n"));
    if (!model) {
      wrap.textContent = this.source;
      return wrap;
    }
    const state: LiveTable = {
      view,
      model,
      source: this.source,
      resolve: this.resolve,
      active: { row: 0, column: 0 },
    };
    live.set(wrap, state);
    renderInto(wrap, state);
    attach(wrap, state);
    return wrap;
  }

  /**
   * The table's own writes come back here as a new widget with the source it
   * just wrote; the DOM already shows that, so it is kept. A change from
   * anywhere else (undo, a reload) redraws the cells, keeping focus.
   */
  override updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const state = live.get(dom);
    const model = parseTable(this.source.split("\n"));
    if (!state || !model) return false;
    state.view = view;
    state.resolve = this.resolve;
    const ours = this.source === state.source;
    state.source = this.source;
    if (ours || sameModel(model, state.model)) return true;
    state.model = model;
    const active = state.active;
    const keep =
      dom.contains(document.activeElement) && active.row < model.rows.length && active.column < model.aligns.length;
    renderInto(dom, state, keep ? active : undefined);
    return true;
  }

  // The table handles its own clicks and keys; the editor stays out of them.
  override ignoreEvent(): boolean {
    return true;
  }
}

// ── Editing ────────────────────────────────────────────────────────────────

/** The table around `position`: its line range, its model and the cursor's cell. */
export interface TableAt {
  from: number;
  to: number;
  firstLine: number;
  model: TableModel;
  /** Text line within the table (0 header, 1 delimiter, 2+ body). */
  line: number;
  column: number;
}

/** Finds the GFM table the position is in, if any. A table in a quote or list is left alone. */
export function tableAt(state: EditorState, position: number): TableAt | null {
  // Looked for on both sides, so the cursor at either end of a line counts.
  const find = (side: -1 | 1) => {
    let current: SyntaxNode | null = syntaxTree(state).resolveInner(position, side);
    while (current && current.name !== "Table") current = current.parent;
    return current;
  };
  const node = find(-1) ?? find(1);
  if (!node) return null;
  const first = state.doc.lineAt(node.from);
  const last = state.doc.lineAt(node.to);
  const lines: string[] = [];
  for (let number = first.number; number <= last.number; number += 1) lines.push(state.doc.line(number).text);
  if (lines.some((text) => /^\s*>/.test(text))) return null;
  const model = parseTable(lines);
  if (!model) return null;
  const here = state.doc.lineAt(position);
  const before = here.text.slice(0, position - here.from).replace(/\\\|/g, "  ");
  const pipes = (before.match(/\|/g) ?? []).length;
  const leading = here.text.trimStart().startsWith("|") ? 1 : 0;
  const column = Math.max(0, Math.min(model.aligns.length - 1, pipes - leading));
  return { from: first.from, to: last.to, firstLine: first.number, model, line: here.number - first.number, column };
}

/**
 * Rewrites the table with `model`, then selects the text of the cell at
 * `line`/`column` (a text line, so 1 is the delimiter and is skipped).
 */
function writeTable(view: EditorView, at: TableAt, model: TableModel, line: number, column: number): void {
  const { lines, cellStarts } = formatTable(model);
  const target = Math.max(0, Math.min(lines.length - 1, line === 1 ? 2 : line));
  const insert = lines.join("\n");
  let anchor = at.from;
  for (let index = 0; index < target; index += 1) anchor += (lines[index]?.length ?? 0) + 1;
  const modelRow = target === 0 ? 0 : target - 1;
  const text = model.rows[modelRow]?.[column] ?? "";
  anchor += cellStarts[target]?.[column] ?? 2;
  view.dispatch({
    changes: { from: at.from, to: at.to, insert },
    selection: EditorSelection.range(anchor, anchor + text.length),
    scrollIntoView: true,
  });
}

const cloneModel = (model: TableModel): TableModel => ({
  aligns: [...model.aligns],
  rows: model.rows.map((row) => [...row]),
});

/** The model row the cursor is on; the delimiter counts as the header. */
const rowOf = (at: TableAt) => (at.line <= 1 ? 0 : at.line - 1);
/** The text line a model row is drawn on. */
const lineOf = (row: number) => (row === 0 ? 0 : row + 1);

/** Tab: the next cell, across rows; past the last cell, a new row. */
export const nextCell: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  const model = cloneModel(at.model);
  let row = rowOf(at);
  let column = at.column + 1;
  if (column >= model.aligns.length) {
    column = 0;
    row += 1;
  }
  if (row >= model.rows.length) model.rows.push(model.aligns.map(() => ""));
  writeTable(view, at, model, lineOf(row), column);
  return true;
};

/** Shift-Tab: the previous cell. */
export const previousCell: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  let row = rowOf(at);
  let column = at.column - 1;
  if (column < 0) {
    if (row === 0) column = 0;
    else {
      row -= 1;
      column = at.model.aligns.length - 1;
    }
  }
  writeTable(view, at, at.model, lineOf(row), column);
  return true;
};

/**
 * Enter: a new row below this one. On an empty last row it leaves the table
 * instead, removing that row, the way a list ends on an empty item.
 */
export const tableEnter: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  const row = rowOf(at);
  const model = cloneModel(at.model);
  const current = model.rows[row] ?? [];
  if (row > 0 && row === model.rows.length - 1 && current.every((cell) => cell === "")) {
    model.rows.pop();
    const { lines } = formatTable(model);
    const insert = `${lines.join("\n")}\n`;
    view.dispatch({
      changes: { from: at.from, to: at.to, insert },
      selection: { anchor: at.from + insert.length },
      scrollIntoView: true,
    });
    return true;
  }
  model.rows.splice(row + 1, 0, model.aligns.map(() => ""));
  writeTable(view, at, model, lineOf(row + 1), 0);
  return true;
};

/** Adds a row below the cursor's. */
export const addRow: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  const model = cloneModel(at.model);
  const row = rowOf(at);
  model.rows.splice(row + 1, 0, model.aligns.map(() => ""));
  writeTable(view, at, model, lineOf(row + 1), at.column);
  return true;
};

/** Removes the cursor's row; the header and a table's only row stay. */
export const deleteRow: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  const row = rowOf(at);
  if (row === 0 || at.model.rows.length <= 2) return false;
  const model = cloneModel(at.model);
  model.rows.splice(row, 1);
  writeTable(view, at, model, lineOf(Math.min(row, model.rows.length - 1)), at.column);
  return true;
};

/** Adds a column to the right of the cursor's. */
export const addColumn: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at) return false;
  const model = cloneModel(at.model);
  const column = at.column + 1;
  model.aligns.splice(column, 0, null);
  model.rows.forEach((row, index) => row.splice(column, 0, index === 0 ? `Column ${model.aligns.length}` : ""));
  writeTable(view, at, model, lineOf(rowOf(at)), column);
  return true;
};

/** Removes the cursor's column; a table keeps at least one. */
export const deleteColumn: Command = (view) => {
  const at = tableAt(view.state, view.state.selection.main.head);
  if (!at || at.model.aligns.length <= 1) return false;
  const model = cloneModel(at.model);
  model.aligns.splice(at.column, 1);
  model.rows.forEach((row) => row.splice(at.column, 1));
  writeTable(view, at, model, lineOf(rowOf(at)), Math.min(at.column, model.aligns.length - 1));
  return true;
};

/**
 * Inserts a blank table at the cursor, on lines of its own with a blank line
 * before and after (a table cannot start in the middle of a paragraph), and
 * selects the first header so typing names it.
 */
export function insertTable(view: EditorView, rows: number, columns: number): void {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const empty = line.text.trim() === "";
  const at = empty ? line.from : line.to;
  const previous = empty ? (line.number > 1 ? state.doc.line(line.number - 1).text : "") : line.text;
  const lead = empty ? (previous.trim() === "" ? "" : "\n") : "\n\n";
  const next = line.number < state.doc.lines ? state.doc.line(line.number + 1).text : "";
  const tail = empty ? (next.trim() === "" ? "\n" : "\n\n") : "\n";
  const table = blankTable(rows, columns).join("\n");
  const insert = `${lead}${table}${tail}`;
  const start = at + lead.length + 2;
  view.dispatch({
    changes: { from: at, to: empty ? line.to : at, insert },
    selection: EditorSelection.range(start, start + "Column 1".length),
    scrollIntoView: true,
  });
  view.focus();
}

/** Whether the cursor is in a table, for showing the row and column buttons. */
export function inTable(state: EditorState): boolean {
  return tableAt(state, state.selection.main.head) !== null;
}

