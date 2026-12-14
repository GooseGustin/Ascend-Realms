import { afterEach, describe, expect, test } from "bun:test";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { buildPreview, livePreview, type PreviewHandlers } from "../src/decorations";
import { findImages, ImageWidget, relativeLink, resolverFor } from "../src/media";
import {
  addColumn,
  blankTable,
  deleteRow,
  formatTable,
  insertTable,
  nextCell,
  parseTable,
  splitRow,
  TableWidget,
  tableEnter,
} from "../src/tables";

const handlers: PreviewHandlers = { toggle: () => undefined, follow: () => undefined };

function stateAt(doc: string, line = 1): EditorState {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(base, base.doc.length, 5000);
  return base.update({ selection: EditorSelection.cursor(base.doc.line(line).from) }).state;
}

const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
});

/** A live editor with the cursor at `cursor`, for running commands. */
function editor(doc: string, cursor: number): EditorView {
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: cursor },
      extensions: [markdown({ base: markdownLanguage })],
    }),
    parent: document.body,
  });
  ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  views.push(view);
  return view;
}

const TABLE = ["| Name | Qty |", "| :-- | --: |", "| apples | 3 |", "| a \\| b | 10 |"].join("\n");

describe("table model", () => {
  test("splits cells, keeping an escaped pipe", () => {
    expect(splitRow("| a \\| b | 10 |")).toEqual(["a \\| b", "10"]);
    expect(splitRow("a | b")).toEqual(["a", "b"]);
  });

  test("parses alignment and pads short rows", () => {
    const model = parseTable(["| A | B |", "|:-:|--:|", "| only |"]);
    expect(model).toEqual({ aligns: ["center", "right"], rows: [["A", "B"], ["only", ""]] });
    expect(parseTable(["| A |", "| not a delimiter |"])).toBeNull();
  });

  test("formats aligned columns that read back the same", () => {
    const model = parseTable(TABLE.split("\n"));
    if (!model) throw new Error("no table");
    const { lines } = formatTable(model);
    expect(lines).toEqual([
      "| Name   | Qty |",
      "| :----- | --: |",
      "| apples | 3   |",
      "| a \\| b | 10  |",
    ]);
    expect(parseTable(lines)).toEqual(model);
  });

  test("a blank table has numbered headers and empty rows", () => {
    expect(blankTable(1, 2)).toEqual(["| Column 1 | Column 2 |", "| -------- | -------- |", "|          |          |"]);
  });
});

describe("table editing", () => {
  test("Tab moves to the next cell, and past the last cell adds a row", () => {
    const view = editor(TABLE, 2);
    expect(nextCell(view)).toBe(true);
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("Qty");

    const end = editor(TABLE, TABLE.length - 3);
    nextCell(end);
    expect(end.state.doc.lines).toBe(5);
    expect(end.state.doc.line(5).text).toBe("|        |     |");
  });

  test("Enter adds a row, and Enter on an empty last row leaves the table", () => {
    const view = editor(TABLE, TABLE.indexOf("apples"));
    tableEnter(view);
    expect(view.state.doc.line(4).text.trim()).toBe("|        |     |");

    const empty = editor(`${blankTable(1, 2).join("\n")}`, blankTable(1, 2).join("\n").length - 2);
    tableEnter(empty);
    expect(empty.state.doc.toString()).toBe(`${blankTable(0, 2).join("\n")}\n`);
  });

  test("adds a column after the cursor's and removes a row", () => {
    const view = editor(TABLE, TABLE.indexOf("apples"));
    addColumn(view);
    expect(view.state.doc.line(1).text).toBe("| Name   | Column 3 | Qty |");
    deleteRow(view);
    expect(view.state.doc.toString()).not.toContain("apples");
  });

  test("Tab and Enter outside a table are left to the usual keys", () => {
    const view = editor("plain text", 3);
    expect(nextCell(view)).toBe(false);
    expect(tableEnter(view)).toBe(false);
  });

  test("insertTable puts a blank table on its own lines and selects the first header", () => {
    const view = editor("Intro", 5);
    insertTable(view, 1, 2);
    expect(view.state.doc.toString()).toBe(`Intro\n\n${blankTable(1, 2).join("\n")}\n`);
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe("Column 1");
  });
});

