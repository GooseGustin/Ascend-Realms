import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import type { Note } from "@ascend/shared";
import { dailyNotePath, localDateString } from "@ascend/shared";
import { NotesWidget } from "../src/widgets";
import { markdownHighlighting } from "../src/NoteEditor";
import { tags, type Tag } from "@lezer/highlight";

afterEach(cleanup);

const DAILY = dailyNotePath(localDateString());

function note(path: string, content: string): Note {
  return { path, id: undefined, title: "Note", content, realm: "Core", updated_at: "" };
}

function widget(path: string, content: string) {
  return (
    <NotesWidget
      selectedPath={path}
      note={note(path, content)}
      draft={content}
      saveState="saved"
      pinned={false}
      onChange={() => undefined}
      onAction={() => undefined}
      onFollow={() => undefined}
      highlightLine={undefined}
      onPin={() => undefined}
      emptyAction={() => undefined}
    />
  );
}

function renderWidget(path: string, content: string) {
  return render(widget(path, content));
}

// #53: the Preview view is gone, so every note opens in the editor.
describe("the Notes widget", () => {
  test("opens today's Daily Note in the editor", () => {
    const { container } = renderWidget(DAILY, "# Today\n\n- [ ] 14:30 call the bank\n");
    expect(container.querySelector(".cm-editor")).not.toBeNull();
    expect(container.textContent).toContain("call the bank");
  });

  test("opens an older Daily Note in the editor too", () => {
    const { container } = renderWidget("Core/Daily/2020-01-01.md", "- [ ] old task\n");
    expect(container.querySelector(".cm-editor")).not.toBeNull();
  });

  test("offers no Preview or Raw toggle", () => {
    renderWidget("Coding/Index.md", "# Index\n");
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Raw" })).toBeNull();
    expect(screen.queryByRole("group", { name: "View" })).toBeNull();
  });

  // The tags field and the editor once shared a key. Switching notes then
  // left the old editor on screen and stacked up tags fields.
  test("switching notes shows only the new note, with one tags field", () => {
    const { container, rerender } = renderWidget("Core/A.md", '---\ntags: ["alpha"]\n---\nFirst note');
    for (const [path, body] of [
      ["Studying/B.md", "Second note"],
      ["Coding/C.md", "Third note"],
    ] as const) {
      rerender(widget(path, body));
    }

    expect(container.querySelectorAll(".note-tags")).toHaveLength(1);
    expect(container.querySelectorAll(".cm-editor")).toHaveLength(1);
    expect(container.textContent).toContain("Third note");
    expect(container.textContent).not.toContain("First note");
    expect((screen.getByLabelText("Tags") as HTMLInputElement).value).toBe("");
  });
});

describe("editor fonts", () => {
  /** The CSS rule CodeMirror generates for the class it gives these tags. */
  function ruleFor(tag: Tag): string {
    const className = markdownHighlighting.style([tag]);
    if (!className) return "";
    const rules = markdownHighlighting.module?.getRules() ?? "";
    return rules.split("}").find((rule) => rule.includes(`.${className.split(" ")[0]}`)) ?? "";
  }

  test("only code is monospace; paragraph text keeps the body font", () => {
    expect(ruleFor(tags.monospace)).toContain("var(--mono)");
    expect(ruleFor(tags.content)).not.toContain("var(--mono)");
  });
});

// Select-all in the editor must copy the note's text only, so the frontmatter
// block, tags included, never enters the editor document.
describe("the note editor holds the body only", () => {
  test("tags and properties are outside the editor", () => {
    const { container } = renderWidget(
      "Coding/A.md",
      '---\nid: 1\ntags: ["alpha"]\nstatus: draft\ncreated: 2026-10-03T18:46:34.095Z\n---\n\nThe body.',
    );
    const editor = container.querySelector(".cm-content");
    expect(editor?.textContent).toBe("The body.");
    expect((screen.getByLabelText("Tags") as HTMLInputElement).value).toBe("#alpha");
    expect(container.querySelector(".note-properties")?.textContent).toContain("status draft");
    expect(container.querySelector(".note-created-date")?.textContent).toContain("2026");
  });
});
