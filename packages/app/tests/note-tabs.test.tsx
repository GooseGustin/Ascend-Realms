import { describe, expect, test } from "bun:test";
import { render } from "@testing-library/react";
import { NoteTabs } from "../src/notes/NoteTabs";

function tabLabels(selectedPath: string | null): string[] {
  const { container } = render(
    <NoteTabs
      tabs={["Studying/Projects/Heart Notes.md", "Core/Daily/2026-12-19.md", "Core/Inbox.md"]}
      pins={["Core/Goals.md"]}
      selectedPath={selectedPath}
      open
      onSelect={() => undefined}
      onClose={() => undefined}
      onToggle={() => undefined}
      onNew={() => undefined}
    />,
  );
  return [...container.querySelectorAll(".note-tab-label")].map((label) => label.textContent ?? "");
}

describe("note tab labels", () => {
  test("every tab is named by its file, whichever note is open", () => {
    const expected = ["Goals", "Heart Notes", "2026-12-19", "Inbox"];
    expect(tabLabels("Studying/Projects/Heart Notes.md")).toEqual(expected);
    expect(tabLabels("Core/Daily/2026-12-19.md")).toEqual(expected);
    expect(tabLabels(null)).toEqual(expected);
  });
});
