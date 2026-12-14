import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { Note } from "@ascend/shared";
import { api } from "../src/api";
import { createOutlineLink, currentHeading, readHeadings, type OutlineLink } from "../src/outline";
import { OutlinePanel } from "../src/panels/OutlinePanel";

// The editor holds the note's body only; the frontmatter block is kept
// outside it, so the document here has none.
const DOC = [
  "Preface.",
  "",
  "More preface.",
  "",
  "Intro paragraph.",
  "",
  "# Plan",
  "",
  "Body.",
  "",
  "## Goals ##",
  "",
  "```sh",
  "# a shell comment, not a heading",
  "```",
  "",
  "### Detail",
  "",
  "#### Too deep",
  "",
  "## Risks",
].join("\n");

const NOTE: Note = {
  path: "Coding/Plan.md",
  id: undefined,
  title: "Plan",
  content: DOC,
  realm: "Coding",
  updated_at: "",
};

function stateOf(doc: string): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
}

/** A real editor in the DOM, feeding `link` as the note editor would. */
function mountEditor(link: OutlineLink, doc = DOC): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  return new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage }), link.extension],
    }),
    parent,
  });
}

/** Renders the panel and lets its backlinks request settle, so React sees no stray update. */
async function renderPanel(link: OutlineLink, note: Note = NOTE): Promise<void> {
  await act(async () => {
    render(
      <OutlinePanel
        note={note}
        outline={link}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    );
  });
}

function rows(): HTMLElement[] {
  return within(screen.getByRole("region", { name: "Outline" })).queryAllByRole("button");
}

const views: EditorView[] = [];

beforeEach(() => {
  spyOn(api, "backlinks").mockResolvedValue({ links: [], backlinks: [] });
});

afterEach(() => {
  cleanup();
  for (const view of views.splice(0)) view.destroy();
  document.body.innerHTML = "";
});

describe("readHeadings", () => {
  test("lists # to ### in document order, skipping code and deeper levels", () => {
    const headings = readHeadings(stateOf(DOC));
    expect(headings.map(({ level, text, line }) => ({ level, text, line }))).toEqual([
      { level: 1, text: "Plan", line: 7 },
      { level: 2, text: "Goals", line: 11 },
      { level: 3, text: "Detail", line: 17 },
      { level: 2, text: "Risks", line: 21 },
    ]);
  });

  test("a note without headings has an empty outline", () => {
    expect(readHeadings(stateOf("Just prose.\n\n- [ ] a task"))).toEqual([]);
  });
});

describe("currentHeading", () => {
  const headings = readHeadings(stateOf(DOC));

  test("is the last heading at or before the position", () => {
    const goals = headings[1];
    const detail = headings[2];
    if (!goals || !detail) throw new Error("fixture has changed");
    expect(currentHeading(headings, goals.from)).toBe(1);
    expect(currentHeading(headings, detail.from - 1)).toBe(1);
    expect(currentHeading(headings, Number.MAX_SAFE_INTEGER)).toBe(3);
  });

  test("is null above the first heading", () => {
    expect(currentHeading(headings, 0)).toBeNull();
  });
});

describe("OutlinePanel", () => {
  test("lists the open note's headings, indented by level", async () => {
    const link = createOutlineLink();
    views.push(mountEditor(link));
    await renderPanel(link);

    const list = rows();
    expect(list.map((row) => row.textContent)).toEqual(["Plan", "Goals", "Detail", "Risks"]);
    expect(list.map((row) => row.dataset.level)).toEqual(["1", "2", "3", "2"]);
    const indents = list.map((row) => Number.parseInt(row.style.paddingLeft, 10));
    expect(indents[0]).toBeLessThan(indents[1] ?? 0);
    expect(indents[1]).toBeLessThan(indents[2] ?? 0);
    expect(indents[3]).toBe(indents[1] ?? -1);
  });

  test("clicking a heading moves the editor's cursor to it", async () => {
    const link = createOutlineLink();
    const view = mountEditor(link);
    views.push(view);
    await renderPanel(link);

    fireEvent.click(screen.getByRole("button", { name: "Detail" }));
    const head = view.state.selection.main.head;
    expect(view.state.doc.lineAt(head).number).toBe(17);
    expect(view.state.doc.lineAt(head).text).toBe("### Detail");
  });

  test("the current heading follows the cursor", async () => {
    const link = createOutlineLink();
    const view = mountEditor(link);
    views.push(view);
    await renderPanel(link);

    // The cursor starts in the preface, above every heading.
    expect(rows().filter((row) => row.getAttribute("aria-current"))).toHaveLength(0);

    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(15).from } }));
    expect(screen.getByRole("button", { name: "Goals" }).getAttribute("aria-current")).toBe(
      "location",
    );

    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(21).to } }));
    expect(screen.getByRole("button", { name: "Risks" }).getAttribute("aria-current")).toBe(
      "location",
    );
    expect(screen.getByRole("button", { name: "Goals" }).getAttribute("aria-current")).toBeNull();
  });

  test("the current heading follows scrolling", async () => {
    const link = createOutlineLink();
    const view = mountEditor(link);
    views.push(view);
    await renderPanel(link);

    // happy-dom lays nothing out, so place the reader by hand: the document is
    // scrolled up past the "Detail" line, and the editor's top edge is at 0.
    const detail = view.lineBlockAt(view.state.doc.line(18).from);
    Object.defineProperty(view, "documentTop", { get: () => -detail.top, configurable: true });
    await act(async () => {
      view.scrollDOM.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole("button", { name: "Detail" }).getAttribute("aria-current")).toBe(
      "location",
    );
  });

  test("clicking a heading also makes it the current one", async () => {
    const link = createOutlineLink();
    views.push(mountEditor(link));
    await renderPanel(link);

    act(() => fireEvent.click(screen.getByRole("button", { name: "Plan" })));
    expect(screen.getByRole("button", { name: "Plan" }).getAttribute("aria-current")).toBe(
      "location",
    );
  });

  test("an edit that adds a heading shows up in the list", async () => {
    const link = createOutlineLink();
    const view = mountEditor(link, "Prose only.");
    views.push(view);
    await renderPanel(link);
    expect(rows()).toHaveLength(0);

    act(() => view.dispatch({ changes: { from: 0, insert: "# Fresh\n\n" } }));
    expect(rows().map((row) => row.textContent)).toEqual(["Fresh"]);
  });

  test("a note with no headings says so", async () => {
    const link = createOutlineLink();
    views.push(mountEditor(link, "Just prose."));
    await renderPanel(link);

    expect(rows()).toHaveLength(0);
    expect(screen.getByText(/No headings in this note/)).toBeDefined();
  });

  test("without an editor open, the panel says where the outline comes from", async () => {
    const link = createOutlineLink();
    const view = mountEditor(link);
    await renderPanel(link);
    expect(rows()).toHaveLength(4);

    act(() => view.destroy());
    expect(rows()).toHaveLength(0);
    expect(screen.getByText(/The outline follows the editor/)).toBeDefined();
  });

  test("backlinks stay below the outline", async () => {
    spyOn(api, "backlinks").mockResolvedValue({ links: ["Coding/Index.md"], backlinks: [] });
    const link = createOutlineLink();
    views.push(mountEditor(link));
    await renderPanel(link);

    const backlink = await screen.findByRole("button", { name: "Coding/Index.md" });
    const outline = screen.getByRole("region", { name: "Outline" });
    expect(
      outline.compareDocumentPosition(backlink) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
