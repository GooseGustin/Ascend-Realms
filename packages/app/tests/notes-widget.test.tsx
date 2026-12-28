import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Note } from "@ascend/shared";
import { dailyNotePath, localDateString } from "@ascend/shared";
import { NotesWidget } from "../src/widgets";
import { markdownHighlighting } from "../src/markdownHighlighting";
import { tags, type Tag } from "@lezer/highlight";

afterEach(cleanup);

const DAILY = dailyNotePath(localDateString());

/** A note as the Service sends it: its frontmatter already parsed. */
function note(path: string, content: string, properties: Record<string, unknown> = {}): Note {
  const tags = Array.isArray(properties.tags) ? properties.tags.map(String) : [];
  return { path, id: undefined, title: "Note", content, realm: "Core", updated_at: "", properties, tags };
}

function widget(path: string, content: string, properties: Record<string, unknown> = {}) {
  return (
    <NotesWidget
      selectedPath={path}
      note={note(path, content, properties)}
      draft={content}
      saveState="saved"
      pinned={false}
      onChange={() => undefined}
      onTags={() => undefined}
      onAction={() => undefined}
      onFollow={() => undefined}
      highlightLine={undefined}
      onPin={() => undefined}
      emptyAction={() => undefined}
    />
  );
}

function renderWidget(path: string, content: string, properties: Record<string, unknown> = {}) {
  return render(widget(path, content, properties));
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
    const { container, rerender } = renderWidget("Core/A.md", '---\ntags: ["alpha"]\n---\nFirst note', {
      tags: ["alpha"],
    });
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
      { id: 1, tags: ["alpha"], status: "draft", created: "2026-10-03T18:46:34.095Z" },
    );
    const editor = container.querySelector(".cm-content");
    expect(editor?.textContent).toBe("The body.");
    expect((screen.getByLabelText("Tags") as HTMLInputElement).value).toBe("#alpha");
    expect(container.querySelector(".note-properties")?.textContent).toContain("status draft");
    expect(container.querySelector(".note-created-date")?.textContent).toContain("2026");
  });
});

// #45: properties come from the Service's parse, never from the note's text,
// so a list the app could not read can no longer hide the keys after it.
describe("properties come from the note the Service sent", () => {
  test("shows every property but id, tags and created, lists included", () => {
    const { container } = renderWidget("Coding/A.md", "---\nwhatever\n---\nBody", {
      id: "x",
      tags: ["a"],
      aliases: ["One", "Two"],
      status: "draft",
    });
    const row = container.querySelector(".note-properties")?.textContent ?? "";
    expect(row).toContain("aliases One, Two");
    expect(row).toContain("status draft");
    expect(row).not.toContain("id");
    expect(row).not.toContain("tags");
  });

  // The row hides `Created` whatever its case, so the date under the note
  // must be read whatever its case too, or a `Created:` note shows neither.
  test("shows a `Created:` key under the note, not in the row", () => {
    const { container } = renderWidget("Coding/A.md", "---\nwhatever\n---\nBody", {
      Created: "2026-10-03T18:46:34.095Z",
      Status: "draft",
    });
    expect(container.querySelector(".note-created-date")?.textContent).toContain("2026");
    const row = container.querySelector(".note-properties")?.textContent ?? "";
    expect(row).toContain("Status draft");
    expect(row).not.toContain("Created");
  });

  test("sends the tags typed into the field to onTags, not into the note", () => {
    const commits: string[][] = [];
    const changes: string[] = [];
    render(
      <NotesWidget
        selectedPath="Coding/A.md"
        note={note("Coding/A.md", "Body")}
        draft="Body"
        saveState="saved"
        pinned={false}
        onChange={(next) => changes.push(next)}
        onTags={(next) => commits.push(next)}
        onAction={() => undefined}
        onFollow={() => undefined}
        highlightLine={undefined}
        onPin={() => undefined}
        emptyAction={() => undefined}
      />,
    );
    const input = screen.getByLabelText("Tags");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.blur(input);
    expect(commits).toEqual([["first"]]);
    expect(changes).toEqual([]);
  });
});