describe("images", () => {
  test("finds Markdown images and Obsidian embeds, with widths", () => {
    const text = "![cat|200](pics/cat.png) and ![[dog.webp|120]] and ![](https://x.org/a.jpg)";
    expect(findImages(text).map((image) => [image.target, image.alt, image.width])).toEqual([
      ["pics/cat.png", "cat", 200],
      ["dog.webp", "dog.webp", 120],
      ["https://x.org/a.jpg", "", undefined],
    ]);
    expect(findImages("[[note]] ![[note.md]]")).toEqual([]);
  });

  test("leaves images in code alone", () => {
    expect(findImages("`![a](b.png)`", [{ from: 0, to: 13 }])).toEqual([]);
  });

  test("resolves web images as they are and vault images through the Service", () => {
    const resolve = resolverFor("Coding/Notes/a.md");
    expect(resolve("https://x.org/a.jpg")).toBe("https://x.org/a.jpg");
    expect(resolve("pic.png")).toBe("/api/file?ref=pic.png&from=Coding%2FNotes%2Fa.md");
  });

  test("links a stored image relative to the note", () => {
    expect(relativeLink("Coding/Notes/a.md", "Coding/attachments/h.webp")).toBe("../attachments/h.webp");
    expect(relativeLink("Coding/a.md", "Coding/attachments/h.webp")).toBe("attachments/h.webp");
    expect(relativeLink("Core/x.md", "Coding/attachments/h.webp")).toBe("../Coding/attachments/h.webp");
  });
});

describe("live preview of tables and images", () => {
  function widgets(state: EditorState, focused = true): string[] {
    const found: string[] = [];
    buildPreview(state, focused, handlers).between(0, state.doc.length, (_from, _to, value) => {
      const widget = value.spec.widget as unknown;
      if (widget instanceof TableWidget) found.push("table");
      if (widget instanceof ImageWidget) found.push(`image:${value.spec.side === 1 ? "after" : "replace"}`);
    });
    return found;
  }

  test("a table renders off the cursor and shows its source on it", () => {
    const doc = `top\n\n${TABLE}\n`;
    expect(widgets(stateAt(doc, 1))).toEqual(["table"]);
    expect(widgets(stateAt(doc, 4))).toEqual([]);
  });

  test("an image replaces its source off the cursor, and shows after it on the cursor", () => {
    const doc = "top\n![a](b.png)";
    expect(widgets(stateAt(doc, 1))).toEqual(["image:replace"]);
    expect(widgets(stateAt(doc, 2))).toEqual(["image:after"]);
  });

  test("a rendered table draws its cells' Markdown", () => {
    const element = new TableWidget("| **A** | `x` |\n| - | - |\n| $y$ | [l](https://e.org) |", (t) => t).toDOM();
    expect(element.querySelector("th strong")?.textContent).toBe("A");
    expect(element.querySelector("th code")?.textContent).toBe("x");
    expect(element.querySelector("td .katex")).not.toBeNull();
    expect(element.querySelector("td a")?.getAttribute("href")).toBe("https://e.org");
  });
});

describe("editing a rendered table in place", () => {
  function mounted(doc: string): EditorView {
    const view = new EditorView({
      state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview()] }),
      parent: document.body,
    });
    ensureSyntaxTree(view.state, view.state.doc.length, 5000);
    // A no-op transaction lets the preview see the finished parse.
    view.dispatch({});
    views.push(view);
    return view;
  }

  test("typing in a cell writes the aligned table back to the note", () => {
    const view = mounted(`top\n\n${blankTable(1, 2).join("\n")}\n`);
    const cell = view.dom.querySelector<HTMLElement>('td[data-row="1"][data-column="0"]');
    if (!cell) throw new Error("table not rendered");
    cell.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    cell.textContent = "a | b";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
    expect(view.state.doc.line(5).text).toBe("| a \\| b   |          |");
    // The same DOM stays, so the cell keeps focus while typing.
    expect(view.dom.contains(cell)).toBe(true);
  });

  test("the + strips add a row and a column", () => {
    const view = mounted(`${blankTable(1, 2).join("\n")}\n`);
    const press = (action: string) =>
      view.dom
        .querySelector(`[data-action="${action}"]`)
        ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    press("add-row");
    expect(view.state.doc.toString().trim().split("\n")).toHaveLength(4);
    press("add-column");
    expect(view.state.doc.line(1).text).toBe("| Column 1 | Column 2 | Column 3 |");
  });
});
