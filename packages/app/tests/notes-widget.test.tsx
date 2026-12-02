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

function renderWidget(path: string, content: string) {
  return render(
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
    />,
  );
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
